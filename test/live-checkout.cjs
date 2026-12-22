// Live mode with both vendors stubbed. No real key, payment or order is involved.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const path=require('node:path');
const Stripe=require('stripe');
const axios=require('axios');
const {PrismaClient}=require('@prisma/client');
Object.assign(process.env,{
  DATABASE_URL:'file:'+path.resolve(__dirname,'../prisma/test.db'),JWT_SECRET:'test-only-secret',
  STRIPE_SECRET_KEY:'sk_test_fixture',STRIPE_WEBHOOK_SECRET:'whsec_test',
  STRIPE_LIVE_SECRET_KEY:'sk_live_fixture',STRIPE_LIVE_WEBHOOK_SECRET:'whsec_live',
  LIVE_CHECKOUT_ENABLED:'true',LIVE_SHIPPING_CENTS:'699',
  PRINTFUL_API_KEY:'fake',PRINTFUL_BASE_URL:'https://api.printful.com',
  // Must never apply to a live payment.
  PRINTFUL_DRAFT_TEST_ORDER_ID:'1'
});
delete process.env.PRINTFUL_AUTO_CONFIRM;
const db=new PrismaClient();
let params,nextId,refunded=false,sessions={};
const sdk=new Stripe('sk_live_fixture');
sdk.checkout.sessions.create=async p=>{params=p;return {id:nextId,livemode:nextId.startsWith('cs_live_'),url:'https://checkout.stripe.com/live'}};
sdk.checkout.sessions.retrieve=async id=>sessions[id];
sdk.paymentIntents.retrieve=async()=>({latest_charge:{refunded}});
require.cache[require.resolve('stripe')].exports=class extends Stripe { constructor(){super('sk_live_fixture');return sdk} };
const printful={};let calls=[],lastId=900,failPost=false,confirmStatus='pending';
axios.defaults.adapter=async cfg=>{
  calls.push(cfg.method+' '+cfg.url);
  const reply=(status,result)=>({status,data:{result}});
  if(cfg.method==='get'){const o=printful[cfg.url.split('@')[1]];return reply(o?200:404,o&&{...o});}
  if(cfg.url==='/orders'){
    if(failPost) throw Error('Printful unavailable');
    assert.equal(cfg.params.confirm,0);
    const body=JSON.parse(cfg.data);printful[body.external_id]={...body,status:'draft',id:++lastId};
    return reply(200,{});
  }
  const o=Object.values(printful).find(x=>cfg.url===`/orders/${x.id}/confirm`);
  assert.ok(o,'unexpected write '+cfg.url);o.status=confirmStatus;return reply(200,{});
};
const handler=require('../dist/controllers/checkout.controller');
const {signGuestCart}=require('../dist/utils/cartAccess');
const response=()=>({code:200,status(n){this.code=n;return this},sendStatus(n){this.code=n},json(d){this.data=d}});
async function webhook(session,{secret='whsec_live',livemode=true}={}){
  const payload=JSON.stringify({id:'evt_live',type:'checkout.session.completed',livemode,data:{object:session}});
  const res=response();
  await handler.handleStripeWebhook({body:Buffer.from(payload),get:()=>sdk.webhooks.generateTestHeaderString({payload,secret})},res);
  return res.code;
}
async function checkout(){
  const n=Date.now()*1000+Math.floor(Math.random()*1000);
  const p=await db.product.create({data:{name:'Tee',slug:randomUUID(),printfulId:n,synced:true,variants:{create:{
    printfulId:12,syncVariantId:n,name:'Red XL',sku:'r',size:'XL',color:'Red',retailPrice:'33.00',price:33,availabilityStatus:'active'
  }}},include:{variants:true}});
  const cart=await db.cart.create({data:{items:{create:{productId:p.id,variantId:p.variants[0].id,quantity:2}}}});
  nextId='cs_live_'+randomUUID().replaceAll('-','');
  const res=response();
  await handler.createCheckoutSession({body:{cartId:cart.id},get:name=>name==='x-cart-token'?signGuestCart(cart.id):undefined},res);
  const id=params?.metadata.snapshot;
  const session={id:nextId,metadata:{snapshot:id},livemode:true,status:'complete',mode:'payment',payment_status:'paid',
    payment_intent:'pi_1',currency:'usd',amount_subtotal:6600,amount_total:7299,shipping_cost:{amount_total:699},
    customer_details:{email:'buyer@example.com'},collected_information:{shipping_details:{
      name:'Buyer',address:{line1:'123 Main',city:'Portland',state:'OR',country:'US',postal_code:'97201'}}}};
  sessions[nextId]=session;
  return {res,session,variant:p.variants[0],
    order:()=>db.order.findUnique({where:{stripeSessionId:session.id}}),
    snap:()=>db.checkoutSnapshot.findUnique({where:{id}})};
}
test('live checkout',async t=>{
  t.after(()=>db.$disconnect());
  await t.test('charges the live shipping price and waits in Printful as a draft',async()=>{
    const c=await checkout();
    assert.equal(c.res.code,200);
    assert.equal(params.shipping_options[0].shipping_rate_data.fixed_amount.amount,699);
    assert.equal(params.shipping_options[0].shipping_rate_data.display_name,'Standard shipping');
    assert.equal(await webhook(c.session,{secret:'whsec_test'}),400);
    assert.equal(await webhook(c.session,{secret:'whsec_test',livemode:false}),200);
    assert.equal(await c.order(),null,'a sandbox event must not settle a live session');
    assert.equal(await webhook(c.session),200);
    assert.equal((await c.order()).status,'PAID');
    assert.equal((await c.snap()).state,'DRAFT');
    assert.ok(!calls.some(x=>x.endsWith('/confirm')));
  });
  await t.test('keeps the receipt when Printful is down, then confirms exactly once',async()=>{
    process.env.PRINTFUL_AUTO_CONFIRM='true';failPost=true;
    const c=await checkout();
    assert.equal(await webhook(c.session),503);
    assert.equal((await c.snap()).state,'RETRY');
    const receipt=response();await handler.reconcile({body:{sessionId:c.session.id}},receipt);
    assert.equal(receipt.code,200);
    failPost=false;calls=[];
    const retry=response();await handler.retryFulfillment({params:{orderId:String((await c.order()).id)}},retry);
    assert.equal(retry.data.state,'SUBMITTED');
    assert.equal(await webhook(c.session),200);
    assert.equal(calls.filter(x=>x.startsWith('post')).length,2,'one create and one confirm');
  });
  await t.test('does not count a rejected confirmation as submitted',async()=>{
    confirmStatus='failed';
    const c=await checkout();
    assert.equal(await webhook(c.session),503);
    assert.equal((await c.snap()).state,'RETRY');
    confirmStatus='pending';
  });
  await t.test('never sends a refunded order to Printful',async()=>{
    refunded=true;calls=[];
    const c=await checkout();
    assert.equal(await webhook(c.session),200);
    assert.equal((await c.order()).status,'REFUNDED');
    assert.equal(calls.length,0);
    refunded=false;
  });
  await t.test('switching off stops new live checkouts but finishes paid ones',async()=>{
    const c=await checkout();
    process.env.LIVE_CHECKOUT_ENABLED='false';
    const cfg=response();handler.getCheckoutConfig({},cfg);
    assert.deepEqual(cfg.data,{mode:'test',shippingCents:500});
    assert.equal(await webhook(c.session),200);
    assert.equal((await c.snap()).state,'SUBMITTED');
    process.env.LIVE_CHECKOUT_ENABLED='true';
  });
  await t.test('a missing live setting turns checkout off instead of falling back to test',async()=>{
    delete process.env.STRIPE_LIVE_WEBHOOK_SECRET;
    assert.equal((await checkout()).res.code,503);
    process.env.STRIPE_LIVE_WEBHOOK_SECRET='whsec_live';
  });
});
