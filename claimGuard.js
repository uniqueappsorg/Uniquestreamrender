'use strict';
const {createHmac,randomBytes}=require('node:crypto');
const hour=3600000, day=24*hour;
const hostname='uniquestreamlive.web.app';
const action='support_claim';
const schema='CREATE TABLE IF NOT EXISTS support_limits (bucket TEXT PRIMARY KEY, expires BIGINT NOT NULL, hits INTEGER NOT NULL)';
const config=()=>{
  const site=(process.env.TURNSTILE_SITE_KEY||'').trim();
  const secret=(process.env.TURNSTILE_SECRET_KEY||'').trim();
  const ready=/^[A-Za-z0-9_-]{10,128}$/.test(site)&&secret.length>=16&&site!==secret&&
    !/^[123]x0{10}/.test(site)&&! /^[123]x0{10}/.test(secret);
  return {site,secret,ready};
};
const sign=(key,s)=>createHmac('sha256',key).update(s).digest('hex');
function ticket(secret,now=Date.now()){
  const nonce=now+'.'+randomBytes(16).toString('hex');
  return nonce+'.'+sign(secret,'start/'+nonce);
}
function validTicket(secret,t,now=Date.now()){
  if(typeof t!=='string'||!/^\d{13}\.\w{32}\.[a-f0-9]{64}$/.test(t))return false;
  const [at,nonce,mac]=t.split('.');
  return now-Number(at)>=3000&&now-Number(at)<30*60000&&mac===sign(secret,'start/'+at+'.'+nonce);
}
async function verify(secret,response,id,request=fetch){
  if(typeof response!=='string'||response.length<1||response.length>2048)return false;
  const r=await request('https://challenges.cloudflare.com/turnstile/v0/siteverify',{
    method:'POST',signal:AbortSignal.timeout(8500),redirect:'error',
    body:new URLSearchParams({secret,response,idempotency_key:id})
  });
  if(!r.ok)throw Error('Siteverify unavailable');
  const result=await r.json();
  return result.success===true&&result.hostname===hostname&&result.action===action;
}
// Fixed, expiring buckets. Only opaque keyed IDs are stored. No raw IP addresses.
async function take(run,secret,subject,period,max,now=Date.now()){
  const expires=(Math.floor(now/period)+1)*period;
  const key=sign(secret,'rate/'+expires+'/'+subject);
  const rows=await run(`INSERT INTO support_limits(bucket,expires,hits) VALUES(?,?,1)
    ON CONFLICT(bucket) DO UPDATE SET hits=support_limits.hits+1
    WHERE support_limits.hits < ? RETURNING hits`,[key,expires,max]);
  return rows.length>0;
}
async function cleanup(run,now=Date.now()){
  await run('DELETE FROM support_limits WHERE expires<=?',[now]);
  // Only the immutable first revision identifies a decision. Never age out accepted claims.
  await run(`DELETE FROM support_claims WHERE submitted<? AND NOT EXISTS
    (SELECT 1 FROM funding_history f WHERE f.id=support_claims.id)`,[now-30*day]);
  const rejected=JSON.stringify({type:'rejected',archived:true,published:false});
  await run(`DELETE FROM support_claims WHERE id IN
    (SELECT id FROM funding_history WHERE rev=1 AND changed<? AND body=?)`,[now-7*day,rejected]);
  await run(`DELETE FROM funding_history WHERE rev=1 AND changed<? AND body=?
    AND NOT EXISTS(SELECT 1 FROM support_claims c WHERE c.id=funding_history.id)`,[now-7*day,rejected]);
}
module.exports={schema,config,ticket,validTicket,verify,take,cleanup,day,hour};
