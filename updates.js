'use strict';
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const base = 'https://api.github.com/repos/uniqueappsorg/UniqueStream/releases';
const ttl = 5 * 60000;
const maxBytes = 256 * 1024 * 1024;

// Publish only an explicitly named Android build. Never expose source, other assets or upstream URLs.
function parseRelease(row) {
  const version = /^v(\d+\.\d+\.\d+)$/.exec(row.tag_name || '')?.[1];
  if (!version || row.draft || row.prerelease || !row.published_at) throw Error('Unexpected release');
  const candidates = row.assets.filter(a => /^UniqueStream-direct-[1-9]\d{0,9}\.apk$/.test(a.name));
  const asset = candidates[0];
  if (candidates.length !== 1 || asset.state !== 'uploaded' || !Number.isSafeInteger(asset.id) ||
      asset.id < 1 || !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > maxBytes ||
      !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) throw Error('Invalid APK');
  const code = Number(asset.name.slice('UniqueStream-direct-'.length,-4));
  if (code > 2100000000) throw Error('Invalid build');
  return {id:asset.id, release:{code,version,notes:(row.body || '').trim().slice(0,4000),
    sha256:asset.digest.slice(7),bytes:asset.size,published:row.published_at}};
}

function mount({app,adminAuth,auth,rateLimit,token=process.env.UPDATE_GITHUB_TOKEN,request=fetch}) {
  let cached, checked=0, pending, failure='', retryAfter=0;
  const headers = accept => ({Accept:accept,Authorization:'Bearer '+token,'User-Agent':'UniqueStream-Updates'});
  function sync(force=false) {
    if (pending) return pending;
    if (!force && Date.now()<retryAfter) return Promise.resolve(null);
    if (!force && checked && Date.now()-checked < ttl) return Promise.resolve(cached);
    pending = (async()=>{
      try {
        if (!token) throw Error('Missing configuration');
        const response = await request(base+'/latest',{headers:headers('application/vnd.github+json'),
          redirect:'error',signal:AbortSignal.timeout(15000)});
        if (!response.ok) throw Error('Upstream unavailable');
        cached = parseRelease(await response.json());
        checked = Date.now();
        retryAfter = 0;
        failure = '';
        return cached;
      } catch {
        failure = token ? 'Check repository access, the latest stable tag and the direct APK asset.' :
          'Set UPDATE_GITHUB_TOKEN in the server environment with read-only Contents access to UniqueStream.';
        retryAfter = Date.now()+30000;
        return null;
      }
    })().finally(()=>{ pending=null; });
    return pending;
  }
  function admin(force) {
    return async (_req,res)=>{
      const result = await sync(force);
      res.json({configured:Boolean(token),checked,release:result?.release || null,error:failure});
    };
  }
  app.get('/api/admin/updates',adminAuth,admin(false));
  app.post('/api/admin/updates/sync',adminAuth,rateLimit(10,60000),admin(true));
  app.get('/api/updates',rateLimit(600,60000),async (_req,res)=>{
    const result = await sync();
    if (!result) return res.status(503).json({error:'Update check unavailable'});
    res.json(result.release);
  });
  app.get('/api/updates/:code/apk',auth,rateLimit(6,60000,true),async (req,res)=>{
    const current = await sync();
    if (!current || req.params.code !== String(current.release.code)) return res.sendStatus(404);
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal,AbortSignal.timeout(10*60000)]);
    res.once('close',()=>abort.abort());
    try {
      let upstream = await request(base+'/assets/'+current.id,{
        headers:headers('application/octet-stream'),redirect:'manual',signal});
      if (upstream.status===302) {
        const url = new URL(upstream.headers.get('location'));
        if (url.protocol!=='https:' || !['release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(url.hostname)
            || url.port || url.username || url.password) throw Error('Unexpected asset host');
        // Signed GitHub asset URL. Never forward the private repo credential.
        upstream = await request(url,{redirect:'error',signal});
      }
      const length = upstream.headers.get('content-length');
      if (upstream.status!==200 || !upstream.body || (length && Number(length)!==current.release.bytes))
        throw Error('Download unavailable');
      res.set({'Content-Type':'application/vnd.android.package-archive','Content-Length':String(current.release.bytes),
        'Content-Disposition':'attachment; filename="UniqueStream-direct-'+current.release.code+'.apk"',
        'X-Content-Type-Options':'nosniff'});
      await pipeline(Readable.fromWeb(upstream.body),res,{signal});
    } catch {
      if (!res.headersSent && !res.destroyed) res.sendStatus(502);
      else res.destroy();
    }
  });
}
module.exports = {mount,parseRelease};
