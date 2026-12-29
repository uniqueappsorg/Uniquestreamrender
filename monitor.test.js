const test = require('node:test');
const assert = require('node:assert/strict');
const {usage}=require('./monitor');

test('voice accounting counts connections including muted listeners and splits UTC months',()=>{
  const start=Date.UTC(2026,11,1);
  assert.deepEqual(usage([
    {start_ms:start-5000,end_ms:start-1},
    {start_ms:start-1000,end_ms:start+500},
    {start_ms:start,end_ms:null},
    {start_ms:start+55000,end_ms:null}
  ],start+61000),{month:'2026-12',online:2,minutes:4});
});

test('signed LiveKit events survive replay, close out of order and reject invalid signatures',async t=>{
  const {AccessToken}=require('livekit-server-sdk');
  const {createHash}=require('crypto');
  const express=require('express');
  const db=new (require('better-sqlite3'))(':memory:');
  const app=express(), key='local', secret='local-test-only-'.repeat(4);
  const monitor=require('./monitor').mount({app,db,adminAuth:(_req,_res,next)=>next(),cleanup:{},
    url:'ws://127.0.0.1:1',key,secret});
  await monitor.init();
  const server=app.listen(0,'127.0.0.1');
  await require('events').once(server,'listening');
  t.after(()=>{server.close();db.close();});
  const now=Math.floor(Date.now()/1000);
  const send=async (event,valid=true)=>{
    const body=JSON.stringify({event,participant:{sid:'PA_local',joinedAt:now-120},createdAt:event==='participant_joined'?now-120:now});
    const token=new AccessToken(key,secret);
    token.sha256=createHash('sha256').update(body).digest('base64');
    const resp=await fetch('http://127.0.0.1:'+server.address().port+'/api/livekit/events',{
      method:'POST',body,headers:{'Content-Type':'application/webhook+json',Authorization:valid?await token.toJwt():'invalid'}
    });
    return resp.status;
  };
  assert.equal(await send('participant_joined',false),401);
  assert.equal(await send('participant_joined'),204);
  assert.equal(await send('participant_left'),204);
  assert.equal(await send('participant_joined'),204);
  const rows=db.prepare('SELECT * FROM voice_intervals').all();
  assert.equal(rows.length,1);
  assert.equal(rows[0].end_ms-rows[0].start_ms,120000);
});
