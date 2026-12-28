import React, {useCallback, useEffect, useState} from 'react';

export default function Updates({api, paused}) {
  const [data,setData] = useState(null);
  const [loading,setLoading] = useState(false);
  const [error,setError] = useState('');
  const sync = useCallback(async (force=false)=>{
    setLoading(true);
    try {
      const res = await api('/api/admin/updates'+(force?'/sync':''), {method:force?'POST':'GET'});
      if (!res.ok) throw Error(res.status===429?'Please wait a minute before syncing again.':'Server unavailable. Try again.');
      const next = await res.json();
      setData(next);
      setError(next.error || '');
    } catch (e) {
      setError(e.message);
    } finally { setLoading(false); }
  },[api]);
  useEffect(()=>{sync();},[sync]);
  useEffect(()=>{
    if(paused || loading) return;
    const refresh=()=>{if(!document.hidden) sync();};
    const id = setInterval(refresh,30000);
    document.addEventListener('visibilitychange',refresh);
    return ()=>{clearInterval(id);document.removeEventListener('visibilitychange',refresh);};
  },[sync,paused,loading]);
  const release = data?.release;
  return <section className="space-y-4" aria-label="Android releases">
    <div className="glass-card rounded-2xl p-5 space-y-4">
      <div className="flex flex-wrap justify-between items-center gap-4">
        <div>
          <div className="text-xs font-semibold text-blue-300 uppercase tracking-widest">Android distribution</div>
          <h2 className="mt-2 text-2xl font-bold">{release?'UniqueStream '+release.version:'GitHub Releases'}</h2>
          <p className="text-sm text-slate-400 mt-1">uniqueappsorg / UniqueStream · Private</p>
        </div>
        <button type="button" disabled={loading} onClick={()=>sync(true)}
          className="rounded-xl px-4 py-3 bg-blue-600 hover:bg-blue-500 font-semibold text-sm text-white disabled:opacity-60">
          {loading?'Checking…':'Sync now'}
        </button>
      </div>
      <div role="status" className={error?'text-sm text-amber-300':'text-sm text-emerald-300'}>
        {error || (loading?'Reading latest stable release…':release?'Last synced · '+new Date(data.checked).toLocaleString():'No stable release')}
      </div>
      {data && <p className="text-sm text-slate-300">
        {data.nextSync ? 'Auto-sync on · Every 5 minutes while the server is awake · Next check '+new Date(data.nextSync).toLocaleTimeString() : 'Auto-sync off · Configure the GitHub token on Render.'}
        {paused && ' Dashboard refresh paused.'}
      </p>}
      {release && <div className="grid gap-3 sm:grid-cols-3">
        {[['Version code',release.code],['Universal APK',(release.bytes/1048576).toFixed(1)+' MB'],['Published',new Date(release.published).toLocaleDateString()]].map(([title,value])=>
          <div key={title} className="rounded-xl bg-slate-800/70 p-4">
            <p className="text-xs text-slate-400">{title}</p><p className="font-bold text-lg mt-1">{value}</p>
          </div>)}
      </div>}
    </div>
    <div className="grid gap-4 md:grid-cols-2">
      <article className="glass-card rounded-2xl p-5 space-y-3">
        <h3 className="font-bold text-lg">Release notes</h3>
        <p className="whitespace-pre-wrap break-words text-sm leading-6 text-slate-300">{release?.notes || 'Notes will appear here after a successful sync.'}</p>
        {release && <><p className="text-xs text-slate-400">SHA-256</p><code className="block break-all text-xs text-blue-200">{release.sha256}</code></>}
      </article>
      <article className="glass-card rounded-2xl p-5 space-y-3 text-sm text-slate-300">
        <h3 className="font-bold text-lg text-white">Distribution channels</h3>
        <p className="font-semibold text-blue-300">Direct APK</p>
        <p>{release && !error?'Offered to builds below '+release.code+'.':'Waiting for a verified release feed.'} The app checks on Home and from About. Later pauses reminders for 24 hours.</p>
        <p className="font-semibold text-blue-300">Google Play</p>
        <p>Upload the signed AAB in Play Console. Google Play controls availability and installation.</p>
        <p className="border-t border-slate-700 pt-3 text-xs leading-5">Publish a stable vX.Y.Z or vX.Y.Z-build.CODE tag with plain-text notes and one UniqueStream-direct-CODE.apk file. The server checks GitHub on startup even when this page is closed.</p>
        <a href="https://github.com/uniqueappsorg/UniqueStream/releases" target="_blank" rel="noreferrer" className="inline-block text-blue-300 underline">Manage releases on GitHub ↗</a>
      </article>
    </div>
  </section>;
}
