// Run with node --test test/checkout.cjs after compiling with the SQLite test schema.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const path=require('node:path');
const Stripe=require('stripe');
const axios=require('axios');
const {PrismaClient}=require('@prisma/client');
const dbFile=path.resolve(__dirname,'../prisma/test.db');
process.env.DATABASE_URL='file:'+dbFile;
process.env.STRIPE_SECRET_KEY='sk_test_fixture';
process.env.STRIPE_WEBHOOK_SECRET='whsec_fixture';
process.env.JWT_SECRET='test-only-secret';
process.env.PRINTFUL_API_KEY='fake';
delete process.env.LIVE_CHECKOUT_ENABLED;delete process.env.STRIPE_LIVE_SECRET_KEY;
process.env.PRINTFUL_BASE_URL='https://api.printful.com';
delete process.env.PRINTFUL_DRAFT_TEST_ORDER_ID;
const db=new PrismaClient();
let expectedId,params,paid,draft,posts=0;
const sid='cs_test_'+randomUUID().replaceAll('-','');
const sdk=new Stripe('sk_test_fixture');
sdk.customers.create=async()=>({id:'cus_1'});
sdk.checkout.sessions.create=async p=>{params=p;return {id:sid,livemode:false,url:'https://checkout.stripe.com/test'}};
sdk.checkout.sessions.retrieve=async id=>{assert.equal(id,sid);return paid};
require.cache[require.resolve('stripe')].exports=class extends Stripe { constructor(){return sdk} };
axios.defaults.adapter=async cfg=>{
  if(cfg.method==='get')return {status:draft?200:404,data:{result:draft}};
  if(cfg.url==='/shipping/rates')return {status:200,data:{result:[{id:'STANDARD',rate:'5.00',currency:'USD'}]}};
  assert.equal(cfg.method,'post');assert.equal(cfg.url,'/orders');assert.equal(cfg.params.confirm,0);
  posts++;
  const body=JSON.parse(cfg.data);
  assert.deepEqual(body.items,[{sync_variant_id:expectedId,quantity:2}]);
  draft={...body,status:'draft',id:812};
  throw Error('simulate lost response after draft creation');
};
const handler=require('../dist/controllers/checkout.controller');
const {signGuestCart}=require('../dist/utils/cartAccess');
function response(){return {code:200,status(n){this.code=n;return this},sendStatus(n){this.code=n},json(data){this.data=data}}}
async function webhook(session,valid=true){
  const payload=JSON.stringify({id:'evt_fixture',type:'checkout.session.completed',livemode:false,data:{object:session}});
  const signature=sdk.webhooks.generateTestHeaderString({payload,secret:valid?'whsec_fixture':'bad'});
  const res=response();
  await handler.handleStripeWebhook({body:Buffer.from(payload),get:()=>signature},res);
  return res.code;
}
test('checkout from a frozen cart, signed retries and draft recovery',async t=>{
  t.after(()=>db.$disconnect());
  const p=await db.product.create({data:{name:'Tee',slug:sid,printfulId:Date.now(),synced:true,variants:{create:{
    printfulId:12,syncVariantId:Date.now(),name:'Red XL',sku:'r',size:'XL',color:'Red',retailPrice:'33.00',price:33,availabilityStatus:'active'
  }}},include:{variants:true}});
  const v=p.variants[0];expectedId=Number(v.syncVariantId);
  const cart=await db.cart.create({data:{}});
  const address={name:'Test Only',email:'kingdup-test@example.com',line1:'123 Test',city:'Portland',state:'OR',zip:'97201',country:'US'};
  const req={body:{cartId:cart.id,price:1,address},get:name=>name==='x-cart-token'?signGuestCart(cart.id):undefined};
  const empty=response();await handler.createCheckoutSession(req,empty);assert.equal(empty.code,400);
  const line=await db.cartItem.create({data:{cartId:cart.id,productId:p.id,variantId:v.id,quantity:2}});
  const stranger=response();await handler.createCheckoutSession({...req,get:()=>undefined},stranger);assert.equal(stranger.code,404);
  const res=response();await handler.createCheckoutSession(req,res);
  assert.equal(res.code,200);assert.equal(params.line_items[0].price_data.unit_amount,3300);
  assert.equal(params.shipping_options[0].shipping_rate_data.fixed_amount.amount,500);
  const id=params.metadata.snapshot;
  await db.cartItem.update({where:{id:line.id},data:{quantity:3}});
  paid={id:sid,metadata:{snapshot:id},livemode:false,status:'complete',mode:'payment',payment_status:'paid',
    currency:'usd',amount_subtotal:6600,amount_total:7100,shipping_cost:{amount_subtotal:500,amount_total:500},
    customer_details:{email:'kingdup-test@example.com'},collected_information:{shipping_details:{
      name:'Test Only',address:{line1:'123 Test',city:'Portland',state:'OR',country:'US',postal_code:'97201'}
    }}};
  assert.equal(await webhook(paid,false),400);
  assert.equal(await handler.settle({...paid,livemode:true}),false);
  assert.equal(await handler.settle({...paid,payment_status:'unpaid'}),false);
  await assert.rejects(handler.settle({...paid,amount_total:100}));
  const where={stripeSessionId:sid};
  assert.equal(await db.order.count({where}),0);
  assert.equal(await webhook(paid),200);
  assert.equal(posts,0);
  process.env.PRINTFUL_DRAFT_TEST_ORDER_ID=String((await db.order.findUnique({where})).id);
  await assert.rejects(handler.replayTestDraft());
  assert.equal(posts,1);
  assert.equal((await db.checkoutSnapshot.findUnique({where:{id}})).state,'RETRY');
  assert.equal(await webhook(paid),200);
  assert.equal(await webhook(paid),200);
  const done=response();await handler.reconcile({body:{sessionId:sid}},done);assert.equal(done.code,200);
  assert.equal(posts,1);assert.equal(await db.order.count({where}),1);
  const order=await db.order.findUnique({where,include:{orderItems:true}});
  assert.equal(order.total,71);assert.equal(order.orderItems[0].quantity,2);
  assert.equal((await db.cartItem.findUnique({where:{id:line.id}})).quantity,3);
  assert.equal((await db.checkoutSnapshot.findUnique({where:{id}})).state,'DRAFT');
  delete process.env.PRINTFUL_DRAFT_TEST_ORDER_ID;
  assert.deepEqual(await require('../dist/services/printful.services').submitOrder({}),{state:'SIMULATED'});
});
