// Clothing types, collections and hidden products, with Printful replaced by a stand-in.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const axios=require('axios');
const express=require('express');
const jwt=require('jsonwebtoken');
const {PrismaClient}=require('@prisma/client');
Object.assign(process.env,{DATABASE_URL:'file:'+path.resolve(__dirname,'../prisma/test.db'),
  JWT_SECRET:'test-only-secret',PRINTFUL_API_KEY:'fake',PRINTFUL_BASE_URL:'https://api.printful.com',
  STRIPE_SECRET_KEY:'sk_test_fake',STRIPE_WEBHOOK_SECRET:'whsec_fake'});
BigInt.prototype.toJSON=function(){return this.toString()};
const base=Date.now()*10,PANTS=base,HOODIE=base+5;
const garments={[PANTS]:'Lane Seven LS16006 Unisex Urban Sweatpants (Black / M)',
  [HOODIE]:'Gildan 18500 Unisex Heavy Blend Hoodie (Black / M)'};
const prints={[HOODIE]:[{type:'default'},{type:'back'},{type:'preview'}],[PANTS]:[{type:'leg_mystery'}]};
axios.defaults.adapter=async cfg=>{
  assert.equal(cfg.method,'get');
  const blank=cfg.url.match(/^\/products\/(\d+)$/)?.[1];
  if(blank) return {status:200,data:{result:{product:{files:[{type:'default',additional_price:null},{type:'back',additional_price:'5.95'}]},
    variants:[{id:5,price:'12.25'}]}}};
  const id=cfg.url.split('/')[3];
  if(!id) return {status:200,data:{result:Object.keys(garments).map(id=>({id:Number(id)})),paging:{total:2}}};
  return {status:200,data:{result:{sync_product:{id:Number(id),name:'Piece '+id},sync_variants:[{id:Number(id)+1,variant_id:5,
    product:{name:garments[id],product_id:71},name:'M',retail_price:'20.00',files:prints[id]??[],availability_status:'active'}]}}};
};
const {clothingTypeOf}=require('../dist/utils/catalog');
const db=new PrismaClient();
const app=express();app.use(express.json());
app.use('/api/admin',require('../dist/routes/admin.routes').default);
for(const [at,file] of [['/cart/items','cartItem'],['/cart','cart'],['/products','product'],['/checkout','checkout']])
  app.use(at,require(`../dist/routes/${file}.routes`).default);

test('names the clothing type from the garment',()=>{
  for(const [name,type] of [['Bella + Canvas 3001 Unisex Staple T-Shirt','tee'],['Unisex Crew Neck T-Shirt','tee'],
    ['Unisex Crew Neck Sweatshirt','sweatshirt'],['Unisex Premium Quarter Zip Sweatshirt','sweatshirt'],
    ['Comfort Colors 1467Y Youth Garment-Dyed Lightweight Hooded Sweatshirt','hoodie'],['Unisex Joggers','sweatpants'],
    ['Unisex Pique Polo Shirt','polo'],['Unisex Lightweight Zip Up Windbreaker','jacket'],['Classic Dad Hat','hat'],
    ['White Glossy Mug','other']]) assert.equal(clothingTypeOf(name),type,name);
});

test('products',async t=>{
  const server=app.listen(0);
  t.after(async()=>{server.close();await db.$disconnect()});
  const user=(name,isAdmin)=>db.user.create({data:{email:`${name}${base}@example.com`,name,passwordHash:'x',isAdmin}});
  const [boss,shopper]=[await user('boss',true),await user('shopper',false)];
  const call=async(method,url,{as,body,...headers}={})=>{
    const r=await fetch(`http://127.0.0.1:${server.address().port}${url}`,{method,body:body&&JSON.stringify(body),
      headers:{'content-type':'application/json',...(as?{authorization:'Bearer '+jwt.sign({userId:as.id},'test-only-secret')}:{}),...headers}});
    const text=await r.text();let data;try{data=JSON.parse(text)}catch{}
    return {code:r.status,data};
  };
  const {syncPrintfulProducts}=require('../dist/services/printful.services');
  await syncPrintfulProducts();
  const [pants,hoodie]=await Promise.all([PANTS,HOODIE].map(printfulId=>
    db.product.findUnique({where:{printfulId},include:{variants:true}})));
  const edit=(id,body,as=boss)=>call('PATCH','/api/admin/products/'+id,{as,body});
  const shown=async(query='')=>(await call('GET','/products?limit=100'+query)).data.data.map(p=>p.id);

  await t.test('only admins can list or change products',async()=>{
    assert.equal((await call('GET','/api/admin/products')).code,401);
    assert.equal((await call('GET','/api/admin/products',{as:shopper})).code,403);
    assert.equal((await edit(pants.id,{hidden:false},shopper)).code,403);
    assert.equal((await db.product.findUnique({where:{id:pants.id}})).hidden,true);
  });
  await t.test('a new import is typed and hidden from shoppers, but not from admins',async()=>{
    assert.deepEqual([pants.type,hoodie.type],['sweatpants','hoodie']);
    assert.ok(!(await shown()).includes(pants.id));
    assert.equal((await call('GET','/products/id/'+pants.id)).code,404);
    assert.equal((await call('GET','/products/slug/'+pants.slug)).code,404);
    assert.ok((await call('GET','/api/admin/products',{as:boss})).data.some(p=>p.id===pants.id&&p.hidden));
  });
  await t.test('refuses fields and values it does not know',async()=>{
    for(const body of [{},{name:'x'},{synced:false},{constructor:'x'},{type:'mug'},{collection:'nope'},{hidden:'no'},
      {description:null},{description:'x'.repeat(2001)},{hidden:false,collection:'nope'}])
      assert.equal((await edit(pants.id,body)).code,400,JSON.stringify(body));
    assert.equal((await edit(999999999,{hidden:false})).code,404);
    assert.equal((await edit('x',{hidden:false})).code,400);
    assert.equal((await db.product.findUnique({where:{id:pants.id}})).hidden,true);
  });
  await t.test('shoppers can filter what is visible',async()=>{
    assert.equal((await edit(pants.id,{hidden:false,collection:'root-access',description:'Heavy fleece.'})).code,200);
    await edit(hoodie.id,{hidden:false,collection:'originals'});
    const only=async query=>(await shown(query)).filter(id=>[pants.id,hoodie.id].includes(id));
    assert.deepEqual(await only('&type=sweatpants'),[pants.id]);
    assert.deepEqual(await only('&collection=originals'),[hoodie.id]);
    assert.deepEqual(await only('&collection=originals&type=sweatpants'),[]);
  });
  await t.test('importing again keeps the store fields',async()=>{
    await edit(hoodie.id,{type:'sweatshirt'});
    await syncPrintfulProducts();
    const [p,h]=await Promise.all([pants,hoodie].map(({id})=>db.product.findUnique({where:{id}})));
    assert.deepEqual([p.description,p.collection,p.hidden,h.type],['Heavy fleece.','root-access',false,'sweatshirt']);
  });
  await t.test('own prices are shown and charged, and survive an import',async()=>{
    const variant=hoodie.variants[0].id,put=(prices,as=boss,id=hoodie.id)=>call('PUT',`/api/admin/products/${id}/prices`,{as,body:{prices}});
    assert.equal((await put({[variant]:30},shopper)).code,403);
    for(const price of [0,-5,0.5,1001,'30',null]) assert.equal((await put({[variant]:price})).code,400,String(price));
    assert.equal((await put({})).code,400);
    assert.equal((await put({[variant]:30},boss,pants.id)).code,404,'a variant of another product');
    const saved=async()=>{const v=await db.variant.findUnique({where:{id:variant}});return [v.price,v.retailPrice]};
    assert.deepEqual(await saved(),[20,'20.00']);
    assert.equal((await put({[variant]:34.996})).code,200);
    assert.deepEqual(await saved(),[35,'35.00']);
    await syncPrintfulProducts();
    assert.deepEqual(await saved(),[35,'35.00']);
    assert.equal((await db.variant.findUnique({where:{id:pants.variants[0].id}})).price,20,'others still follow Printful');
    const cart=(await call('POST','/cart',{body:{}})).data;
    assert.equal((await call('POST','/cart/items',{'x-cart-token':cart.cartToken,
      body:{cartId:cart.id,productId:hoodie.id,variantId:variant,quantity:2}})).data.total,70);
  });
  await t.test('costs add the printed sides, and are unknown when Printful lists no price',async()=>{
    const costs=(id,as=boss)=>call('GET',`/api/admin/products/${id}/costs`,{as});
    assert.equal((await costs(hoodie.id,shopper)).code,403);
    assert.deepEqual((await costs(hoodie.id)).data,{[hoodie.variants[0].id]:18.2});
    assert.deepEqual((await costs(pants.id)).data,{[pants.variants[0].id]:null});
    assert.equal((await costs(999999999)).code,404);
  });
  await t.test('a product hidden after it was added cannot be bought',async()=>{
    const cart=(await call('POST','/cart',{body:{}})).data,token={'x-cart-token':cart.cartToken};
    const add=()=>call('POST','/cart/items',{...token,body:{cartId:cart.id,productId:pants.id,variantId:pants.variants[0].id,quantity:1}});
    assert.equal((await add()).code,200);
    await edit(pants.id,{hidden:true});
    assert.equal((await add()).code,400);
    const paid=await call('POST','/checkout/create-checkout-session',{...token,body:{cartId:cart.id,address:{name:'A',
      email:'a@example.com',line1:'1 St',line2:'',city:'Richmond',state:'VA',zip:'23220',country:'US'}}});
    assert.equal(paid.code,400);assert.match(paid.data.error,/items in your cart/);
  });
});
