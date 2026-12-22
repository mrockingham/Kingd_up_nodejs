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
  LIVE_CHECKOUT_ENABLED:'true',
  PRINTFUL_API_KEY:'fake',PRINTFUL_BASE_URL:'https://api.printful.com',
  // Must never apply to a live payment.
  PRINTFUL_DRAFT_TEST_ORDER_ID:'1'
});
delete process.env.PRINTFUL_AUTO_CONFIRM;delete process.env.STRIPE_LIVE_TAX_ENABLED;delete process.env.STRIPE_TAX_ENABLED;
const db=new PrismaClient();
let params,customer,quoted,quote,nextId,refunded=false,sessions={};
const sdk=new Stripe('sk_live_fixture');
sdk.customers.create=async c=>{customer=c;return {id:'cus_1'}};
sdk.checkout.sessions.create=async p=>{params=p;return {id:nextId,livemode:nextId.startsWith('cs_live_'),url:'https://checkout.stripe.com/live'}};
sdk.checkout.sessions.retrieve=async id=>sessions[id];
sdk.paymentIntents.retrieve=async()=>({latest_charge:{refunded}});
require.cache[require.resolve('stripe')].exports=class extends Stripe { constructor(){super('sk_live_fixture');return sdk} };
const printful={};let calls=[],lastId=900,failPost=false,confirmStatus='pending';
const STANDARD=[{id:'EXPRESS',rate:'20.00',currency:'USD'},{id:'STANDARD',rate:'6.99',currency:'USD'}];
axios.defaults.adapter=async cfg=>{
  if(cfg.url==='/shipping/rates'){
    quoted=JSON.parse(cfg.data);
    if(typeof quote==='number') throw new axios.AxiosError('x','x',cfg,null,{status:quote});
    return {status:200,data:{result:quote ?? STANDARD}};
  }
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
const address={name:'Buyer',email:'buyer@example.com',line1:'123 Main',city:'Richmond',state:'va',zip:'23220',country:'US'};
async function checkout({to=address,tax=0}={}){
  const n=Date.now()*1000+Math.floor(Math.random()*1000);
  const p=await db.product.create({data:{name:'Tee',slug:randomUUID(),printfulId:n,synced:true,variants:{create:{
    printfulId:12,syncVariantId:n,name:'Red XL',sku:'r',size:'XL',color:'Red',retailPrice:'33.00',price:33,availabilityStatus:'active'
  }}},include:{variants:true}});
  const cart=await db.cart.create({data:{items:{create:{productId:p.id,variantId:p.variants[0].id,quantity:2}}}});
  nextId='cs_live_'+randomUUID().replaceAll('-','');
  const res=response();
  await handler.createCheckoutSession({body:{cartId:cart.id,address:to},get:name=>name==='x-cart-token'?signGuestCart(cart.id):undefined},res);
  const id=params?.metadata.snapshot;
  const session={id:nextId,metadata:{snapshot:id},livemode:true,status:'complete',mode:'payment',payment_status:'paid',
    payment_intent:'pi_1',currency:'usd',amount_subtotal:6600,amount_total:7299+tax,total_details:{amount_tax:tax},shipping_cost:{amount_subtotal:699,amount_total:699},
    customer_details:{email:'buyer@example.com'}};
  sessions[nextId]=session;
  return {res,session,variant:p.variants[0],
    order:()=>db.order.findUnique({where:{stripeSessionId:session.id},include:{shipping:true}}),
    snap:()=>db.checkoutSnapshot.findUnique({where:{id}})};
}
test('live checkout',async t=>{
  t.after(()=>db.$disconnect());
  await t.test('charges Printful\'s shipping price and waits in Printful as a draft',async()=>{
    const c=await checkout();
    assert.equal(c.res.code,200);
    assert.equal(params.shipping_options[0].shipping_rate_data.fixed_amount.amount,699);
    assert.deepEqual(quoted.items,[{variant_id:12,quantity:2}]);
    assert.equal(quoted.recipient.state_code,'VA');
    assert.equal(customer.shipping.address.postal_code,'23220');
    assert.equal(params.customer,'cus_1');
    assert.equal(params.shipping_address_collection,undefined,'the quoted address must not be editable');
    assert.equal(params.automatic_tax,undefined);
    assert.equal(await webhook(c.session,{secret:'whsec_test'}),400);
    assert.equal(await webhook(c.session,{secret:'whsec_test',livemode:false}),200);
    assert.equal(await c.order(),null,'a sandbox event must not settle a live session');
    assert.equal(await webhook(c.session),200);
    const order=await c.order();
    assert.equal(order.status,'PAID');assert.equal(order.shippingCost,6.99);assert.equal(order.tax,0);
    assert.equal(order.shipping.zip,'23220');
    const sent=Object.values(printful).at(-1);
    assert.equal(sent.shipping,'STANDARD');assert.equal(sent.recipient.state_code,'VA');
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
    assert.deepEqual(cfg.data,{mode:'test'});
    assert.equal(await webhook(c.session),200);
    assert.equal((await c.snap()).state,'SUBMITTED');
    process.env.LIVE_CHECKOUT_ENABLED='true';
  });
  await t.test('a missing live setting turns checkout off instead of falling back to test',async()=>{
    delete process.env.STRIPE_LIVE_WEBHOOK_SECRET;
    assert.equal((await checkout()).res.code,503);
    process.env.STRIPE_LIVE_WEBHOOK_SECRET='whsec_live';
  });
  await t.test('adds Stripe tax only when it is switched on, and records it',async()=>{
    process.env.STRIPE_LIVE_TAX_ENABLED='true';
    const c=await checkout({tax:396});
    assert.deepEqual(params.automatic_tax,{enabled:true});
    assert.equal(params.line_items[0].price_data.tax_behavior,'exclusive');
    assert.equal(params.shipping_options[0].shipping_rate_data.tax_code,'txcd_92010001');
    assert.equal(await handler.settle({...c.session,amount_total:7299}).catch(()=>'mismatch'),'mismatch');
    assert.equal(await webhook(c.session),200);
    const order=await c.order();
    assert.equal(order.tax,3.96);assert.equal(order.total,76.95);assert.equal(order.shippingCost,6.99);
    delete process.env.STRIPE_LIVE_TAX_ENABLED;
  });
  await t.test('bad or undeliverable addresses never reach Stripe',async()=>{
    params=undefined;
    for(const bad of [undefined,{...address,country:'GB'},{...address,state:'ON'},{...address,zip:'1'},{...address,email:'x'},{...address,line1:' '}]){
      const c=await checkout({to:bad ?? null});assert.equal(c.res.code,400);assert.ok(c.res.data.error);
    }
    quote=400;assert.equal((await checkout()).res.code,422);
    quote=[];assert.equal((await checkout()).res.code,422);
    quote=500;assert.equal((await checkout()).res.code,502);
    quote=[{id:'STANDARD',rate:'6.99',currency:'EUR'}];assert.equal((await checkout()).res.code,422);
    quote=[{id:'ECONOMY',rate:'4.10',currency:'USD'},{id:'EXPRESS',rate:'20',currency:'USD'}];
    assert.equal(params,undefined);
    assert.equal((await checkout()).res.code,200);
    assert.equal(params.shipping_options[0].shipping_rate_data.fixed_amount.amount,410);
    quote=undefined;
  });
  await t.test('a checkout started before the address form still settles',async()=>{
    const c=await checkout();
    await db.checkoutSnapshot.updateMany({where:{sessionId:c.session.id},data:{shippingMethod:null}});
    await db.$executeRaw`UPDATE CheckoutSnapshot SET address=NULL WHERE sessionId=${c.session.id}`;
    const session={...c.session,collected_information:{shipping_details:{name:'Old',address:{line1:'9 Old',
      city:'Portland',state:'OR',country:'US',postal_code:'97201'}}}};
    assert.equal(await webhook(session),200);
    assert.equal((await c.order()).shipping.zip,'97201');
  });
});
