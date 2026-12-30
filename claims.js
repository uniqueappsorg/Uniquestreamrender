'use strict';
const {createHash,randomUUID}=require('node:crypto');
const policy='support-2026-12-30-v2';
const origin='https://uniquestreamlive.web.app';
const hash=s=>createHash('sha256').update(s).digest('hex');
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const schema=`CREATE TABLE IF NOT EXISTS support_claims (
 id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL UNIQUE,
 submitted BIGINT NOT NULL, withdrawn BIGINT, payload TEXT NOT NULL)`;
function validate(b){
  if(!b||!uuid(b.token)||b.policy!==policy||b.terms!==true||b.adult!==true||
     b.refunds!==true||typeof b.consent!=='boolean'||!Number.isSafeInteger(b.amount)||
     b.amount<1||b.amount>1e10||typeof b.reference!=='string'||!/^\d{6}$/.test(b.reference))return;
  const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Kolkata'});
  if(typeof b.date!=='string'||!/^20\d\d-\d\d-\d\d$/.test(b.date)||b.date>today||
     !Number.isFinite(Date.parse(b.date))||!new Date(b.date).toISOString().startsWith(b.date))return;
  const name=b.consent&&typeof b.name==='string'?b.name.trim().normalize('NFC'):'';
  if(b.consent&&(!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._'-]{0,39}$/u.test(name)||/\d{7}/.test(name)))return;
  return {policy,terms:true,adult:true,refunds:true,consent:b.consent,name,
    amount:b.amount,date:b.date,reference:b.reference};
}
function mount({app,run,wrap,adminAuth,rateLimit}){
  const path='/api/funding/claims';
  function cors(req,res,next){
    res.vary('Origin');
    if(req.get('Origin')!==origin)return res.sendStatus(403);
    res.set({'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST',
      'Access-Control-Allow-Headers':'Content-Type','Access-Control-Max-Age':'600'});
    if(req.method==='OPTIONS')return res.sendStatus(204);
    if(!req.is('application/json'))return res.sendStatus(415);
    next();
  }
  app.options([path,path+'/withdraw'],cors);
  app.post(path,cors,rateLimit(12,600000),wrap(async(req,res)=>{
    const b=validate(req.body);
    if(!b)return res.status(400).json({error:'Check payment date, amount, six digits, display name and consent.'});
    const token=hash(req.body.token), payload=JSON.stringify(b);
    const fingerprint=hash([b.date,b.amount,b.reference].join('/'));
    await run('INSERT INTO support_claims(id,token,fingerprint,submitted,payload) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING',
      ['claim-'+randomUUID(),token,fingerprint,Date.now(),payload]);
    const [saved]=await run('SELECT id,payload FROM support_claims WHERE token=?',[token]);
    if(!saved||saved.payload!==payload)return res.status(409).json({error:'Possible duplicate. Contact support with your payment date and amount. Do not pay again.'});
    res.json({received:true,receipt:saved.id.slice(6,14)});
  }));
  app.post(path+'/withdraw',cors,rateLimit(12,600000),wrap(async(req,res)=>{
    if(!uuid(req.body?.token))return res.sendStatus(400);
    const token=hash(req.body.token);
    await run('UPDATE support_claims SET withdrawn=COALESCE(withdrawn,?) WHERE token=?',[Date.now(),token]);
    const [row]=await run('SELECT withdrawn FROM support_claims WHERE token=?',[token]);
    if(!row?.withdrawn)return res.sendStatus(404);
    res.json({withdrawn:true});
  }));
  app.get('/api/admin/claims',adminAuth,rateLimit(60,60000),wrap(async(req,res)=>{
    const rows=await run(`SELECT c.id,c.submitted,c.withdrawn,c.payload,f.body,f.changed
      FROM support_claims c LEFT JOIN funding_history f ON f.id=c.id AND f.rev=1
      ORDER BY CASE WHEN f.id IS NULL THEN 0 ELSE 1 END,c.submitted DESC LIMIT 200`);
    res.json(rows.map(x=>{
      const b=JSON.parse(x.payload);
      return {...b,name:x.withdrawn?'':b.name,id:x.id,submitted:Number(x.submitted),
        withdrawn:Number(x.withdrawn)||null,reviewed:Number(x.changed)||null,
        status:!x.body?'pending':JSON.parse(x.body).type==='donation'?'approved':'rejected'};
    }));
  }));
  app.post('/api/admin/claims',adminAuth,rateLimit(40,60000),wrap(async(req,res)=>{
    const {id,decision,matched,category}=req.body||{};
    if(typeof id!=='string'||!['approve','reject'].includes(decision)||
      (decision==='approve'&&(matched!==true||typeof category!=='string'||!category.trim()||category.length>64)))return res.sendStatus(400);
    const [row]=await run('SELECT payload,withdrawn FROM support_claims WHERE id=?',[id]);
    if(!row)return res.sendStatus(404);
    const b=JSON.parse(row.payload),consent=b.consent&&!row.withdrawn;
    const record=decision==='reject'?{type:'rejected',archived:true,published:false}:
      {type:'donation',date:b.date,category:category.trim(),amount:b.amount,consent,
        name:consent?b.name:'Anonymous',published:true,verified:true,archived:false,note:''};
    // The single insert is both the final decision and the ledger entry. Only one reviewer wins.
    await run('INSERT INTO funding_history(id,rev,changed,body) VALUES(?,?,?,?)',[id,1,Date.now(),JSON.stringify(record)]);
    res.json({ok:true});
  }));
}
module.exports={mount,schema,validate,policy};
