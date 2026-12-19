const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const {parseRelease,mount} = require('./updates');
const asset = {id:42,name:'UniqueStream-direct-16.apk',state:'uploaded',size:3,digest:'sha256:'+'a'.repeat(64)};
const row = {tag_name:'v1.1.0',published_at:'2026-12-19T00:00:00Z',body:'Notes',assets:[asset]};
test('only stable, unambiguous direct APK with a digest',()=>{
  assert.equal(parseRelease(row).release.code,16);
  for (const bad of [{prerelease:true},{draft:true},{tag_name:'main'},{assets:[asset,asset]},
    {assets:[{...asset,digest:null}]},{assets:[{...asset,name:'source.zip'}]}]) {
    assert.throws(()=>parseRelease({...row,...bad}));
  }
});
async function setup(t,request,token='test') {
  const app=express();
  const gate=(req,res,next)=>req.get('Authorization')==='Bearer local'?next():res.sendStatus(401);
  mount({app,auth:gate,adminAuth:gate,rateLimit:()=>((_q,_s,n)=>n()),token,request});
  const s=app.listen(0,'127.0.0.1');
  await require('node:events').once(s,'listening');
  t.after(()=>s.close());
  return (route,options)=>fetch('http://127.0.0.1:'+s.address().port+'/api/'+route,options);
}
const auth={headers:{Authorization:'Bearer local'}};
test('cache, admin refresh, authenticated stream and credential isolation',async t=>{
  let count=0;
  const get=await setup(t,async(url,opt)=>{
    if (url instanceof URL) {
      assert.equal(opt.headers,undefined);
      return new Response('apk');
    }
    assert.equal(opt.headers.Authorization,'Bearer test');
    if (url.endsWith('/latest')) { count++; return Response.json(row); }
    assert.ok(url.endsWith('/assets/42'));
    return Response.redirect('https://release-assets.githubusercontent.com/file',302);
  });
  assert.equal((await get('admin/updates')).status,401);
  assert.equal((await get('updates/16/apk')).status,401);
  assert.equal((await (await get('updates')).json()).notes,'Notes');
  await get('updates');
  assert.equal(count,1);
  assert.equal((await get('admin/updates/sync',{...auth,method:'POST'})).status,200);
  assert.equal(count,2);
  assert.equal((await get('updates/17/apk',auth)).status,404);
  assert.equal(await (await get('updates/16/apk',auth)).text(),'apk');
});
test('missing credentials fail closed',async t=>{
  const get=await setup(t,()=>assert.fail(),'');
  assert.equal((await get('updates')).status,503);
  assert.equal((await (await get('admin/updates',auth)).json()).configured,false);
});
test('reject external redirects',async t=>{
  const get=await setup(t,async url=>url.endsWith('/latest')?Response.json(row):Response.redirect('https://example.org/',302));
  assert.equal((await get('updates/16/apk',auth)).status,502);
});
