'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createReservations}=require('./fairQuota');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');

test('round robin, hard limit, refund, refill and essential reserve',async()=>{
  let n=0, t=1, writes=0;
  const reserve=createReservations(async(_,cost,cap)=>{
    writes++;
    if(n+cost>cap)return false;
    return n+=cost;
  },async()=>n,()=>t);
  const send=id=>reserve(id,'today',20,40);
  assert.deepEqual(await Promise.all([send('a'),send('a'),send('b')]),[40,false,40]);
  assert.equal(writes,1);
  assert.equal(await reserve('a','today',160,200),200);
  assert.equal(await reserve('a','today',1,500),false);
  assert.equal(await reserve('a','today',1,500,true),201);
  t+=10000;
  assert.equal(await reserve('a','today',20,500),221);
  assert.deepEqual(await Promise.all([reserve('b','today',40,240),reserve('c','today',19,240)]),[false,240]);
  assert.equal(n,240);
});

test('shared IP, SQLite and local HTTP, synthetic authenticated streamers',{timeout:30000},async t=>{
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'chat-load-'));
  const port=40000+Math.floor(Math.random()*8000);
  const child=spawn(process.execPath,[path.join(__dirname,'server.js')],{cwd,env:{
    YOUTUBE_CHAT_QUOTA_BUDGET:'10000',PORT:String(port),DB_PATH:'./test.db',ADMIN_PASSWORD:require('node:crypto').randomUUID()
  },stdio:['ignore','pipe','inherit']});
  t.after(()=>{child.kill();fs.rmSync(cwd,{force:true,recursive:true});});
  await once(child.stdout,'data');
  const db=require('better-sqlite3')(path.join(cwd,'test.db'));
  t.after(()=>db.close());
  const user=db.prepare('INSERT INTO users(id,name,created_at) VALUES(?,?,?)');
  const session=db.prepare('INSERT INTO sessions(token,user_id,created_at) VALUES(?,?,?)');
  db.transaction(()=>{
    for(let i=0;i<1000;i++){
      user.run('u'+i,'test',Date.now());
      session.run('test-'+i,'u'+i,Date.now());
    }
  })();
  async function poll(i){
    const res=await fetch('http://127.0.0.1:'+port+'/api/youtube/quota/reserve',{
      method:'POST',headers:{Authorization:'Bearer test-'+i,'Content-Type':'application/json'},
      body:JSON.stringify({kind:'chat_poll'})
    });
    const data=await res.json();
    assert.equal(data.allowed,true,JSON.stringify(data));
  }
  for(const size of [100,1000]){
    const start=Date.now();
    await Promise.all(Array.from({length:size},(_,i)=>poll(i)));
    t.diagnostic(size+' callers in '+(Date.now()-start)+'ms');
  }
  assert.equal(db.prepare('SELECT sum(units) n FROM youtube_quota_usage').get().n,5500);
});
