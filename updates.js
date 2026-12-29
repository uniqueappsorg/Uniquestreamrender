'use strict';
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const base = 'https://api.github.com/repos/uniqueappsorg/UniqueStream/releases';
const ttl = 5 * 60000;
const maxBytes = 256 * 1024 * 1024;

// Publish only an explicitly named Android build. Never expose source, other assets or upstream URLs.
function parseRelease(row) {
  const tag = /^v(\d+\.\d+\.\d+)(?:-build\.([1-9]\d{0,9}))?$/.exec(row.tag_name || '');
  const version = tag?.[1];
  if (!version || row.draft || row.prerelease || !row.published_at) throw Error('Unexpected release');
  const candidates = row.assets.filter(a => /^UniqueStream-direct-[1-9]\d{0,9}\.apk$/.test(a.name));
  const asset = candidates[0];
  if (candidates.length !== 1 || asset.state !== 'uploaded' || !Number.isSafeInteger(asset.id) ||
      asset.id < 1 || !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > maxBytes ||
      !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) throw Error('Invalid APK');
  const code = Number(asset.name.slice('UniqueStream-direct-'.length,-4));
  if ((tag[2] && Number(tag[2]) !== code) || code > 2100000000) throw Error('Invalid build');
  return {id:asset.id, release:{code,version,notes:(row.body || '').trim().slice(0,4000),
    sha256:asset.digest.slice(7),bytes:asset.size,published:row.published_at}};
}

function mount({app,adminAuth,auth,rateLimit,token=process.env.UPDATE_GITHUB_TOKEN,request=fetch,
    timers=globalThis,now=Date.now}) {
  token = (token || '').trim().replace(/^UPDATE_GITHUB_TOKEN\s*=\s*/i,'')
    .replace(/^(['"])(.*)\1$/, '$2').trim().replace(/^(Bearer|token)\s+/i,'').trim();
  let cached, checked=0, pending, failure='', retryAfter=0, reason='';
  let timer, nextSync=0;
  // Share one refresh across startup, background checks, app traffic and admin requests.
  function schedule() {
    if (!token) return;
    timers.clearTimeout(timer);
    nextSync = now()+ttl;
    timer = timers.setTimeout(()=>sync(true),ttl);
    timer.unref();
  }
  function fallback() {
    return cached && now()-checked < 3*ttl ? cached : null;
  }
  function unavailable(code, message, temporary=false) {
    if (!temporary || !fallback()) {
      cached = null;
      checked = 0;
    }
    reason = code;
    failure = message;
    retryAfter = now()+30000;
    return fallback();
  }
  const headers = accept => ({Accept:accept,Authorization:'Bearer '+token,'User-Agent':'UniqueStream-Updates'});
  function sync(force=false) {
    if (pending) return pending;
    if (!force && now()<retryAfter) return Promise.resolve(fallback());
    if (!force && !failure && checked && now()-checked < ttl) return Promise.resolve(cached);
    pending = (async()=>{
      try {
        if (!token) return unavailable('feed_unavailable',
          'Set UPDATE_GITHUB_TOKEN on Render with read-only Contents access to UniqueStream.');
        if (/[^!-~]/.test(token)) return unavailable('feed_unavailable',
          'UPDATE_GITHUB_TOKEN contains spaces or invalid characters. Paste the token value only.');
        const response = await request(base+'/latest',{headers:headers('application/vnd.github+json'),
          redirect:'error',signal:AbortSignal.timeout(15000)});
        if (!response.ok) {
          const status = response.status;
          await response.body?.cancel();
          if (status===401) return unavailable('feed_access',
            'GitHub 401 · Token rejected. Check expiry or revocation and replace UPDATE_GITHUB_TOKEN on Render.');
          if (status===429 || (status===403 && (response.headers.get('x-ratelimit-remaining')==='0' ||
              response.headers.has('retry-after')))) return unavailable('feed_busy',
            'GitHub '+status+' · Rate limited. Wait before syncing again.');
          if (status===403 || status===404) return unavailable(status===403?'feed_denied':'release_not_visible',
            'GitHub '+status+' · '+(status===403?'Release access denied.':'No visible stable release.')+
            ' Check that the token selects uniqueappsorg/UniqueStream (not Uniquestreamrender) with Contents: Read-only, and that a stable release is published.');
          return unavailable('feed_unreachable','GitHub HTTP '+status+' · Release lookup failed. Retry shortly.', status>=500);
        }
        const row = await response.json();
        try {
          cached = parseRelease(row);
        } catch (error) {
          return unavailable('release_invalid',error.message==='Unexpected release' ?
            'Expected a published stable tag such as v1.1.0.' :
            'Expected exactly one uploaded UniqueStream-direct-CODE.apk with SHA-256, up to 256 MiB.');
        }
        checked = now();
        retryAfter = 0;
        reason = failure = '';
        return cached;
      } catch (error) {
        return unavailable('feed_unreachable',error.name==='TimeoutError' ?
          'GitHub release request timed out. Retry sync.' : 'Cannot read GitHub response. Check Render connectivity and retry.',error.name!=='SyntaxError');
      }
    })().finally(()=>{ pending=null; schedule(); });
    return pending;
  }
  function admin(force) {
    return async (_req,res)=>{
      const result = await sync(force);
      res.json({configured:Boolean(token),checked,nextSync,release:result?.release || null,error:failure});
    };
  }
  if (token) void sync();
  app.get('/api/admin/updates',adminAuth,admin(false));
  app.post('/api/admin/updates/sync',adminAuth,rateLimit(10,60000),admin(true));
  app.get('/api/updates',rateLimit(600,60000),async (_req,res)=>{
    const result = await sync();
    if (!result) return res.status(503).json({error:'Update check unavailable',reason});
    res.json(result.release);
  });
  app.get('/api/updates/:code/apk',auth,rateLimit(6,60000,true),async (req,res)=>{
    const current = await sync();
    // A cached release can supply notes but cannot authorize an APK after a failed check.
    if (failure) return res.sendStatus(503);
    if (!current || req.params.code !== String(current.release.code)) return res.sendStatus(404);
    const size = current.release.bytes;
    const raw = req.get('Range');
    const start = raw ? Number(/^bytes=([0-9]+)-$/.exec(raw)?.[1]) : 0;
    if (!Number.isSafeInteger(start) || start>=size)
      return res.set('Content-Range','bytes */'+size).sendStatus(416);
    const range = start ? {Range:'bytes='+start+'-'} : undefined;
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal,AbortSignal.timeout(10*60000)]);
    res.once('close',()=>abort.abort());
    try {
      let upstream = await request(base+'/assets/'+current.id,{
        headers:{...headers('application/octet-stream'),...range},redirect:'manual',signal});
      if (upstream.status===302) {
        const url = new URL(upstream.headers.get('location'));
        if (url.protocol!=='https:' || !['release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(url.hostname)
            || url.port || url.username || url.password) throw Error('Unexpected asset host');
        // Signed GitHub asset URL. Never forward the private repo credential.
        upstream = await request(url,{redirect:'error',signal,headers:range});
      }
      const length = upstream.headers.get('content-length');
      const partial = start>0 && upstream.status===206;
      const contentRange = 'bytes '+start+'-'+(size-1)+'/'+size;
      const bytes = partial ? size-start : size;
      if ((!partial && upstream.status!==200) || !upstream.body || (length && Number(length)!==bytes) ||
          (partial && upstream.headers.get('content-range')!==contentRange))
        throw Error('Download unavailable');
      if (partial) res.status(206).set('Content-Range',contentRange);
      res.set({'Accept-Ranges':'bytes','Content-Type':'application/vnd.android.package-archive','Content-Length':String(bytes),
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
