// Creating products from the design studio, with Printful replaced by a stand-in.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const axios=require('axios');
const express=require('express');
const jwt=require('jsonwebtoken');
const {PrismaClient}=require('@prisma/client');
Object.assign(process.env,{DATABASE_URL:'file:'+path.resolve(__dirname,'../prisma/test.db'),
  JWT_SECRET:'test-only-secret',PRINTFUL_API_KEY:'secret-printful-key',PRINTFUL_BASE_URL:'https://api.printful.com',
  RENDER_EXTERNAL_URL:'https://backend.example.com/'});
BigInt.prototype.toJSON=function(){return this.toString()};

const variant=(id,size)=>({id,color:'Black',size,price:'12.25',color_code:'#0b0b0b',in_stock:true});
const blank=(id,files,placementsOf,options=[])=>({
  [`/products/${id}`]:{product:{title:'Blank',files,options},variants:[variant(1,'S'),variant(2,'M'),variant(3,'3XL')]},
  [`/mockup-generator/printfiles/${id}`]:{available_placements:{front:'Front print',back:'Back print',embroidery_chest_left:'Left chest'},
    printfiles:[{printfile_id:1,width:18,height:24,dpi:150},{printfile_id:2,width:15,height:20,dpi:150}],
    variant_printfiles:[1,2,3].map(v=>({variant_id:v,placements:placementsOf(v)}))},
  [`/mockup-generator/templates/${id}`]:{min_dpi:75,variant_mapping:[],templates:[]},
});
const catalog={
  ...blank(71,[],v=>v===3?{front:1}:{front:v===1?2:1,back:1}),
  ...blank(810,[],()=>({embroidery_chest_left:1}),[{id:'thread_colors_chest_left',values:{'#FFFFFF':'1801 White','#000000':'1800 Black'}}]),
};
// Printful's store: products by external id.
let store={},posts=[],fail=null,nextId=Date.now()*10;
axios.defaults.adapter=async cfg=>{
  assert.equal(cfg.baseURL,'https://api.printful.com');
  const no=(status,data)=>{throw new axios.AxiosError('failed','ERR',cfg,{},{status,data})};
  const ok=result=>({status:200,data:{code:200,result}});
  if(cfg.method==='get'){
    if(catalog[cfg.url]) return ok(catalog[cfg.url]);
    const found=store[cfg.url.split('/store/products/@')[1]];
    return found?ok(found):no(404);
  }
  assert.deepEqual([cfg.method,cfg.url],['post','/store/products'],'the only write there is');
  if(fail==='refused') no(400,{error:{message:'Bad thread'}});
  const body=JSON.parse(cfg.data);posts.push(body);const id=nextId+=100;
  store[body.sync_product.external_id]={sync_product:{id,external_id:body.sync_product.external_id,name:body.sync_product.name,thumbnail_url:body.sync_product.thumbnail},
    sync_variants:body.sync_variants.map((v,i)=>({...v,id:id+i+1,name:'v',size:'x',color:'Black',availability_status:'active',
      product:{name:'Bella + Canvas 3001 Unisex Staple T-Shirt',product_id:71},files:v.files.map(f=>({...f,status:'waiting',preview_url:null}))}))};
  if(fail==='lost answer'){fail=null;no(504)}
  return ok({id});
};
const png=(width,height,seed=0)=>{const b=Buffer.alloc(40,seed);Buffer.from('89504e470d0a1a0a0000000d49484452','hex').copy(b);
  b.writeUInt32BE(width,16);b.writeUInt32BE(height,20);return b};
const db=new PrismaClient();
const app=express();app.use(express.json());
app.use('/api/admin',require('../dist/routes/admin.routes').default);
app.get('/studio-files/:name',require('../dist/controllers/studio.controller').serveStudioFile);
app.use('/products',require('../dist/routes/product.routes').default);

test('publishing from the studio',async t=>{
  const server=app.listen(0);const logged=[];
  t.mock.method(console,'error',(...args)=>logged.push(args));
  t.after(async()=>{server.close();await db.$disconnect()});
  const stamp=Date.now();
  const user=(name,isAdmin)=>db.user.create({data:{email:`${name}${stamp}p@example.com`,name,passwordHash:'x',isAdmin}});
  const [boss,shopper]=[await user('boss',true),await user('shopper',false)];
  const root=`http://127.0.0.1:${server.address().port}`;
  const call=async(method,url,body,who=boss)=>{
    const r=await fetch(root+'/api/admin/studio'+url,{method,body:Buffer.isBuffer(body)?body:body&&JSON.stringify(body),
      headers:{'content-type':Buffer.isBuffer(body)?'image/png':'application/json',...(who?{authorization:'Bearer '+jwt.sign({userId:who.id},'test-only-secret')}:{})}});
    const text=await r.text();assert.ok(!text.includes('secret-printful-key'));
    let data;try{data=JSON.parse(text)}catch{} return {code:r.status,data};
  };
  const upload=async(...size)=>(await call('POST','/files',png(...size))).data.id;
  const hex=n=>(stamp.toString(16).padStart(16,'0')+String(n).padStart(16,'0'));
  const [small,big,thumb]=[await upload(15,20),await upload(18,24),await upload(9,9)];
  const tee=(n,extra={})=>({externalId:hex(n),name:' Lion Tee ',garment:'tee',color:'Black',thumbnail:thumb,
    sizes:[{size:'S',price:30,files:{front:small,back:big}},{size:'M',price:30.004,files:{front:big,back:big}},{size:'3XL',price:34,files:{front:big}}],...extra});

  await t.test('only admins get in, and nothing reaches Printful',async()=>{
    for(const [method,url,body] of [['POST','/files',png(1,1)],['POST','/products',tee(1)],['GET','/products/'+hex(1)],['GET','/products?design='+hex(1).slice(0,16)]]){
      assert.equal((await call(method,url,body,null)).code,401);assert.equal((await call(method,url,body,shopper)).code,403);
    }
    assert.deepEqual(posts,[]);
  });
  await t.test('keeps only PNGs, and serves them by their hash',async()=>{
    assert.equal((await call('POST','/files',Buffer.from('nope'))).code,400);
    assert.equal((await call('POST','/files',{a:1})).code,400);
    assert.equal(await upload(15,20),small,'the same file is kept once');
    const r=await fetch(`${root}/studio-files/${small}.png`);
    assert.equal(r.headers.get('content-type'),'image/png');assert.ok(Buffer.from(await r.arrayBuffer()).equals(png(15,20)));
    for(const name of ['x.png',small,'0'.repeat(64)+'.png']) assert.equal((await fetch(`${root}/studio-files/${name}`)).status,404);
  });
  await t.test('refuses anything that does not match the catalog',async()=>{
    const size=(over)=>({sizes:[{size:'M',price:30,files:{front:big},...over}]});
    for(const bad of [{externalId:'x'},{name:'  '},{name:'x'.repeat(121)},{garment:'mug'},{color:'Neon'},{sizes:[]},{sizes:[null]},{thumbnail:'0'.repeat(64)},
      size({size:'XS'}),size({price:0}),size({price:'30'}),size({price:1001}),size({files:{}}),size({files:{front:small}}),size({files:{front:'0'.repeat(64)}}),
      size({files:{sleeve_left:big}}),size({size:'3XL',files:{back:big}}),{sizes:[tee(1).sizes[1],tee(1).sizes[1]]}])
      assert.equal((await call('POST','/products',tee(1,bad))).code,400,JSON.stringify(bad));
    assert.deepEqual(posts,[]);
  });
  let id;
  await t.test('creates the product once, hidden in the shop, at the chosen prices',async()=>{
    const [first,second]=await Promise.all([call('POST','/products',tee(1)),call('POST','/products',tee(1))]);
    assert.equal(first.code,200);assert.deepEqual(first.data,second.data);assert.equal(posts.length,1);
    const url=f=>`https://backend.example.com/studio-files/${f}.png`;
    assert.deepEqual(posts[0],{sync_product:{external_id:hex(1),name:'Lion Tee',thumbnail:url(thumb)},sync_variants:[
      {variant_id:1,retail_price:'30.00',files:[{type:'default',url:url(small)},{type:'back',url:url(big)}],options:[]},
      {variant_id:2,retail_price:'30.00',files:[{type:'default',url:url(big)},{type:'back',url:url(big)}],options:[]},
      {variant_id:3,retail_price:'34.00',files:[{type:'default',url:url(big)}],options:[]}]});
    assert.deepEqual({...first.data,id:0},{id:0,name:'Lion Tee',hidden:true,files:'waiting',hasPictures:false});
    id=first.data.id;
    const saved=await db.product.findUnique({where:{id},include:{variants:true}});
    assert.deepEqual([saved.type,saved.hidden,saved.externalId],['tee',true,hex(1)]);
    assert.deepEqual(saved.variants.map(v=>[v.price,v.retailPrice]).sort(),[[30,'30.00'],[30,'30.00'],[34,'34.00']]);
    assert.equal((await fetch(`${root}/products/id/${id}`)).status,404,'shoppers cannot see it');
    assert.deepEqual((await call('GET','/products?design='+hex(1).slice(0,16))).data,[{id,name:'Lion Tee',externalId:hex(1),hidden:true}]);
  });
  await t.test('follows Printful until the files and pictures are ready, then drops the print files',async()=>{
    const {sync_variants:made}=store[hex(1)];
    made[0].files[0].status='failed';assert.equal((await call('GET','/products/'+hex(1))).data.files,'failed');
    assert.ok(await db.studioFile.findUnique({where:{id:small}}));
    for(const v of made){v.files.forEach(f=>{f.status='ok'});v.files.push({type:'preview',status:'waiting',preview_url:null})}
    assert.deepEqual((({files,hasPictures})=>[files,hasPictures])((await call('GET','/products/'+hex(1))).data),['ok',false]);
    for(const v of made) v.files.at(-1).preview_url='https://files.cdn.printful.com/p.png';
    await db.product.update({where:{id},data:{hidden:false}});
    const {data}=await call('GET','/products/'+hex(1));
    assert.deepEqual([data.files,data.hasPictures,data.hidden],['ok',true,false],'a check never hides it again');
    assert.equal((await db.variant.findFirst({where:{productId:id}})).thumbnailUrl,'https://files.cdn.printful.com/p.png');
    assert.equal(await db.studioFile.count({where:{id:{in:[small,big]}}}),0);
    assert.ok(await db.studioFile.findUnique({where:{id:thumb}}),'the product picture stays');
    assert.equal((await call('GET','/products/'+hex(9))).code,404);
    assert.equal((await call('GET','/products/nope')).code,404);
  });
  await t.test('a lost answer does not make a second product',async()=>{
    await upload(15,20);await upload(18,24);posts=[];fail='lost answer';
    const {code,data}=await call('POST','/products',tee(2));
    assert.equal(code,502);assert.match(data.error,/try again/);
    assert.equal((await call('POST','/products',tee(2))).code,200);assert.equal(posts.length,1);
  });
  await t.test('passes on why Printful refused, without the key',async()=>{
    fail='refused';const {code,data}=await call('POST','/products',tee(3));fail=null;
    assert.equal(code,502);assert.match(data.error,/Bad thread/);
    assert.ok(!require('node:util').inspect(logged,{depth:9}).includes('secret-printful-key'));
  });
  await t.test('sends the threads of each embroidered side',async()=>{
    const polo=(n,threads)=>({...tee(n),garment:'embroidered-polo',sizes:[{size:'M',price:40,files:{embroidery_chest_left:big}}],threads});
    for(const threads of [undefined,{},{embroidery_chest_left:[]},{embroidery_chest_left:['#123456']}])
      assert.equal((await call('POST','/products',polo(4,threads))).code,400);
    posts=[];assert.equal((await call('POST','/products',polo(4,{embroidery_chest_left:['#FFFFFF'],other:['x']}))).code,200);
    assert.deepEqual(posts[0].sync_variants[0].options,[{id:'thread_colors_chest_left',value:['#FFFFFF']}]);
    assert.equal(posts[0].sync_variants[0].files[0].type,'embroidery_chest_left');
  });
  await t.test('needs its own web address',async()=>{
    delete process.env.RENDER_EXTERNAL_URL;posts=[];
    assert.equal((await call('POST','/products',tee(5))).code,503);assert.deepEqual(posts,[]);
  });
});
