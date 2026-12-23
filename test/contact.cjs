// The contact form with Resend stubbed.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const axios=require('axios');
for(const name of ['RESEND_API_KEY','EMAIL_FROM','EMAIL_REPLY_TO']) delete process.env[name];
let mails=[],fail=false;
axios.defaults.adapter=async cfg=>{
  assert.equal(cfg.url,'https://api.resend.com/emails');
  if(fail) throw new axios.AxiosError('x','x',cfg,null,{status:500});
  mails.push(JSON.parse(cfg.data));return {status:200,data:{}};
};
const {handleContactForm}=require('../dist/controllers/contact.controller');
const form={name:'Buyer',email:'buyer@example.com',orderNumber:'KDFU-5',message:'Hi\n<b>there</b>'};
async function send(body){
  const res={code:200,status(n){this.code=n;return this},json(d){this.data=d}};
  await handleContactForm({body},res);return res;
}
test('contact form',async t=>{
  await t.test('says so when email is not set up',async()=>{
    assert.equal((await send(form)).code,503);assert.equal(mails.length,0);
  });
  process.env.RESEND_API_KEY='re_fake';process.env.EMAIL_FROM='orders@kingdup.com';process.env.EMAIL_REPLY_TO='shop@example.com';
  await t.test('sends plain text that replies to the customer',async()=>{
    assert.equal((await send({...form,name:'Buyer\r\nBcc: x'})).code,200);
    const [mail]=mails;
    assert.equal(mail.reply_to,'buyer@example.com');assert.equal(mail.from,'orders@kingdup.com');
    assert.equal(mail.subject,'Contact form: Buyer Bcc: x, order KDFU-5');
    assert.equal(mail.html,undefined);assert.ok(mail.text.endsWith('Hi\n<b>there</b>'));
  });
  await t.test('refuses incomplete or invalid forms',async()=>{
    mails=[];
    for(const bad of [undefined,{},{...form,message:' '},{...form,name:{}},{...form,email:'x'},{...form,email:'a@b.co, c@d.co'}])
      assert.equal((await send(bad)).code,400);
    assert.equal(mails.length,0);
  });
  await t.test('reports a failure, and stops at the daily limit',async()=>{
    fail=true;assert.equal((await send(form)).code,502);fail=false;
    let codes=[];for(let i=0;i<45;i++) codes.push((await send(form)).code);
    assert.equal(codes.filter(c=>c===200).length,38);assert.equal(codes.at(-1),429);
  });
});
