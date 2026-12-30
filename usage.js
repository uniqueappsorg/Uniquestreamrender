'use strict';
// The client reports counts only. Costs are assigned here, never accepted from clients.
const costs = {
  'channels.list':1, 'videos.list':1, 'videos.update':50, 'thumbnails.set':50,
  'liveBroadcasts.insert':1,'liveBroadcasts.list':1,'liveBroadcasts.bind':1,
  'liveBroadcasts.transition':1,'liveBroadcasts.update':1,'liveBroadcasts.delete':1,
  'liveStreams.list':1,'liveStreams.insert':1,'liveStreams.update':1,'liveStreams.delete':1,
  'liveChatMessages.list':5,'liveChatMessages.streamList':5,'liveChatMessages.insert':20
};
// Read-only pricing for historical reports and pending snapshots from pre-removal builds.
// This table cannot grant a quota reservation.
const reportCosts = {
  ...costs,
  // Subscriber names use the dedicated subscriber_names gate for reservations.
  'subscriptions.list':1,
  'liveChatMessages.delete':20,'liveChatBans.insert':200,'liveChatBans.delete':200,
  'liveChatModerators.list':50,'liveChatModerators.insert':200,'liveChatModerators.delete':200
};
const counters = new Set('chatMode subEligible subFetched subFull subOld subAdded subRepeat subDenied subOffline streamEnds streamWaitMs displayed uiSkipped priorityShown uiBatches peakMps last60 incoming history outgoing sendFailed sendTap duplicates echoes empty pages superChat membership delayMs delayed drawMs drawSamples reserveMs reserveSamples fallbackShort fallbackHttp fallbackNetwork reconnect limited quotaError networkError unreserved streamMs width height samples dropped kbpsSum fpsSum'.split(' '));
const limits = [50,100,250,500,1000,2000,5000,10000,30000,120000,Infinity];
const states = new Set(['setup','connecting','live','reconnecting','ended','failed']);
const integer = (n,max) => Number.isSafeInteger(n) && n>=0 && n<=max;
function valid(p, now) {
  if (!p || !/^[a-f0-9-]{36}$/.test(String(p.sid)) || typeof p.sid!=='string' ||
      !states.has(p.state) || !integer(p.seq,1e8) || !integer(p.start,now+60000) ||
      !integer(p.at,now+60000) || p.at<p.start || p.at < now-7*86400000 ||
      !integer(p.liveMs,Math.min(90000000,p.at-p.start+1000))) return false;
  for(const obj of [p.methods,p.counts]) if(!obj || typeof obj!=='object'||Array.isArray(obj)) return false;
  for(const [key,v] of Object.entries(p.counts)) if(!counters.has(key)||!integer(v,1e12))return false;
  for(const [key,v] of Object.entries(p.methods)){
    if(!Object.hasOwn(reportCosts,key)||!Array.isArray(v)||v.length!==4+limits.length||
        !v.every(x=>integer(x,1e12))||v[0]>1e6||v[1]>v[0]||v[3]>v[0]||
        v.slice(4).reduce((a,b)=>a+b,0)!==v[0])return false;
  }
  return true;
}
function summary(rows,now){
  const users=new Set(),active=new Set(),sessions=new Set(),events=[],methods={},counts={},daily={};
  let units=0,liveMs=0,live=0;
  const history=[];
  for(const row of rows){
    const p=JSON.parse(row.payload);
    const running=['live','reconnecting','connecting'].includes(p.state);
    const stale=running && now-p.at>150000;
    const streaming=running && p.state!=='connecting' && !stale;
    if(p.liveMs || streaming){ users.add(row.actor);sessions.add(p.sid); }
    if(streaming){ active.add(row.actor); live++; }
    liveMs+=p.liveMs;
    if(p.liveMs) events.push([p.at-p.liveMs,1],[p.at,-1]);
    for(const [k,v] of Object.entries(p.counts)) {
      if(k==='chatMode'){
        if(streaming && now-p.at<=90000 && (v===1||v===2)){
          const mode=v===1?'recentStream':'recentPoll';
          counts[mode]=(counts[mode]||0)+1;
        }
        continue;
      }
      if(k==='last60' && (!streaming || now-p.at>90000)) continue;
      counts[k]=k==='peakMps'?Math.max(counts[k]||0,v):(counts[k]||0)+v;
    }
    let spent=0;
    for(const [k,v] of Object.entries(p.methods)){
      spent+=reportCosts[k]*v[0];
      const a=methods[k] ||= Array(v.length).fill(0);
      v.forEach((x,i)=>a[i]+=x);
    }
    units+=spent;
    daily[row.day]=(daily[row.day]||0)+spent;
    history.push({day:row.day,id:p.sid.slice(0,12),state:stale?'stale':p.state,
      at:p.at,liveMs:p.liveMs,reconnect:p.counts.reconnect||0,resolution:p.counts.width?p.counts.width+'×'+p.counts.height:null,
      fps:p.counts.samples?Math.round(p.counts.fpsSum/p.counts.samples):null,
      kbps:p.counts.samples?Math.round(p.counts.kbpsSum/p.counts.samples):null,dropped:p.counts.dropped??null,
      displayed:p.counts.displayed,skipped:p.counts.uiSkipped,peakMps:p.counts.peakMps,
      incoming:p.counts.incoming||0,outgoing:p.counts.outgoing||0,units:spent});
  }
  let peak=0,n=0;
  for(const [,delta] of events.sort((a,b)=>a[0]-b[0]||a[1]-b[1])) peak=Math.max(peak,n+=delta);
  const calls=Object.entries(methods).map(([method,v])=>{
    let sum=0;
    const i=v.slice(4).findIndex(x=>(sum+=x)>=v[0]*.99);
    return {method,requests:v[0],errors:v[1],retry:v[3],avgMs:Math.round(v[2]/Math.max(1,v[0])),
      p99UpperMs:Number.isFinite(limits[i])?limits[i]:'>120000',units:v[0]*reportCosts[method]};
  }).sort((a,b)=>b.units-a.units);
  return {users:users.size,active:active.size,live,sessions:sessions.size,peak,liveMs,units,counts,calls,history,daily};
}
function mount({app,db,pg,ready,auth,adminAuth,rateLimit,day}){
  // Same SQL for SQLite and PostgreSQL, including atomic replay protection.
  const run=async(sql,args=[])=>{
    if(pg){await ready;let i=0;return pg.query(sql.replace(/\?/g,()=>'$'+(++i)),args);}
    const stmt=db.prepare(sql);
    return stmt.reader?stmt.all(...args):stmt.run(...args);
  };
  require('./funding').mount({app,run,adminAuth,rateLimit});
  const init=async()=>{
    const accounts=pg?'talk_users':'users';
    await run(`CREATE TABLE IF NOT EXISTS yt_usage(day TEXT, actor TEXT REFERENCES ${accounts}(id) ON DELETE CASCADE, sid TEXT, seq INTEGER, payload TEXT NOT NULL, PRIMARY KEY(day,actor,sid))`);
    await run('CREATE INDEX IF NOT EXISTS yt_usage_actor ON yt_usage(actor)');
    await run('CREATE TABLE IF NOT EXISTS yt_official(day TEXT PRIMARY KEY, units INTEGER, observed BIGINT)');
    await clean();
  };
  const clean=()=>run('DELETE FROM yt_usage WHERE day < ?',[day(Date.now()-29*86400000)]);
  let setup;
  const ensure=()=>setup ||= init().catch(e=>{setup=null;throw e;});
  setInterval(()=>ensure().then(clean).catch(()=>console.warn('Usage cleanup unavailable')),86400000).unref();
  const handle=fn=>async(req,res)=>{
    try { await ensure(); await fn(req,res); }
    catch { res.status(503).json({error:'Usage reporting unavailable'}); }
  };
  app.post('/api/youtube/usage',rateLimit(4000,60000),auth,rateLimit(180,60000,true),handle(async(req,res)=>{
    const p=req.body;
    if(!valid(p,Date.now()) || JSON.stringify(p).length>12000) return res.status(400).json({error:'Invalid counters'});
    const {sid,seq,start,at,liveMs,state,methods,counts}=p;
    await run('INSERT INTO yt_usage(day,actor,sid,seq,payload) VALUES(?,?,?,?,?) ON CONFLICT(day,actor,sid) DO UPDATE SET seq=excluded.seq,payload=excluded.payload WHERE excluded.seq>yt_usage.seq',
      [day(at),req.user.id,sid,seq,JSON.stringify({sid,start,at,liveMs,state,methods,counts})]);
    res.json({ok:true});
  }));
  app.post('/api/admin/usage',adminAuth,rateLimit(20,60000),handle(async(req,res)=>{
    const {date,units}=req.body;
    if(!integer(units,1e9)||!validDate(date))return res.status(400).json({error:'Invalid observation'});
    await run('INSERT INTO yt_official(day,units,observed) VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET units=excluded.units, observed=excluded.observed',[date,units,Date.now()]);
    res.json({ok:true});
  }));
  function validDate(d){
    return typeof d==='string' && /^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(Date.parse(d)) &&
      new Date(d).toISOString().startsWith(d) && d<=day() && d>=day(Date.now()-29*86400000);
  }
  app.get('/api/admin/usage',adminAuth,rateLimit(60,60000),handle(async(req,res)=>{
    const {from=day(),to=day()}=req.query;
    if(!validDate(from)||!validDate(to)||from>to)return res.status(400).json({error:'Invalid date range'});
    const query=cols=>run('SELECT '+cols+' WHERE day BETWEEN ? AND ? ORDER BY day DESC',[from,to]);
    const rows=await query('day,actor,payload FROM yt_usage');
    const official=await query('day,units,observed FROM yt_official');
    const reserved=await run('SELECT quota_day AS day,units FROM youtube_quota_usage WHERE quota_day BETWEEN ? AND ?',[from,to]);
    res.json({...summary(rows,Date.now()),reserved,official,from,to});
  }));
  return async actor=>{await ensure();await run('DELETE FROM yt_usage WHERE actor=?',[actor]);};
}
module.exports={mount,summary,valid,costs};
