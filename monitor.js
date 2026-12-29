'use strict';
const express = require('express');
const {RoomServiceClient,WebhookReceiver} = require('livekit-server-sdk');
const minute = 60000, day = 1440*minute;

function usage(rows, now) {
  const d = new Date(now);
  const start = Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1);
  let minutes=0, online=0;
  for (const row of rows) {
    const since = Math.max(start,Number(row.start_ms));
    const until = Math.min(now,Number(row.end_ms ?? now));
    if (until>since) minutes += Math.ceil((until-since)/minute);
    if (row.end_ms==null) online++;
  }
  return {minutes,online,month:d.toISOString().slice(0,7)};
}

function mount({app,adminAuth,db,pg,cleanup,url,key,secret}) {
  const configured = Boolean(url && key && secret);
  const lk = configured && new RoomServiceClient(url.replace(/^ws/,'http'),key,secret);
  const receiver = configured && new WebhookReceiver(key,secret);
  const limit = Number(process.env.LIVEKIT_MONTHLY_MINUTES) || 5000;
  const capacity = Number(process.env.NEON_STORAGE_BYTES) || 1000000000;
  const run = async (sql,args=[]) => pg ? pg.query(sql,args) :
    db.prepare(sql.replace(/\$\d+/g,'?')).run(...args);
  const query = async (sql,args=[]) => pg ? pg.query(sql,args) :
    db.prepare(sql.replace(/\$\d+/g,'?')).all(...args);
  let lastCheck=0, lastHook=0, error=false, pending, timer, cache, nextMetrics=0;
  // Only opaque LiveKit SIDs and times are persisted. A late join must never reopen a finished SID.
  async function save(sid,start,end) {
    if (!sid || !start || start>Date.now()+minute) return;
    await run(`INSERT INTO voice_intervals(sid,start_ms,end_ms) VALUES ($1,$2,$3)
      ON CONFLICT(sid) DO UPDATE SET end_ms=excluded.end_ms WHERE excluded.end_ms IS NOT NULL`,[sid,start,end]);
  }
  async function poll() {
    const time=Date.now();
    const rooms=await lk.listRooms();
    const seen=new Set();
    const active=await query('SELECT sid FROM voice_intervals WHERE end_ms IS NULL');
    const known=new Set(active.map(r=>r.sid));
    for (const room of rooms) {
      for (const p of await lk.listParticipants(room.name)) {
        if (!p.sid || !p.joinedAt) continue;
        seen.add(p.sid);
        if (!known.has(p.sid)) await save(p.sid,Number(p.joinedAt)*1000,null);
      }
    }
    for (const {sid} of active) if (!seen.has(sid))
      await run('UPDATE voice_intervals SET end_ms=$1 WHERE sid=$2 AND end_ms IS NULL',[time,sid]);
    lastCheck=time;
    error=false;
    return seen.size;
  }
  function refresh() {
    if (!pending) pending=poll().catch(()=>{error=true;return -1;}).finally(()=>{pending=null;});
    return pending;
  }
  function watch(attempts=3) {
    if (!configured || timer) return;
    timer=setTimeout(async()=>{
      const active=await refresh();
      timer=null;
      if (active>0 || attempts>1) watch(active>0?3:attempts-1);
    },15000);
    timer.unref();
  }
  app.post('/api/livekit/events',express.raw({type:'application/webhook+json',limit:'128kb'}),async(req,res)=>{
    if (!configured) return res.sendStatus(503);
    let event;
    try { event=await receiver.receive(req.body.toString('utf8'),req.get('Authorization')); }
    catch {return res.sendStatus(401);}
    try {
      const p=event.participant;
      const at=Number(event.createdAt)*1000;
      if (p && ['participant_joined','participant_left'].includes(event.event)) {
        const left = event.event==='participant_left';
        await save(p.sid,Number(p.joinedAt)*1000 || at,left?at:null);
        watch();
      }
      lastHook=Date.now();
      res.sendStatus(204);
    } catch {res.sendStatus(503);}
  });

  async function storage() {
    if (cache && nextMetrics>Date.now()) return cache;
    const prefix=pg?'talk_':'';
    const tables=['users','sessions','rooms','messages'].map(t=>prefix+t);
    const counts=await query(tables.map(name=>`SELECT '${name}' AS name, count(*) AS n FROM ${name}`).join(' UNION ALL '));
    const bytes = pg ? Number((await query('SELECT pg_database_size(current_database()) AS n'))[0].n)
      : db.pragma('page_count',{simple:true}) * db.pragma('page_size',{simple:true});
    const sizes=pg?await query("SELECT relname AS name,pg_total_relation_size(relid) AS bytes FROM pg_stat_user_tables WHERE schemaname='public' ORDER BY bytes DESC"):[];
    cache={mode:pg?'Neon':'SQLite',bytes,capacity:pg?capacity:null,counts,sizes,at:Date.now()};
    nextMetrics=Date.now()+60000;
    return cache;
  }
  app.get('/api/admin/resources',adminAuth,async(_req,res)=>{
    try {
      if (configured && Date.now()-lastCheck>15000) await refresh();
      const rows=await query('SELECT start_ms,end_ms FROM voice_intervals WHERE end_ms IS NULL OR end_ms >= $1',[Date.now()-32*day]);
      res.set('Cache-Control','no-store').json({storage:await storage(),cleanup,
        voice:{...usage(rows,Date.now()),configured,limit,lastCheck,lastHook,error}});
    } catch {res.status(503).json({error:'Metrics unavailable'});}
  });
  return {watch,async init(){
    await run('CREATE TABLE IF NOT EXISTS voice_intervals(sid TEXT PRIMARY KEY,start_ms BIGINT NOT NULL,end_ms BIGINT)');
    const prune=()=>run('DELETE FROM voice_intervals WHERE end_ms < $1',[Date.now()-62*day]);
    await prune();
    setInterval(()=>prune().catch(()=>console.error('Voice interval cleanup failed')),day).unref();
    if (configured) refresh().then(n=>{if(n!==0) watch();});
  }};
}
module.exports={mount,usage};
