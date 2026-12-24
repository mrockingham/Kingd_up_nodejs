// Cart and order access, and hiding products that left Printful, over real HTTP routes.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const axios=require('axios');
const express=require('express');
const jwt=require('jsonwebtoken');
const {PrismaClient}=require('@prisma/client');
Object.assign(process.env,{DATABASE_URL:'file:'+path.resolve(__dirname,'../prisma/test.db'),
  JWT_SECRET:'test-only-secret',PRINTFUL_API_KEY:'fake',PRINTFUL_BASE_URL:'https://api.printful.com'});
BigInt.prototype.toJSON=function(){return this.toString()};
let catalog=[];
axios.defaults.adapter=async cfg=>{
  assert.equal(cfg.method,'get');
  const id=cfg.url.split('/')[3];
  if(!id) return {status:200,data:{result:catalog.map(id=>({id})),paging:{total:catalog.length}}};
  return {status:200,data:{result:{sync_product:{id,name:'Tee '+id},sync_variants:[{id:Number(id)+1,variant_id:5,
    name:'Tee / M',retail_price:'20.00',files:[],availability_status:'active'}]}}};
};
const db=new PrismaClient();
const app=express();app.use(express.json());
for(const [at,file] of [['/orders','order'],['/cart/items','cartItem'],['/cart','cart'],['/products','product']])
  app.use(at,require(`../dist/routes/${file}.routes`).default);
test('access',async t=>{
  const server=app.listen(0);
  t.after(async()=>{server.close();await db.$disconnect()});
  const call=async(method,url,{body,...headers}={})=>{
    const r=await fetch(`http://127.0.0.1:${server.address().port}${url}`,{method,
      headers:{'content-type':'application/json',...headers},body:body&&JSON.stringify(body)});
    const text=await r.text();let data;try{data=JSON.parse(text)}catch{}
    return {code:r.status,data};
  };
  const base=Date.now()*10;catalog=[base,base+5];
  const {syncPrintfulProducts}=require('../dist/services/printful.services');
  await syncPrintfulProducts({hideNew:false});
  const [a,b]=await Promise.all(catalog.map(printfulId=>db.product.findUnique({where:{printfulId},include:{variants:true}})));
  const user=n=>db.user.create({data:{email:`${n}${base}@example.com`,name:n,passwordHash:'x'}});
  const [ann,bob]=[await user('ann'),await user('bob')];
  const auth=u=>({authorization:'Bearer '+jwt.sign({userId:u.id},'test-only-secret')});
  const line=(cartId,quantity,p=a)=>({cartId,productId:p.id,variantId:p.variants[0].id,quantity});

  await t.test('guest carts need their token',async()=>{
    const {data:cart}=await call('POST','/cart',{body:{userId:ann.id}});
    assert.equal(cart.userId,null,'a body userId is ignored');
    const {data:other}=await call('POST','/cart',{body:{}});
    const mine={'x-cart-token':cart.cartToken},theirs={'x-cart-token':other.cartToken};
    assert.equal((await call('POST','/cart/items',{...mine,body:line(cart.id,2)})).data.total,40);
    assert.equal((await call('POST','/cart/items',{...theirs,body:line(cart.id,1)})).code,404);
    assert.equal((await call('POST','/cart/items',{...mine,body:line(cart.id,-2)})).code,400);
    assert.equal((await call('GET','/cart/'+cart.id)).code,404);
    assert.equal((await call('GET','/cart/'+cart.id,theirs)).code,404);
    const {data:full}=await call('GET','/cart/'+cart.id,mine);
    assert.equal((await call('DELETE','/cart/items/'+full.items[0].id,theirs)).code,404);
    assert.equal((await call('DELETE','/cart/items/'+full.items[0].id,mine)).code,200);
  });
  await t.test('account carts need that login',async()=>{
    const {data:cart}=await call('POST','/cart',{...auth(ann),body:{}});
    assert.equal(cart.userId,ann.id);
    assert.equal((await call('GET','/cart/'+cart.id,auth(bob))).code,404);
    assert.equal((await call('GET','/cart/'+cart.id,auth(ann))).code,200);
  });
  await t.test('order history works, only for the owner, and orders cannot be posted',async()=>{
    const order=await db.order.create({data:{userId:ann.id,total:20,orderItems:{create:{
      productId:b.id,variantId:b.variants[0].id,quantity:1,price:20}}}});
    assert.deepEqual((await call('GET','/orders/myorders',auth(ann))).data.map(o=>o.id),[order.id]);
    assert.deepEqual((await call('GET','/orders/myorders',auth(bob))).data,[]);
    assert.equal((await call('GET','/orders/'+order.id,auth(ann))).code,200);
    assert.equal((await call('GET','/orders/'+order.id,auth(bob))).code,404);
    assert.equal((await call('GET','/orders/myorders')).code,401);
    assert.equal((await call('POST','/orders',{body:{items:[],total:1}})).code,404);
  });
  await t.test('sync hides what left Printful, but not when the list is empty',async()=>{
    catalog=[base];await syncPrintfulProducts();
    const listed=async()=>(await call('GET','/products?limit=100')).data.data.map(p=>p.id);
    assert.ok((await listed()).includes(a.id));assert.ok(!(await listed()).includes(b.id));
    assert.equal((await call('GET','/products/id/'+b.id)).code,404);
    assert.equal((await db.variant.findUnique({where:{id:b.variants[0].id}})).availabilityStatus,'discontinued');
    assert.equal(await db.orderItem.count({where:{productId:b.id}}),1,'past orders keep their product');
    catalog=[];await assert.rejects(syncPrintfulProducts());
    assert.ok((await listed()).includes(a.id));
  });
});
