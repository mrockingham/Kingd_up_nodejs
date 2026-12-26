// Sets: products offered together, bought through the normal cart and checkout.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const express=require('express');
const jwt=require('jsonwebtoken');
const {PrismaClient}=require('@prisma/client');
Object.assign(process.env,{DATABASE_URL:'file:'+path.resolve(__dirname,'../prisma/test.db'),
  JWT_SECRET:'test-only-secret',PRINTFUL_API_KEY:'fake',PRINTFUL_BASE_URL:'https://api.printful.com',
  STRIPE_LIVE_SECRET_KEY:'sk_live_fixture',STRIPE_LIVE_WEBHOOK_SECRET:'whsec_live',LIVE_CHECKOUT_ENABLED:'true'});
delete process.env.PRINTFUL_AUTO_CONFIRM;
const Stripe=require('stripe'),axios=require('axios'),sid='cs_live_'+Date.now();
let params,sent;
const sdk=new Stripe('sk_live_fixture');
sdk.customers.create=async()=>({id:'cus_1'});
sdk.checkout.sessions.create=async p=>{params=p;return {id:sid,livemode:true,url:'https://checkout.stripe.com/x'}};
sdk.paymentIntents.retrieve=async()=>({latest_charge:{refunded:false}});
require.cache[require.resolve('stripe')].exports=class extends Stripe { constructor(){return sdk} };
axios.defaults.adapter=async cfg=>{
  if(cfg.url==='/shipping/rates') return {status:200,data:{result:[{id:'STANDARD',rate:'5.00',currency:'USD'}]}};
  if(cfg.method==='get') return {status:sent?200:404,data:{result:sent}};
  assert.equal(cfg.url,'/orders');
  sent={...JSON.parse(cfg.data),status:'draft',id:1};
  return {status:200,data:{result:sent}};
};
BigInt.prototype.toJSON=function(){return this.toString()};
const db=new PrismaClient();
const app=express();app.use(express.json());
for(const [at,file] of [['/api/admin','admin'],['/sets','set'],['/cart/items','cartItem'],['/cart','cart'],['/checkout','checkout']])
  app.use(at,require(`../dist/routes/${file}.routes`).default);

const {settle}=require('../dist/controllers/checkout.controller');

test('sets',async t=>{
  const server=app.listen(0);
  t.after(async()=>{server.close();await db.$disconnect()});
  const base=Date.now()*10;
  const user=(name,isAdmin)=>db.user.create({data:{email:`${name}${base}@example.com`,name,passwordHash:'x',isAdmin}});
  const [boss,shopper]=[await user('setboss',true),await user('setshopper',false)];
  const call=async(method,url,{as,body,...headers}={})=>{
    const r=await fetch(`http://127.0.0.1:${server.address().port}${url}`,{method,body:body&&JSON.stringify(body),
      headers:{'content-type':'application/json',...(as?{authorization:'Bearer '+jwt.sign({userId:as.id},'test-only-secret')}:{}),...headers}});
    const text=await r.text();let data;try{data=JSON.parse(text)}catch{}
    return {code:r.status,data};
  };
  const product=(n,name,price)=>db.product.create({include:{variants:true},data:{printfulId:base+n,name,slug:name+base,synced:true,
    variants:{create:['M','L'].map((size,i)=>({printfulId:n*10+i,syncVariantId:base+n*10+i,name:size,sku:size,size,color:'Black',
      retailPrice:price.toFixed(2),price,availabilityStatus:'active'}))}}});
  const [hoodie,pants,tee]=[await product(1,'Hoodie',55),await product(2,'Pants',45),await product(3,'Tee',28)];
  const admin=(method,url='',body,as=boss)=>call(method,'/api/admin/sets'+url,{as,body});
  const shown=async()=>(await call('GET','/sets')).data.map(s=>s.id);
  const newCart=async()=>{
    const cart=(await call('POST','/cart',{body:{}})).data,token={'x-cart-token':cart.cartToken};
    return {id:cart.id,token,add:(setId,variantIds,headers=token)=>
      call('POST','/cart/items/set',{...headers,body:{cartId:cart.id,setId,variantIds}})};
  };
  const M=p=>p.variants.find(v=>v.size==='M').id,L=p=>p.variants.find(v=>v.size==='L').id;
  let set;

  await t.test('only admins make sets, from 2 to 4 different products that exist',async()=>{
    const body={name:' Off Duty Set ',productIds:[pants.id,hoodie.id]};
    assert.equal((await admin('POST','',body,shopper)).code,403);
    for(const bad of [{},{...body,name:' '},{...body,productIds:[hoodie.id]},{...body,productIds:[hoodie.id,hoodie.id]},
      {...body,productIds:'12'},{...body,description:5},{...body,discountPercent:51},{...body,discountPercent:2.5}])
      assert.equal((await admin('POST','',bad)).code,400,JSON.stringify(bad));
    assert.equal((await admin('POST','',{...body,productIds:[hoodie.id,999999999]})).code,404);
    const made=await admin('POST','',body);
    assert.equal(made.code,201);set=made.data;
    assert.deepEqual([set.name,set.hidden,set.discountPercent,set.products.map(p=>p.id)],['Off Duty Set',true,5,[pants.id,hoodie.id]]);
  });
  await t.test('a new set is hidden until it is turned on',async()=>{
    const cart=await newCart();
    assert.ok(!(await shown()).includes(set.id));
    assert.equal((await cart.add(set.id,[M(hoodie),L(pants)])).code,400);
    assert.equal((await admin('PATCH','/'+set.id,{hidden:false})).code,200);
    assert.ok((await shown()).includes(set.id));
  });
  await t.test('pieces can be reordered or swapped, and bad changes are refused',async()=>{
    for(const bad of [{},{id:5},{constructor:'x'},{hidden:'no'},{productIds:[hoodie.id]}])
      assert.equal((await admin('PATCH','/'+set.id,bad)).code,400,JSON.stringify(bad));
    assert.equal((await admin('PATCH','/999999999',{hidden:false})).code,404);
    const changed=await admin('PATCH','/'+set.id,{productIds:[hoodie.id,pants.id]});
    assert.deepEqual(changed.data.products.map(p=>p.id),[hoodie.id,pants.id]);
  });
  await t.test('a set adds one of each piece, each in its own size',async()=>{
    const cart=await newCart();
    const first=await cart.add(set.id,[L(pants),M(hoodie)]);
    assert.equal(first.code,200);assert.deepEqual([first.data.total,first.data.setSavings],[95,5]);
    assert.deepEqual(first.data.items.map(i=>[i.productId,i.variant.size,i.quantity]),[[hoodie.id,'M',1],[pants.id,'L',1]]);
    const again=await cart.add(set.id,[M(hoodie),M(pants)]);
    assert.equal(again.data.total,190);
    assert.deepEqual(again.data.items.map(i=>i.quantity).sort(),[1,1,2]);
  });
  await t.test('only complete sets cost less, and only while the set is in the shop',async()=>{
    const cart=await newCart();
    const put=async(p,variantId,quantity)=>{const {data}=await call('POST','/cart/items',{...cart.token,
      body:{cartId:cart.id,productId:p.id,variantId,quantity}});return [data.total,data.setSavings]};
    assert.deepEqual(await put(hoodie,M(hoodie),2),[110,0]);
    assert.deepEqual(await put(pants,L(pants),1),[150,5],'one hoodie and the pants are a set');
    assert.deepEqual(await put(tee,M(tee),1),[178,5]);
    await admin('PATCH','/'+set.id,{hidden:true});
    const view=async()=>(await call('GET','/cart/'+cart.id,cart.token)).data;
    assert.deepEqual([(await view()).total,(await view()).setSavings],[183,0]);
    await admin('PATCH','/'+set.id,{hidden:false,discountPercent:0});
    assert.equal((await view()).total,183);
    await admin('PATCH','/'+set.id,{discountPercent:5});
    const pantsLine=(await view()).items.find(i=>i.productId===pants.id);
    await call('DELETE','/cart/items/'+pantsLine.id,cart.token);
    assert.deepEqual([(await view()).total,(await view()).setSavings],[138,0]);
  });
  await t.test('Stripe charges the set price, and Printful and the bag see whole items',async()=>{
    const cart=await newCart();
    await cart.add(set.id,[M(hoodie),L(pants)]);
    await call('POST','/cart/items',{...cart.token,body:{cartId:cart.id,productId:hoodie.id,variantId:M(hoodie),quantity:1}});
    const started=await call('POST','/checkout/create-checkout-session',{...cart.token,body:{cartId:cart.id,address:{name:'A',
      email:'a@example.com',line1:'1 St',line2:'',city:'Richmond',state:'VA',zip:'23220',country:'US'}}});
    assert.equal(started.code,200);
    assert.deepEqual(params.line_items.map(i=>[i.quantity,i.price_data.unit_amount]),[[1,5225],[1,5500],[1,4275]]);
    const snapshot=params.metadata.snapshot;
    assert.equal((await db.checkoutSnapshot.findUnique({where:{id:snapshot}})).subtotal,15000);
    assert.equal(await settle({id:sid,metadata:{snapshot},livemode:true,status:'complete',mode:'payment',payment_status:'paid',
      currency:'usd',amount_subtotal:15000,amount_total:15500,shipping_cost:{amount_subtotal:500},payment_intent:'pi_1'}),true);
    const order=await db.order.findUnique({where:{stripeSessionId:sid},include:{orderItems:true}});
    assert.equal(order.total,155);
    assert.equal(order.orderItems.reduce((sum,i)=>sum+i.quantity*i.price,0),150);
    assert.deepEqual(sent.items,[{sync_variant_id:base+10,quantity:2},{sync_variant_id:base+21,quantity:1}]);
    assert.equal(await db.cartItem.count({where:{cartId:cart.id}}),0,'the bag is emptied');
  });
  await t.test('adds nothing when a piece is missing, doubled or foreign, or the bag is full',async()=>{
    const cart=await newCart();
    for(const ids of [[],[M(hoodie)],[M(hoodie),L(hoodie)],[M(hoodie),M(tee)],[M(hoodie),M(pants),M(tee)],[M(hoodie),999999999]])
      assert.equal((await cart.add(set.id,ids)).code,400,JSON.stringify(ids));
    assert.equal((await cart.add(set.id,[M(hoodie),M(pants)],{})).code,404,'someone else’s bag');
    await db.cartItem.create({data:{cartId:cart.id,productId:pants.id,variantId:M(pants),quantity:99}});
    assert.equal((await cart.add(set.id,[M(hoodie),M(pants)])).code,400);
    assert.equal(await db.cartItem.count({where:{cartId:cart.id}}),1);
  });
  await t.test('hiding one piece takes the set out of the shop, not the other piece',async()=>{
    const cart=await newCart();
    await db.product.update({where:{id:pants.id},data:{hidden:true}});
    assert.ok(!(await shown()).includes(set.id));
    assert.equal((await cart.add(set.id,[M(hoodie),M(pants)])).code,400);
    assert.equal((await call('POST','/cart/items',{...cart.token,
      body:{cartId:cart.id,productId:hoodie.id,variantId:M(hoodie),quantity:1}})).code,200);
    assert.ok((await admin('GET')).data.some(s=>s.id===set.id));
  });
  await t.test('deleting a set keeps its products',async()=>{
    assert.equal((await admin('DELETE','/'+set.id,undefined,shopper)).code,403);
    assert.equal((await admin('DELETE','/'+set.id)).code,204);
    assert.equal((await admin('DELETE','/'+set.id)).code,404);
    assert.equal(await db.product.count({where:{id:{in:[hoodie.id,pants.id]}}}),2);
  });
});
