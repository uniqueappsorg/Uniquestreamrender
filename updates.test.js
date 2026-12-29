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
async function setup(t,request,token='test',now=Date.now) {
  const app=express();
  const gate=(req,res,next)=>req.get('Authorization')==='Bearer local'?next():res.sendStatus(401);
  mount({app,auth:gate,adminAuth:gate,rateLimit:()=>((_q,_s,n)=>n()),token,request,now});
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
test('trim copied Render credentials without exposing them and recover after a failed refresh', async t=>{
  let status = 200;
  const get=await setup(t,async(_,opt)=>{
    assert.equal(opt.headers.Authorization,'Bearer private-test');
    return status===200 ? Response.json(row) : new Response('sensitive upstream error',{status});
  },' UPDATE_GITHUB_TOKEN="Bearer private-test"  ');
  assert.equal((await get('updates')).status,200);
  for(const n of [401,403,404,429,502]){
    status=n;
    const admin=await (await get('admin/updates/sync',{...auth,method:'POST'})).json();
    assert.match(admin.error,new RegExp(String(n)));
    assert.equal(admin.release,null);
    const publicResult=await get('updates');
    assert.equal(publicResult.status,503);
    assert.doesNotMatch(JSON.stringify(admin)+await publicResult.text(),/private-test|sensitive upstream/);
  }
  status=200;
  assert.equal((await (await get('admin/updates/sync',{...auth,method:'POST'})).json()).release.code,16);
});
test('stable rebuilds keep their display version and require matching APK code',()=>{
  assert.equal(parseRelease({...row,tag_name:'v1.1.0-build.16'}).release.version,'1.1.0');
  for (const tag_name of ['v1.1.0-build.17','v1.1.0-beta.16'])
    assert.throws(()=>parseRelease({...row,tag_name}));
});

test('resume supports validated suffix, rejects invalid offsets',async t=>{
  const get = await setup(t,async (url,opt)=>{
    if (url.endsWith('/latest')) return Response.json(row);
    assert.equal(opt.headers.Range,'bytes=1-');
    return new Response('pk',{status:206,headers:{'Content-Range':'bytes 1-2/3'}});
  });
  const download = range=>get('updates/16/apk',{headers:{...auth.headers,Range:range}});
  const response=await download('bytes=1-');
  assert.equal(response.status,206);
  assert.equal(await response.text(),'pk');
  assert.equal((await download('bytes=3-')).status,416);
  assert.equal((await download('bytes=0-2,3-')).status,416);
});

test('auto-sync warms cache, refreshes without a dashboard and recovers after failure', async () => {
  const tasks = new Set();
  const timers = {
    setTimeout(run,delay) {
      assert.equal(delay,300000);
      const task = {run,unref() {}};
      tasks.add(task);
      return task;
    },
    clearTimeout(task) { tasks.delete(task); }
  };
  const routes = {};
  const app = {get(path,...handlers){routes[path]=handlers.at(-1);},post(){}};
  let calls=0, resolveNext;
  const request = () => {
    calls++;
    return new Promise(resolve=>{resolveNext=resolve;});
  };
  mount({app,timers,request,token:'test',rateLimit:()=>()=>{}});
  const read = () => new Promise(resolve=>routes['/api/admin/updates']({}, {json:resolve}));
  assert.equal(calls,1);
  const first=read();
  resolveNext(Response.json(row));
  assert.equal((await first).release.code,16);
  assert.equal(calls,1);
  assert.equal(tasks.size,1);
  const refresh=[...tasks][0].run();
  assert.equal(calls,2);
  const during=read();
  resolveNext(new Response(null,{status:502}));
  await refresh;
  assert.match((await during).error,/502/);
  assert.equal(tasks.size,1);
  const retry=[...tasks][0].run();
  assert.equal(calls,3);
  resolveNext(Response.json({...row,assets:[{...asset,name:'UniqueStream-direct-17.apk'}]}));
  await retry;
  const next=await read();
  assert.equal(next.release.code,17);
  assert.equal(next.error,'');
  assert.ok(next.nextSync>Date.now());
  assert.equal(calls,3);
  assert.equal(tasks.size,1);
});

test('temporary failure retains bounded metadata only, retries, and rejects withdrawals', async t=>{
  let time=1000, status=200;
  const get=await setup(t,async()=>status===200 ? Response.json(row) : new Response(null,{status}),'test',()=>time);
  const force=()=>get('admin/updates/sync',{...auth,method:'POST'});
  assert.equal((await get('updates')).status,200);
  status=502;
  const stale=await (await force()).json();
  assert.match(stale.error,/502/);
  assert.equal(stale.release.code,16);
  assert.equal((await get('updates/16/apk',auth)).status,503);
  status=200;
  time+=31000;
  assert.equal((await (await get('admin/updates',auth)).json()).error,'');
  status=503;
  time+=899999;
  assert.equal((await get('updates')).status,200);
  time++;
  assert.equal((await get('updates')).status,503);
  status=200;
  await force();
  status=404;
  await force();
  assert.equal((await get('updates')).status,503);
});
