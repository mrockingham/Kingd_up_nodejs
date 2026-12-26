// The design studio's read-only Printful routes, with Printful replaced by a stand-in.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const axios=require('axios');
const express=require('express');
const jwt=require('jsonwebtoken');
const {PrismaClient}=require('@prisma/client');
Object.assign(process.env,{DATABASE_URL:'file:'+path.resolve(__dirname,'../prisma/test.db'),
  JWT_SECRET:'test-only-secret',PRINTFUL_API_KEY:'secret-printful-key',PRINTFUL_BASE_URL:'https://api.printful.com'});

const variant=(id,color,size,price)=>({id,color,size,price,color_code:color==='Black'?'#0b0b0b':'#ffffff',in_stock:size!=='S'});
const template=(id,extra={})=>({template_id:id,image_url:`https://files.cdn.printful.com/${id}.png`,background_url:null,
  background_color:'#0b0b0b',printfile_id:1,template_width:1000,template_height:1000,print_area_width:299,
  print_area_height:399,print_area_top:228,print_area_left:350,is_template_on_front:true,...extra});
const hoodie={
  '/products/146':{product:{title:'Hoodie',files:[{type:'default',additional_price:null},{type:'back',additional_price:'5.95'},
      {type:'front_dtf',additional_price:'5.95'},{type:'mockup',additional_price:null}]},
    variants:[variant(1,'Black','S','21.00'),variant(2,'Black','M','22.63'),variant(3,'White','M','22.63'),variant(9,'Neon','M','1.00')]},
  '/mockup-generator/printfiles/146':{available_placements:{front:'Front print',back:'Back print',label_outside:'Label'},
    printfiles:[{printfile_id:1,width:1800,height:2400,dpi:150},{printfile_id:2,width:1500,height:2000,dpi:150}],
    variant_printfiles:[{variant_id:1,placements:{front:2,back:1}},{variant_id:2,placements:{front:1,back:1,label_outside:7}},
      {variant_id:3,placements:{front:1,back:1}}]},
  '/mockup-generator/templates/146':{min_dpi:75,variant_mapping:[
      {variant_id:2,templates:[{placement:'front',template_id:10},{placement:'back',template_id:11},{placement:'label_outside',template_id:12}]},
      {variant_id:3,templates:[{placement:'front',template_id:13}]}],
    templates:[template(10),template(11),template(12),template(13,{background_color:0xffffff}),template(99)]},
};
let answers={},calls=[],techniques=[];
axios.defaults.adapter=async cfg=>{
  assert.equal(cfg.method,'get','the studio must never write to Printful');
  assert.equal(cfg.baseURL,'https://api.printful.com');
  calls.push(cfg.url);techniques.push(cfg.params?.technique);
  const answer=answers[cfg.url];
  if(!answer||typeof answer==='number') throw new axios.AxiosError('failed','ERR',cfg,{},answer&&{status:answer});
  return {status:200,data:{code:200,result:answer}};
};
const db=new PrismaClient();
const app=express();app.use('/api/admin',require('../dist/routes/admin.routes').default);

test('printful catalog',async t=>{
  const server=app.listen(0);
  const logged=[];
  t.mock.method(console,'error',(...args)=>logged.push(args));
  t.after(async()=>{server.close();await db.$disconnect()});
  const stamp=Date.now();
  const user=(name,isAdmin)=>db.user.create({data:{email:`${name}${stamp}@example.com`,name,passwordHash:'x',isAdmin}});
  const [boss,shopper]=[await user('boss',true),await user('shopper',false)];
  const call=async(url,who=boss)=>{
    const r=await fetch(`http://127.0.0.1:${server.address().port}/api/admin/printful${url}`,
      {headers:who?{authorization:'Bearer '+jwt.sign({userId:who.id},'test-only-secret')}:{}});
    const text=await r.text();
    assert.ok(!text.includes('secret-printful-key'));
    return {code:r.status,data:JSON.parse(text)};
  };
  const stores=[{id:5,name:'Kingdup',type:'native',secret:'x'}];
  const scopes=(...names)=>({scopes:names.map(scope=>({scope,display_name:scope}))});

  await t.test('only admins get in, and nobody else reaches Printful',async()=>{
    for(const url of ['/status','/garments/hoodie']){
      assert.equal((await call(url,null)).code,401);
      assert.equal((await call(url,shopper)).code,403);
    }
    assert.deepEqual(calls,[]);
  });
  await t.test('reports the store type and what the key may do',async()=>{
    answers={'/stores':stores,'/oauth/scopes':scopes('orders','sync_products')};
    assert.deepEqual((await call('/status')).data,{configured:true,keyAccepted:true,
      stores:[{id:5,name:'Kingdup',type:'native'}],canWriteProducts:true});
    answers['/oauth/scopes']=scopes('sync_products/read');
    assert.equal((await call('/status')).data.canWriteProducts,false);
  });
  await t.test('says unknown instead of guessing',async()=>{
    answers={'/stores':403,'/oauth/scopes':scopes('sync_products')};
    assert.deepEqual((await call('/status')).data,{configured:true,keyAccepted:true,stores:null,canWriteProducts:true});
    answers={'/stores':401,'/oauth/scopes':401};
    assert.deepEqual((await call('/status')).data,{configured:true,keyAccepted:false,stores:null,canWriteProducts:null});
    answers={};
    assert.deepEqual((await call('/status')).data,{configured:true,keyAccepted:null,stores:null,canWriteProducts:null});
  });
  await t.test('a failed garment is reported without the key, and tried again next time',async()=>{
    answers={...hoodie,'/mockup-generator/templates/146':429};
    assert.equal((await call('/garments/hoodie')).code,502);
    assert.match(logged.flat().join(' '),/templates\/146 429/);
    assert.ok(!require('node:util').inspect(logged,{depth:9}).includes('secret-printful-key'));
  });
  await t.test('combines the three Printful answers into one garment, once',async()=>{
    answers=hoodie;calls=[];
    const [{code,data}]=await Promise.all([call('/garments/hoodie'),call('/garments/hoodie')]);
    assert.equal(code,200);assert.equal(calls.length,3,'the second request shares the first answer');
    assert.deepEqual(data.placements,[
      {id:'front',title:'Front print',additionalPrice:0,printFile:{width:1800,height:2400,dpi:150},variesBySize:true},
      {id:'back',title:'Back print',additionalPrice:5.95,printFile:{width:1800,height:2400,dpi:150},variesBySize:false}]);
    assert.deepEqual(data.colors.map(c=>[c.name,c.code,c.sizes.length,c.templates]),
      [['Black','#0b0b0b',2,{front:10,back:11}],['White','#ffffff',1,{front:13}]]);
    assert.deepEqual(data.colors[0].sizes[0],{size:'S',variantId:1,price:21,inStock:false,
      printFiles:{front:{width:1500,height:2000,dpi:150}}});
    assert.equal('printFiles' in data.colors[0].sizes[1],false,'the size shown needs no exception');
    assert.deepEqual(Object.keys(data.templates),['10','11','13']);
    assert.equal(data.templates[13].backgroundColor,'#ffffff');
    assert.deepEqual(data.templates[10].printArea,{x:350,y:228,width:299,height:399});
  });
  await t.test('asks Printful for the right blank',async()=>{
    answers={};
    for(const [key,id] of [['heavy-sweatpants',1398],['heavy-hoodie',1420],['zip-hoodie',692],['crewneck',145]]){
      calls=[];assert.equal((await call('/garments/'+key)).code,502);
      assert.deepEqual(calls.map(url=>url.split('/').pop()),Array(3).fill(String(id)));
    }
  });
  await t.test('loads an all-over garment by its own print method, with its thread colors',async()=>{
    const pieces={front:1,sleeve_left:2,details:3,label_inside:4};
    answers={
      '/products/659':{product:{title:'Button Shirt',files:Object.keys(pieces).map(type=>({type,additional_price:null})),
        options:[{id:'stitch_color',values:{white:'White',black:'Black'}},{id:'notes',values:null}]},variants:[variant(1,'White','M','31.16')]},
      '/mockup-generator/printfiles/659':{available_placements:{front:'Front print',details:'Details'},
        printfiles:[1,2,3,4].map(id=>({printfile_id:id,width:4500,height:5100,dpi:150})),variant_printfiles:[{variant_id:1,placements:pieces}]},
      '/mockup-generator/templates/659':{min_dpi:75,variant_mapping:[{variant_id:1,templates:[{placement:'front',template_id:10}]}],templates:[template(10)]},
    };
    techniques=[];
    const {code,data}=await call('/garments/button-shirt');
    assert.equal(code,200);assert.deepEqual(techniques.filter(Boolean),['CUT-SEW','CUT-SEW']);
    assert.deepEqual(data.placements.map(p=>[p.id,p.additionalPrice]),[['front',0],['sleeve_left',0],['details',0]]);
    assert.deepEqual(data.stitchColors,[{id:'white',name:'White'},{id:'black',name:'Black'}]);
  });
  await t.test('loads the polo with its film placements, and fails when it knows none of them',async()=>{
    const film={chest_left_dtf:1,back_dtf:2,back_large_dtf:2,label_inside_dtf:1};
    const polo=placements=>({
      '/products/810':{product:{title:'Polo',files:[{type:'embroidery_chest_left',additional_price:'2.95'},
        {type:'chest_left_dtf',additional_price:'0.99'},{type:'back_dtf',additional_price:'5.95'}]},variants:[variant(1,'Black','M','18.31')]},
      '/mockup-generator/printfiles/810':{available_placements:{chest_left_dtf:'Left chest',back_dtf:'Back print'},
        printfiles:[1,2].map(id=>({printfile_id:id,width:1200,height:1200,dpi:300})),variant_printfiles:[{variant_id:1,placements}]},
      '/mockup-generator/templates/810':{min_dpi:150,variant_mapping:[{variant_id:1,templates:[{placement:'chest_left_dtf',template_id:10}]}],templates:[template(10)]},
    });
    answers=polo({something_new:1});assert.equal((await call('/garments/polo')).code,502);
    answers=polo(film);techniques=[];
    const {code,data}=await call('/garments/polo');
    assert.equal(code,200);assert.deepEqual(techniques.filter(Boolean),['DTFILM','DTFILM']);
    assert.deepEqual(data.placements.map(p=>[p.id,p.title,p.additionalPrice]),[['chest_left_dtf','Left chest',0.99],['back_dtf','Back print',5.95]]);
    assert.deepEqual(data.colors[0].templates,{chest_left_dtf:10});assert.deepEqual(data.threadColors,[]);
  });
  await t.test('loads the embroidered polo with its threads',async()=>{
    const spots={embroidery_chest_left:1,embroidery_sleeve_left_top:1};
    answers={
      '/products/810':{product:{title:'Polo',files:[{type:'embroidery_chest_left',additional_price:'2.95'},{type:'chest_left_dtf',additional_price:'0.99'}],
        options:[{id:'notes',values:null},{id:'thread_colors_chest_left',values:{'#FFFFFF':'1801 White','#3399FF':'1695 Aqua/Teal'}}]},
        variants:[variant(1,'Black','M','18.31')]},
      '/mockup-generator/printfiles/810':{available_placements:{embroidery_chest_left:'Left chest'},
        printfiles:[{printfile_id:1,width:1200,height:1200,dpi:300}],variant_printfiles:[{variant_id:1,placements:spots}]},
      '/mockup-generator/templates/810':{min_dpi:300,variant_mapping:[{variant_id:1,templates:[{placement:'embroidery_chest_left',template_id:10}]}],templates:[template(10)]},
    };
    techniques=[];
    const {code,data}=await call('/garments/embroidered-polo');
    assert.equal(code,200);assert.deepEqual(techniques.filter(Boolean),['EMBROIDERY','EMBROIDERY']);
    assert.deepEqual(data.placements.map(p=>[p.id,p.additionalPrice]),[['embroidery_chest_left',2.95],['embroidery_sleeve_left_top',null]]);
    assert.deepEqual(data.threadColors,[{code:'#FFFFFF',name:'White'},{code:'#3399FF',name:'Aqua/Teal'}]);
  });
  await t.test('only offers the listed garments',async()=>{
    for(const key of ['mug','71','constructor']) assert.equal((await call('/garments/'+key)).code,404);
  });
  await t.test('says so when Printful is not set up',async()=>{
    process.env.PRINTFUL_API_KEY='';calls=[];
    assert.equal((await call('/status')).data.configured,false);
    assert.equal((await call('/garments/tee')).code,503);
    assert.deepEqual(calls,[]);
  });
});
