'use strict';
const {payment,validUpi}=require('./payment');
const claims=require('./claims');
const guard=require('./claimGuard');
const {randomUUID}=require('node:crypto');
const dateOK=d=>typeof d==='string' && /^20\d\d-\d\d-\d\d$/.test(d) && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().startsWith(d);
function clean(v){
  if(!v || !['goal','donation','expense','settings'].includes(v.type))return;
  const {type,date,amount}=v;
  if(!dateOK(date)|| !Number.isSafeInteger(amount)||amount< (type==='settings'?0:1)||amount>1e10)return;
  const text=(s,n)=>typeof s==='string' && s.length<=n?s.trim():'';
  const name=text(v.name,90),category=text(v.category,64),note=text(v.note,500);
  if(!name || !category)return;
  if(type==='settings' && (note || (v.published && !v.archived)) && !validUpi(note))return;
  return {type,name,category,date,amount,note,consent:v.consent===true,
    verified:v.verified===true,published:v.published===true,archived:v.archived===true};
}
function report(rows){
  const entries=[],settings=rows.find(x=>x.type==='settings');
  for(const x of rows){
    if(x.archived||!x.published||x.type==='settings'||(x.type==='donation'&&!x.verified))continue;
    entries.push({type:x.type,date:x.date,category:x.category,amount:x.amount,
      name:x.type==='donation'&&!x.consent?'Anonymous':x.name,
      note:x.type==='goal'?x.note:''});
  }
  const upi=settings?.published&&!settings.archived?settings.note:'';
  return {entries,upi,...payment(upi),
    updated:Math.max(0,...rows.map(x=>x.updated))};
}
function mount({app,run,adminAuth,rateLimit}){
  let ready,cleaning,nextSweep=0;
  const sweep=async()=>{
    if(!ready || Date.now()<nextSweep)return;
    await ready;
    if(!cleaning)cleaning=guard.cleanup(run).then(()=>{nextSweep=Date.now()+guard.hour}).finally(()=>{cleaning=null});
    await cleaning;
  };
  setInterval(()=>sweep().catch(()=>console.warn('Claim cleanup unavailable')),guard.hour).unref();
  const wrap=fn=>async(req,res)=>{
    res.set('Cache-Control','no-store');
    try{
      await (ready ||= run('CREATE TABLE IF NOT EXISTS funding_history(id TEXT NOT NULL, rev INTEGER NOT NULL, changed BIGINT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(id,rev))').then(()=>run(claims.schema)).then(()=>run(guard.schema)).catch(e=>{ready=null;throw e;}));
      await sweep().catch(()=>console.warn('Claim cleanup unavailable'));
      await fn(req,res);
    }catch(e){
      if(['23505','SQLITE_CONSTRAINT_PRIMARYKEY'].includes(e.code))return res.status(409).json({error:'Reload the current revision.'});
      res.status(503).json({error:'Funding records unavailable'});
    }
  };
  claims.mount({app,run,wrap,adminAuth,rateLimit});
  async function latest(){
    const rows=await run('SELECT f.*,c.withdrawn FROM funding_history f LEFT JOIN support_claims c ON c.id=f.id JOIN (SELECT id,MAX(rev) AS rev FROM funding_history GROUP BY id) m ON f.id=m.id AND f.rev=m.rev ORDER BY f.changed DESC');
    return rows.map(x=>({...JSON.parse(x.body),id:x.id,rev:x.rev,updated:Number(x.changed),
      ...(x.withdrawn?{name:'Anonymous',consent:false}:{})})).filter(x=>x.type!=='rejected');
  }
  app.get('/api/funding',rateLimit(120,60000),wrap(async(req,res)=>{
    res.set('Access-Control-Allow-Origin','https://uniquestreamlive.web.app');
    res.json({...report(await latest()),claimPolicy:claims.policy,claimProtection:guard.config().ready});
  }));
  app.get('/api/admin/funding',adminAuth,rateLimit(60,60000),wrap(async(req,res)=>{
    const history=await run('SELECT id,rev,changed FROM funding_history ORDER BY changed DESC LIMIT 100');
    res.json({rows:await latest(),history,claimProtection:guard.config().ready});
  }));
  app.put('/api/admin/funding',adminAuth,rateLimit(30,60000),wrap(async(req,res)=>{
    const v=clean(req.body);
    if(!v)return res.status(400).json({error:'Check amount, category, date, name or UPI ID.'});
    const id=v.type==='settings'?'settings':req.body.id||randomUUID();
    if(typeof id!=='string')return res.sendStatus(400);
    const prev=await run('SELECT rev,body FROM funding_history WHERE id=? ORDER BY rev DESC LIMIT 1',[id]);
    const rev=prev[0]?.rev||0;
    if(id.startsWith('claim-')){
      if(!rev || v.type!=='donation')return res.sendStatus(400);
      const original=JSON.parse(prev[0].body);
      if(original.type!=='donation'||v.amount!==original.amount||v.date!==original.date||
        (v.consent&&(!original.consent||v.name!==original.name)))return res.status(409).json({error:'Verified payment and consent fields are locked.'});
    }
    if((req.body.rev??0)!==rev||(!rev&&req.body.id&&!/^[a-f0-9-]{36}$/.test(id))||(rev&&JSON.parse(prev[0].body).type!==v.type))
      return res.status(409).json({error:'Record changed. Reload before editing.'});
    await run('INSERT INTO funding_history(id,rev,changed,body) VALUES(?,?,?,?)',[id,rev+1,Date.now(),JSON.stringify(v)]);
    res.json({id,rev:rev+1});
  }));
}
module.exports={mount,clean,report};
