// Shipping updates and order emails with Printful and Resend stubbed.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const path=require('node:path');
const axios=require('axios');
const {PrismaClient}=require('@prisma/client');
Object.assign(process.env,{
  DATABASE_URL:'file:'+path.resolve(__dirname,'../prisma/test.db'),JWT_SECRET:'test-only-secret',
  PRINTFUL_API_KEY:'fake',PRINTFUL_BASE_URL:'https://api.printful.com',
  RENDER_EXTERNAL_URL:'https://backend.example',FRONTEND_URL:'https://shop.example'
});
delete process.env.RESEND_API_KEY;delete process.env.EMAIL_FROM;delete process.env.EMAIL_REPLY_TO;
const db=new PrismaClient();
let remote={},hook=null,hookStatus=200,mails=[],mailStatus=200,reads=0;
axios.defaults.adapter=async cfg=>{
  const fail=status=>{throw new axios.AxiosError('x','x',cfg,null,{status})};
  if(cfg.url==='https://api.resend.com/emails'){
    if(mailStatus!==200) fail(mailStatus);
    mails.push({...JSON.parse(cfg.data),key:cfg.headers.get('Idempotency-Key')});return {status:200,data:{id:'m'}};
  }
  if(cfg.url==='/webhooks'){
    if(hookStatus!==200) fail(hookStatus);
    if(cfg.method==='post') hook=JSON.parse(cfg.data);
    return {status:200,data:{result:hook ?? {url:null,types:[]}}};
  }
  reads++;assert.equal(cfg.method,'get','order reads only');
  const order=remote[cfg.url.split('/').at(-1)];
  if(!order) fail(404);
  return {status:200,data:{result:order}};
};
const handler=require('../dist/controllers/shipping.controller');
const {sendPendingEmails}=require('../dist/services/orderEmails.services');
const response=()=>({code:200,status(n){this.code=n;return this},sendStatus(n){this.code=n},json(d){this.data=d}});
async function call(fn,req={}){const res=response();await handler[fn](req,res);await sendPendingEmails();return res;}
const event=(order,shipment,type='package_shipped')=>call('handlePrintfulWebhook',{body:{type,data:{order:{id:order},shipment:{id:shipment}}}});
let next=Date.now();
const parcel=(id,items,extra)=>({id,carrier:'USPS',service:'Ground',tracking_number:'94'+id,tracking_url:'https://tools.usps.com/'+id,
  shipped_at:1766500000,created:1766500000,reshipment:false,items,...extra});
async function order({live=true,admin,status}={}){
  const n=next++,printfulId=String(n),sessionId=(live?'cs_live_':'cs_test_')+randomUUID().replaceAll('-','');
  const p=await db.product.create({data:{name:'Tee <b>',slug:randomUUID(),printfulId:n,variants:{create:{
    printfulId:12,syncVariantId:n,name:'Red XL',sku:'r',size:'XL',color:'Red',retailPrice:'33.00',price:33,availabilityStatus:'active'}}},include:{variants:true}});
  await db.checkoutSnapshot.create({data:{id:randomUUID(),sessionId,cartId:1,lines:[],subtotal:6600,shipping:699,state:'SUBMITTED',printfulId,
    address:{name:'Buyer',email:`typed${n}@example.com`}}});
  const o=await db.order.create({data:{stripeSessionId:sessionId,total:72.99,shippingCost:6.99,tax:0,status:status ?? (live?'PAID':'TEST_PAID'),
    ...(admin===undefined ? {guest:{create:{name:'Buyer',email:'guest@example.com',phone:''}}}
      : {user:{create:{name:'U',email:randomUUID()+'@example.com',passwordHash:'x',isAdmin:admin}}}),
    shipping:{create:{line1:'123 Main',city:'Richmond',state:'VA',zip:'23220',country:'US'}},
    orderItems:{create:{productId:p.id,variantId:p.variants[0].id,quantity:2,price:33}}}});
  remote[printfulId]={id:n,status:'inprocess',items:[{id:1,quantity:2}],shipments:[]};
  return {id:o.id,printfulId,remote:remote[printfulId],email:`typed${n}@example.com`,sessionId,
    load:()=>db.order.findUnique({where:{id:o.id},include:{shipments:{orderBy:{id:'asc'}}}})};
}
test('shipping updates and order emails',async t=>{
  await db.shipment.deleteMany();await db.orderItem.deleteMany();await db.order.deleteMany();
  t.after(()=>db.$disconnect());
  await t.test('saves what Printful says, one package at a time',async()=>{
    const o=await order();
    o.remote.shipments=[parcel(next++,[{item_id:1,quantity:1}])];
    assert.equal((await event(o.printfulId,o.remote.shipments[0].id)).code,200);
    let saved=await o.load();
    assert.equal(saved.status,'PARTIALLY_SHIPPED');
    assert.equal(saved.shipments[0].trackingUrl,o.remote.shipments[0].tracking_url);
    assert.equal(saved.shipments[0].shippedAt.getTime(),1766500000000);
    // The status still lags here, but every item is accounted for.
    o.remote.shipments.push(parcel(next++,[{item_id:1,quantity:1}],{tracking_url:'javascript:alert(1)'}));
    for(let i=0;i<2;i++) assert.equal((await event(o.printfulId,o.remote.shipments[1].id)).code,200);
    saved=await o.load();
    assert.equal(saved.status,'SHIPPED');assert.equal(saved.shipments.length,2,'a repeated call adds nothing');
    assert.equal(saved.shipments[1].trackingUrl,null,'only web links are kept');
  });
  await t.test('a replacement does not count as the missing item',async()=>{
    const o=await order();
    o.remote.shipments=[parcel(next++,[{item_id:1,quantity:1}]),parcel(next++,[{item_id:1,quantity:1}],{reshipment:true})];
    await event(o.printfulId,o.remote.shipments[1].id);
    assert.equal((await o.load()).status,'PARTIALLY_SHIPPED');
  });
  await t.test('a forged call cannot change an order',async()=>{
    const o=await order();
    assert.equal((await event(o.printfulId,5)).code,503,'Printful lists no such package, so it is asked again later');
    assert.equal((await o.load()).status,'PAID');assert.equal((await o.load()).shipments.length,0);
    reads=0;
    for(const id of ['1/../../x',{},null,999]) assert.equal((await event(id,5)).code,200);
    assert.equal((await call('handlePrintfulWebhook',{})).code,200);
    assert.equal((await event(o.printfulId,5,'order_updated')).code,200);
    assert.equal(reads,0,'unknown orders never reach Printful');
  });
  await t.test('keeps a later status and asks Printful to retry after a failure',async()=>{
    const o=await order({status:'DELIVERED'});
    o.remote.shipments=[parcel(next++,[{item_id:1,quantity:2}])];o.remote.status='fulfilled';
    await event(o.printfulId,o.remote.shipments[0].id);
    assert.equal((await o.load()).status,'DELIVERED');
    delete remote[o.printfulId];
    assert.equal((await event(o.printfulId,5)).code,503);
  });
  await t.test('an admin can check one order by hand',async()=>{
    const o=await order();
    o.remote.shipments=[parcel(next++,[{item_id:1,quantity:2}])];o.remote.status='fulfilled';
    assert.deepEqual((await call('syncOrderShipping',{params:{orderId:String(o.id)}})).data,{shipments:1});
    assert.equal((await o.load()).status,'SHIPPED');
    assert.equal((await call('syncOrderShipping',{params:{orderId:'99999999'}})).code,404);
    assert.equal((await call('syncOrderShipping',{params:{orderId:'x'}})).code,404);
  });
  await t.test('turning it on points Printful here and keeps our other events',async()=>{
    hook={url:'https://old.example/hook',types:['stock_updated'],params:{stock_updated:{product_ids:[5]}}};
    assert.deepEqual((await call('shippingUpdatesStatus')).data,{on:false,otherUrl:'https://old.example/hook',emailsOn:false});
    assert.equal((await call('turnOnShippingUpdates')).data.on,true);
    assert.deepEqual(hook,{url:'https://backend.example/printful-webhook',types:['package_shipped']});
    hook.types=['order_failed'];
    assert.equal((await call('shippingUpdatesStatus')).data.on,false);
    await call('turnOnShippingUpdates');
    assert.deepEqual(hook.types,['order_failed','package_shipped']);
    hookStatus=403;
    const refused=await call('shippingUpdatesStatus');
    assert.equal(refused.code,502);assert.match(refused.data.error,/permission/);
    hookStatus=200;
  });
  await t.test('no email goes out until both settings exist',async()=>{
    process.env.RESEND_API_KEY='re_fake';await sendPendingEmails();
    assert.equal(mails.length,0);
  });
  await t.test('emails each customer once, and retries a failure',async()=>{
    // Orders from the earlier cases are not part of this one.
    await db.order.updateMany({data:{confirmationSentAt:new Date()}});await db.shipment.updateMany({data:{emailSentAt:new Date()}});
    process.env.EMAIL_FROM="King'd Up <orders@kingdup.com>";
    const o=await order();
    mailStatus=500;await sendPendingEmails();
    assert.equal((await o.load()).confirmationSentAt,null);
    mailStatus=200;await Promise.all([sendPendingEmails(),sendPendingEmails()]);
    assert.equal(mails.length,1);
    const [mail]=mails;
    assert.deepEqual(mail.to,[o.email]);assert.equal(mail.key,'kingdup-order-'+o.id);
    assert.ok(mail.html.includes('Tee &lt;b&gt;')&&!mail.html.includes('Tee <b>'),'names are escaped');
    assert.ok(mail.text.includes('$72.99')&&mail.text.includes('/order-success?session_id='+o.sessionId));
    mails=[];
    o.remote.shipments=[parcel(next++,[{item_id:1,quantity:2}])];o.remote.status='fulfilled';
    for(let i=0;i<2;i++) await event(o.printfulId,o.remote.shipments[0].id);
    assert.equal(mails.length,1);
    assert.match(mails[0].subject,/has shipped/);assert.ok(mails[0].html.includes(o.remote.shipments[0].tracking_url));
  });
  await t.test('skips refunds, old orders and other people\'s test orders',async()=>{
    mails=[];
    await order({status:'REFUNDED'});await order({live:false});await order({live:false,admin:false});
    const old=await order();await db.order.update({where:{id:old.id},data:{createdAt:new Date(Date.now()-4*864e5)}});
    const mine=await order({live:false,admin:true});
    await sendPendingEmails();
    assert.deepEqual(mails.map(m=>m.to[0]),[mine.email]);
    assert.match(mails[0].subject,/^\[Test\]/);assert.match(mails[0].text,/No real payment/);
    assert.ok(mails[0].text.includes('/account/orders/'+mine.id));
  });
});
