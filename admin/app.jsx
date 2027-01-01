import Funding from "./Funding";
import Resources from "./Resources";
import Updates from "./Updates";
import Usage from "./Usage";
import React from 'react';
import { createRoot } from 'react-dom/client';

const { useState, useEffect, useCallback } = React;

function Toggle({ checked, onChange, label, subtitle }) {
  return (
    <button
      type="button"
      role="switch" aria-checked={checked} onClick={() => onChange(!checked)}
      className="w-full flex items-center justify-between gap-3 p-3.5 rounded-xl bg-[#172033]/80 border border-slate-400/15 hover:border-blue-500/40 transition text-left"
    >
      <div className="min-w-0">
        <div className="text-sm font-semibold text-[#F8FAFC]">{label}</div>
        {subtitle && <div className="text-xs text-[#94A3B8] mt-0.5">{subtitle}</div>}
      </div>
      <span
        className={`shrink-0 w-11 h-6 rounded-full p-0.5 transition-colors flex items-center ${
          checked ? 'bg-[#2563EB]' : 'bg-[#0B1220] border border-slate-400/20'
        }`}
      >
        <span
          className={`w-5 h-5 rounded-full bg-[#F8FAFC] shadow transform transition-transform ${
            checked ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </span>
    </button>
  );
}

function SliderField({ label, value, min, max, step, unit, hint, onChange }) {
  return (
    <div className="p-3.5 rounded-xl bg-[#172033]/70 border border-slate-400/15 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-[#E2E8F0]">{label}</span>
        <span className="px-2.5 py-0.5 rounded-lg bg-[#2563EB]/20 border border-[#3B82F6]/40 text-xs font-mono font-semibold text-[#60A5FA]">
          {value}{unit}
        </span>
      </div>
      <input
        type="range" aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full cursor-pointer"
      />
      {hint && <div className="text-[11px] text-[#94A3B8]">{hint}</div>}
    </div>
  );
}

function NumberField({ label, value, min, max, hint, onChange }) {
  return (
    <label className="block p-3.5 rounded-xl bg-[#172033]/70 border border-slate-400/15 space-y-1.5">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium text-[#E2E8F0]">{label}</span>
        <span className="text-[11px] text-[#64748B]">({min} – {max})</span>
      </div>
      <input
        type="number"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full px-3 py-2 rounded-lg bg-[#0B1220] border border-slate-400/20 text-sm font-mono text-[#F8FAFC] focus:outline-none focus:border-[#3B82F6]"
      />
      {hint && <div className="text-[11px] text-[#94A3B8]">{hint}</div>}
    </label>
  );
}

function AdminApp() {

  const [pwInput, setPwInput] = useState('');
  const [authed, setAuthed] = useState(false);
  const [tab, setTab] = useState(()=>['ads','funding','youtube','talk','rooms','updates','resources'].includes(location.hash.slice(1))?location.hash.slice(1):'overview');
  const [state, setState] = useState(null);
  const [draft, setDraft] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const pendingEdit = React.useRef(false);
  const requestId = React.useRef(0);
  const [visible,setVisible]=useState(false);
  const [checking,setChecking]=useState(true);
  const [deadline,setDeadline]=useState(0);
  const [clock,setClock]=useState(Date.now);
  const [updated,setUpdated]=useState('');
  const [filter,setFilter]=useState('');
  const [paused,setPaused]=useState(false);
  const clearSession=useCallback((message='')=>{
    requestId.current++;
    pendingEdit.current=false;
    setDeadline(0); setAuthed(false); setState(null); setDraft(null);
    setDirty(false); setVisible(false); setPwInput(''); setFilter('');
    setPaused(false); setLoading(false); setStatusMsg(''); setErrorMsg(message);
  },[]);
  const api=useCallback(async (url,options={})=>{
    const res=await fetch(url,{...options,headers:{...options.headers,'X-US-Admin':'1'}});
    if(res.status===401 && !url.endsWith('/session')){
      clearSession('Session ended. Please sign in again.');
      throw Error('Session ended. Please sign in again.');
    }
    return res;
  },[clearSession]);
  const fetchState=useCallback(async (secret)=>{
    const id=++requestId.current;
    setLoading(true);setErrorMsg('');
    try{
      if(secret){
        const login=await api('/api/admin/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:secret})});
        if(!login.ok) throw Error((await login.json()).error);
        setPwInput('');setVisible(false);
      }
      const start=Date.now();
      const res=await fetch('/api/admin/state',{headers:{'X-US-Admin':'1'}});
      const data=await res.json();
      if(id!==requestId.current)return;
      if(res.status===401) return clearSession(secret?'Session unavailable. Check browser cookies.':'');
      if(!res.ok)throw Error(data.error||'Refresh failed');
      setDeadline(start+Number(res.headers.get('X-Session-Remaining')));
      setClock(Date.now());setUpdated(new Date().toLocaleTimeString());
      setAuthed(true);setState(data);
      if(!pendingEdit.current)setDraft(data.config);
    }catch(e){if(id===requestId.current)setErrorMsg(e.message);}
    finally{setChecking(false);if(id===requestId.current)setLoading(false);}
  },[api,clearSession]);
  useEffect(()=>{
    sessionStorage.removeItem('us_admin_pw');
    fetchState();
  },[fetchState]);
  useEffect(()=>{
    if(!deadline)return;
    const tick=()=>{
      if(Date.now()>=deadline)clearSession('Your 15-minute session has ended.');
      else setClock(Date.now());
    };
    const timer=setInterval(tick,1000);
    window.addEventListener('pageshow',tick);
    document.addEventListener('visibilitychange',tick);
    return ()=>{clearInterval(timer);window.removeEventListener('pageshow',tick);document.removeEventListener('visibilitychange',tick);};
  },[deadline,clearSession]);
  useEffect(()=>{
    if(!authed||paused||loading||saving)return;
    const id=setInterval(()=>{if(!document.hidden)fetchState();},15000);
    return ()=>clearInterval(id);
  },[authed,paused,loading,saving,fetchState]);
  useEffect(()=>{
    if(!dirty)return;
    const warn=e=>{e.preventDefault();e.returnValue='';};
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[dirty]);
  const remaining=Math.max(0,Math.ceil((deadline-clock)/1000));
  const updateField = (key, val) => {
    setDraft((prev) => ({ ...prev, [key]: val }));
    pendingEdit.current = true;
    setDirty(true);
    setStatusMsg('');
  };

  const handleSave = async () => {
    setSaving(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await api('/api/admin/config', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',

        },
        body: JSON.stringify(draft),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Save failed');
      pendingEdit.current = false;
      setDraft(data.config);
      setDirty(false);
      setStatusMsg('Saved & pushed live to connected apps');
      fetchState();
    } catch (e) {
      setErrorMsg(e.message);
    } finally {
      setSaving(false);
    }
  };

  const closeRoom = async (code) => {
    if (!window.confirm(`Close room ${code} and disconnect all members?`)) return;
    try {
      const res = await api(`/api/admin/rooms/${code}/close`, {
        method: 'POST',

      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.error || 'Unable to close room');
      setStatusMsg(result.voiceClosed === false ? `Closed ${code}. LiveKit disconnect unconfirmed.` : `Closed Talk Room ${code}`);
      fetchState();
    } catch (e) {
      setErrorMsg(e.message);
    }
  };

  async function logout(){
    if(dirty&&!confirm('Discard unsaved changes and sign out?'))return;
    clearSession();
    setChecking(true);
    try{
      const res=await api('/api/admin/session',{method:'DELETE'});
      if(!res.ok)throw Error();
      setTab('overview');
    }catch{setErrorMsg('Logout unconfirmed. Reconnect and refresh to retry.');}
    finally{setChecking(false);}
  }
  if(checking)return <div className="entry">Checking session…</div>;
  if(!authed||!draft)return <main className="entry">
    <form className="signin" onSubmit={e=>{e.preventDefault();fetchState(pwInput);}}>
      <div className="brand"><img src="/admin/mark.svg" alt=""/>UniqueStream</div>
      <h1>Admin sign in</h1>
      <p>Manage live streams, API usage and Talk Rooms.</p>
      <label htmlFor="secret">Admin password</label>
      <div className="secret">
        <input id="secret" type={visible?'text':'password'} placeholder="Enter your password" value={pwInput} autoComplete="current-password" required onChange={e=>setPwInput(e.target.value)}/>
        <button type="button" aria-label={visible?'Hide password':'Show password'} onClick={()=>setVisible(!visible)}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/>{visible&&<path d="M3 3L21 21"/>}</svg>
        </button>
      </div>
      {errorMsg&&<p role="alert">{errorMsg}</p>}
      <button className="submit" disabled={loading}>{loading?'Signing in…':'Sign in →'}</button>
      <small>Automatic sign-out after 15 minutes</small>
    </form>
  </main>;
  const rooms=state.rooms.filter(r=>[r.code,...r.names].join(' ').toLowerCase().includes(filter.trim().toLowerCase()));
  const quotaPct = state?.quota
    ? Math.min(100, Math.round((state.quota.used / Math.max(1, state.quota.budget)) * 100))
    : 0;

  const navItems = [
    { id: 'overview', label: 'Overview' },
    { id: 'youtube', label: 'YouTube' },
    { id: 'ads', label: 'Test ads' },
    { id: 'updates', label: 'Updates' },
    { id: 'funding', label:'Funding' },
    { id: 'resources', label: 'Resources' },
    { id: 'talk', label: 'Talk Rooms' },
    { id: 'rooms', label: `Open (${state?.rooms?.length || 0})` },
  ];

  return (
    <div className="min-h-screen bg-[#050810] text-[#E2E8F0] pb-36 lg:pb-8">
      {/* Top Sticky Header */}
      <header className="sticky top-0 z-30 bg-[#080D18]/90 backdrop-blur-xl border-b border-slate-400/15">
        <div className="w-full px-3 lg:px-0 topline flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <img width="36" src="/admin/mark.svg" alt=""/>
            <div className="min-w-0">
              <div className="text-sm sm:text-base font-bold text-[#F8FAFC] truncate">
                UniqueStream Admin
              </div>
              <div className="text-[11px] text-[#94A3B8] truncate">
                {state?.server?.dbMode?.toUpperCase()} · {state?.server?.wsClients || 0} sockets · {state?.server?.uptimeSec || 0}s up
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className={remaining<=90?'timer urgent':'timer'} title="Time until sign-out">{Math.floor(remaining/60)}:{String(remaining%60).padStart(2,'0')}</span>
            {dirty && (
              <button
                onClick={handleSave}
                disabled={saving||!dirty}
                className="px-3.5 py-2 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-xs sm:text-sm font-semibold text-[#F8FAFC] shadow-lg shadow-blue-600/25 transition"
              >
                {saving ? 'Pushing…' : 'Save live'}
              </button>
            )}
            <button
              onClick={() => fetchState()}
              className="px-3 py-2 rounded-xl bg-[#172033] border border-slate-400/15 text-xs font-medium text-[#CBD5E1] hover:border-blue-500/40"
            >
              Refresh
            </button>
            <button
              onClick={logout}
              className="inline-flex px-2 py-2 rounded-xl bg-[#172033] border border-slate-400/15 text-xs font-medium text-[#94A3B8] hover:text-red-300"
            >
              Logout
            </button>
          </div>
        </div>
      </header>

      {/* Main Layout: Desktop Left Sidebar + Responsive Content */}
      <div className="w-full px-3 lg:px-0 pt-5 lg:grid lg:grid-cols-12 lg:gap-6">
        <aside className="hidden lg:block lg:col-span-2 space-y-2">
          <div className="glass-card rounded-2xl p-3 space-y-1.5 sticky top-20">
            {navItems.map((item) => (
              <button
                key={item.id}
                aria-current={tab===item.id?"page":undefined} onClick={() => {if(document.getElementById('ledger-editor')&&!confirm('Discard unsaved funding edits?'))return;setTab(item.id);history.replaceState(null,"","#"+item.id);window.scrollTo(0,0)}}
                className={`w-full text-left px-3.5 py-2.5 rounded-xl text-sm font-medium transition ${
                  tab === item.id
                    ? 'bg-[#2563EB]/20 border border-[#3B82F6]/40 text-[#60A5FA]'
                    : 'text-[#CBD5E1] hover:bg-[#172033]/70'
                }`}
              >
                {item.label}
              </button>
            ))}
            <div className="pt-3 mt-3 border-t border-slate-400/15 px-1 space-y-2">
              <button
                onClick={handleSave}
                disabled={saving||!dirty}
                className="w-full py-2.5 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-[#F8FAFC] transition disabled:opacity-50"
              >
                {saving ? 'Saving…' : dirty ? 'Save live' : 'All Changes Saved'}
              </button>
            </div>
          </div>
        </aside>

        <main className="lg:col-span-10 min-w-0 space-y-5">
          <div className="pagehead">
            <div><h1>{navItems.find(x=>x.id===tab).label}</h1><small>{loading?'Refreshing…':'State updated '+updated}</small></div>
            <button onClick={()=>setPaused(!paused)}>{paused?'Resume updates':'Pause updates'}</button>
            {dirty&&<button onClick={()=>{pendingEdit.current=false;setDraft(state.config);setDirty(false)}}>Discard edits</button>}
          </div>
          {remaining<=90&&<p role="alert" className="urgent">Session ending soon. Save any changes before sign-out.</p>}
          {statusMsg && (
            <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-xs text-emerald-300">
              {statusMsg}
            </div>
          )}
          {errorMsg && (
            <div className="p-3 rounded-xl bg-red-500/15 border border-red-500/40 text-xs text-red-300">
              {errorMsg}
            </div>
          )}

          {tab === 'ads' && <section className="glass-card rounded-2xl p-4 space-y-4">
            <h2 className="text-lg font-semibold">Google demo ads</h2>
            <p className="text-sm text-[#CBD5E1]">Test APKs only. Live streaming, recording and active voice rooms always take priority. Changes apply on the next configuration sync.</p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {[
                ['adsEnabled','Enable test ads','Controls all placements'],
                ['adsBanner','Home banner','Below the six Home shortcuts'],
                ['adsOpen','App open','Only on eligible launches while loading'],
                ['adsExit','TalkRoom exit','After leaving or closing a room'],
                ['adsRecorderBanner','Screen Recorder banner','Below saved recordings while idle'],
                ['adsRecordingStop','Recording stop full-screen ad','After saving a recording and returning to the app']
              ].map(([key,label,subtitle])=><Toggle key={key} label={label} subtitle={subtitle}
                checked={draft[key] ?? true} onChange={v=>updateField(key,v)}/>)}
            </div>
            <h2 className="text-lg font-semibold">Frequency limits</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {[
                ['adsSplashSeconds','Maximum splash ad wait',4,0,5,' s'],
                ['adsHours','App open interval',4,0,24,' h'],
                ['adsEvery','Show after eligible room exits',3,1,20,' exits'],
                ['adsDuration','Minimum room duration',3,0,60,' min'],
                ['adsCooldown','Between full-screen ads',15,0,120,' min'],
                ['adsDaily','Daily full-screen limit',5,1,30,' ads']
              ].map(([key,label,initial,min,max,unit])=><SliderField key={key} label={label}
                value={draft[key] ?? initial} min={min} max={max} step={1} unit={unit}
                onChange={v=>updateField(key,v)}/>)}
            </div>
            <p className="text-xs text-[#94A3B8]">Splash time includes the launch animation. Zero uses ready ads only. Unavailable ads are skipped. Recording stop ads share the full-screen cooldown and daily limit. Room duration and exit counts apply only to TalkRoom. Banners do not count toward the daily limit.</p>
          </section>}
          {tab === "funding" && <Funding api={api}/>}
          {tab === "updates" && <Updates api={api} paused={paused}/>}
          {tab === "resources" && <Resources api={api} paused={paused}/>}
          {/* Top Telemetry Cards */}
          {(tab === 'overview' || tab === 'youtube') && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              <div className="glass-card rounded-2xl p-4 space-y-2 sm:col-span-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[#94A3B8]">Reserved YouTube API units ({state?.quota?.day})</span>
                  <span className="font-mono font-semibold text-[#F8FAFC]">
                    {state?.quota?.used || 0} / {state?.quota?.budget} units ({quotaPct}%)
                  </span>
                </div>
                <p className="text-xs text-slate-300">
                  {Math.max(0, state.quota.budget - state.quota.used)} remaining · Resets at midnight Pacific
                  {state.quota.resetsAt && ' · ' + new Date(state.quota.resetsAt).toLocaleString(undefined, {timeZoneName:'short'})}
                </p>
                <p className="text-xs text-slate-400">Reservations are estimates. Older clients reserve polling and chat only. Google Cloud is authoritative.</p>
                <div className="w-full h-2.5 rounded-full bg-[#0B1220] border border-slate-400/15 overflow-hidden">
                  <div
                    className={`h-full transition-all ${quotaPct > 85 ? 'bg-red-500' : 'bg-[#2563EB]'}`}
                    style={{ width: `${quotaPct}%` }}
                  />
                </div>
              </div>
              <div className="glass-card rounded-2xl p-4 flex flex-col justify-between">
                <span className="text-xs text-[#94A3B8]">Open Talk Rooms / Sockets</span>
                <div className="text-2xl font-bold text-[#F8FAFC] font-mono">
                  {state?.server?.activeRooms || 0} <span className="text-sm font-normal text-[#60A5FA]">/ {state?.server?.wsClients || 0} WS</span>
                </div>
              </div>
            </div>
          )}

          {tab === "youtube" && state?.quota?.day && <Usage key={state.quota.day} today={state.quota.day} api={api} paused={paused} pct={quotaPct}/>}
          {tab==='overview' && <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{navItems.slice(1).map(x=><button key={x.id} className="glass-card rounded-2xl text-left p-5" onClick={()=>{setTab(x.id);history.replaceState(null,'','#'+x.id);window.scrollTo(0,0)}}><strong className="block mb-2">{x.label} ↗</strong><span className="text-sm text-slate-300">{{youtube:'Reports, quota and polling',talk:'Voice and chat controls',rooms:'Manage active rooms',funding:'Supporters, goals and spending',resources:'Database and LiveKit usage',updates:'Releases and distribution'}[x.id]}</span></button>)}</section>}
          {tab === 'youtube' && (
            <section className="glass-card rounded-2xl p-4 sm:p-5 space-y-4">
              <div>
                <h2 className="text-base font-bold text-[#F8FAFC]">YouTube Live Polling &amp; Quota</h2>
                <p className="text-xs text-[#94A3B8]">Controls live chat polling, video stats, subscribers, and daily API quota units.</p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <Toggle
                  label="YouTube Chat Polling"
                  subtitle="Enable or pause liveChatMessages.list on all active streams"
                  checked={draft.youtubeChatEnabled}
                  onChange={(v) => updateField('youtubeChatEnabled', v)}
                />
                <Toggle
                  label="Live Watching, Views & Likes Polling"
                  subtitle="Enable or pause videos.list live stats polling"
                  checked={draft.youtubeViewerStatsEnabled}
                  onChange={(v) => updateField('youtubeViewerStatsEnabled', v)}
                />
                <Toggle label="YouTube subscribers" subtitle="Master switch for subscriber counts and public names"
                  checked={draft.youtubeSubscriberStatsEnabled} onChange={(v) => updateField('youtubeSubscriberStatsEnabled', v)} />
                <Toggle
                  label="Zero-Quota No-Data Warning"
                  subtitle="Alert the broadcaster in-app if RTMP upload stalls (0 YouTube quota units)"
                  checked={draft.noDataWarningEnabled ?? true}
                  onChange={(v) => updateField('noDataWarningEnabled', v)}
                />
                <SliderField
                  label="No-Data Stall Threshold"
                  value={draft.noDataStallSeconds ?? 6}
                  min={3}
                  max={30}
                  step={1}
                  unit="s"
                  hint="Seconds with 0 uploaded video frames/bitrate before showing No-Data warning"
                  onChange={(v) => updateField('noDataStallSeconds', v)}
                />
                <SliderField
                  label="Chat Poll Interval"
                  value={Math.round(draft.youtubeChatPollIntervalMs / 1000)}
                  min={5}
                  max={180}
                  step={5}
                  unit="s"
                  hint={`${Math.round(3600000 / draft.youtubeChatPollIntervalMs)} max polls/hr per stream`}
                  onChange={(sec) => updateField('youtubeChatPollIntervalMs', sec * 1000)}
                />
                <SliderField
                  label="Watching, Views & Likes Poll Interval"
                  value={Math.round(draft.youtubeViewerPollIntervalMs / 1000)}
                  min={10}
                  max={300}
                  step={5}
                  unit="s"
                  hint="Controls concurrent viewers & likes refresh rate"
                  onChange={(sec) => updateField('youtubeViewerPollIntervalMs', sec * 1000)}
                />
                <SliderField label="Subscriber count interval" min={10} max={300} step={5} unit="s"
                  value={Math.round(draft.youtubeSubscriberPollIntervalMs / 1000)}
                  hint={`${Math.ceil(3600000 / draft.youtubeSubscriberPollIntervalMs)} max reads/hour per stream. YouTube rounds counts.`}
                  onChange={(sec) => updateField('youtubeSubscriberPollIntervalMs', sec * 1000)} />
                <SliderField label="New subscriber names" min={0} max={60} step={1} unit=" min"
                  value={draft.youtubeSubscriberNamesMinutes}
                  hint={!draft.youtubeSubscriberStatsEnabled || !draft.youtubeSubscriberNamesMinutes
                    ? 'Paused. Set 0 to stop name checks without stopping counts.'
                    : `Up to ${Math.ceil(60 / draft.youtubeSubscriberNamesMinutes)} reads per live hour with alerts on. Set 0 to pause.`}
                  onChange={v => updateField('youtubeSubscriberNamesMinutes', v)} />
                <SliderField label="Delayed subscriber lookback" min={1} max={60} step={1} unit=" min" value={draft.youtubeSubscriberOverlapMinutes} onChange={v=>updateField('youtubeSubscriberOverlapMinutes',v)} hint="Filters the same response. No additional reads."/>
                <Toggle label="StreamList" subtitle="Server environment must allow streaming. Off uses polling." checked={draft.youtubeStreamListEnabled} onChange={v=>updateField('youtubeStreamListEnabled',v)}/>
                <SliderField label="StreamList minimum start interval" min={0} max={300} step={1} unit="s" value={draft.youtubeStreamMinimumMs/1000} onChange={v=>updateField('youtubeStreamMinimumMs',v*1000)} hint="0 inherits the chat minimum. Quiet chat and quota limits still apply."/>
                <SliderField label="Minimum wait after normal disconnect" min={0} max={60} step={1} unit="s" value={draft.youtubeReconnectGapMs/1000} onChange={v=>updateField('youtubeReconnectGapMs',v*1000)} hint="Uses the longer of this gap and remaining pacing delay."/>
                <SliderField label="Short connection threshold" min={500} max={5000} step={500} unit=" ms" value={draft.youtubeShortStreamMs} onChange={v=>updateField('youtubeShortStreamMs',v)}/>
                <details className="space-y-2">
                  <summary className="cursor-pointer text-sm">Advanced YouTube timing</summary>
                  <p className="text-xs">YouTube wait times and the chat minimum still apply. Daily quota exhaustion pauses requests until reset.</p>
                  <SliderField label="Retry streaming chat after fallback" min={1} max={60} step={1} unit=" min"
                    value={draft.youtubeStreamRetryMinutes} onChange={v => updateField('youtubeStreamRetryMinutes', v)} />
                  <SliderField label="Retry after denied chat reservation" min={1} max={60} step={1} unit=" min"
                    value={draft.youtubeQuotaRetryMinutes} onChange={v => updateField('youtubeQuotaRetryMinutes', v)} />
                  <SliderField label="Maximum chat error and lookup backoff" min={1} max={60} step={1} unit=" min"
                    value={draft.youtubeChatBackoffMinutes} onChange={v => updateField('youtubeChatBackoffMinutes', v)} />
                  <SliderField label="Maximum subscriber count error backoff" min={1} max={60} step={1} unit=" min"
                    value={draft.youtubeSubscriberBackoffMinutes} onChange={v => updateField('youtubeSubscriberBackoffMinutes', v)} />
                  <p className="text-xs">Quiet chat uses the longest applicable delay. A message resets the idle timer.</p>
                  {draft.youtubeQuietChat.map((pair, i) => (
                    <div className="grid grid-cols-2 gap-2" key={i}>
                      {pair.map((value, j) => (
                        <SliderField key={j} label={`Stage ${i+1} · ${j ? 'Minimum delay' : 'Idle for'}`}
                          value={value} min={j ? 5 : 1} max={j ? 300 : 60} step={1} unit={j ? ' s' : ' min'}
                          onChange={v => updateField('youtubeQuietChat', draft.youtubeQuietChat.map((row,n) =>
                            n === i ? row.map((old,k) => k === j ? v : old) : row))} />
                      ))}
                    </div>
                  ))}
                </details>
                <NumberField
                  label="Daily Quota Budget"
                  value={draft.youtubeChatQuotaBudget}
                  min={100}
                  max={10000000}
                  hint="Project-wide Pacific-day ceiling"
                  onChange={(v) => updateField('youtubeChatQuotaBudget', v)}
                />
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <NumberField
                    label="Poll Units"
                    value={draft.youtubeChatPollUnits}
                    min={5}
                    max={100}
                    onChange={(v) => updateField('youtubeChatPollUnits', v)}
                  />
                  <NumberField
                    label="Send Units"
                    value={draft.youtubeChatSendUnits}
                    min={20}
                    max={200}
                    onChange={(v) => updateField('youtubeChatSendUnits', v)}
                  />
                  <NumberField label="Sub Units" value={draft.youtubeSubscriberPollUnits} min={1} max={50}
                    onChange={(v) => updateField('youtubeSubscriberPollUnits', v)} />
                  <NumberField
                    label="Stats Units"
                    value={draft.youtubeViewerPollUnits}
                    min={1}
                    max={50}
                    onChange={(v) => updateField('youtubeViewerPollUnits', v)}
                  />
                </div>
              </div>
            </section>
          )}

          {/* Talk Room Controls */}
          {tab === 'talk' && (
            <section className="glass-card rounded-2xl p-4 sm:p-5 space-y-4">
              <div>
                <h2 className="text-base font-bold text-[#F8FAFC]">Talk Rooms &amp; Realtime Controls</h2>
                <p className="text-xs text-[#94A3B8]">Adjust room capacity, chat flood limits, voice frame limits, and disconnect grace.</p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <Toggle
                  label="Talk Rooms Enabled"
                  subtitle="Allow creating and joining Talk Rooms"
                  checked={draft.talkRoomsEnabled}
                  onChange={(v) => updateField('talkRoomsEnabled', v)}
                />
                <SliderField
                  label="Max Room Members"
                  value={draft.maxRoomMembers}
                  min={2}
                  max={50}
                  step={1}
                  unit=" users"
                  onChange={(v) => updateField('maxRoomMembers', v)}
                />
                <NumberField
                  label="Chat Rate Limit (Msgs)"
                  value={draft.chatRateLimitCount}
                  min={1}
                  max={60}
                  onChange={(v) => updateField('chatRateLimitCount', v)}
                />
                <SliderField
                  label="Chat Rate Window"
                  value={Math.round(draft.chatRateLimitWindowMs / 1000)}
                  min={1}
                  max={60}
                  step={1}
                  unit="s"
                  onChange={(sec) => updateField('chatRateLimitWindowMs', sec * 1000)}
                />
                <NumberField
                  label="Max Voice Frame (Bytes)"
                  value={draft.maxVoiceFrameBytes}
                  min={256}
                  max={8192}
                  onChange={(v) => updateField('maxVoiceFrameBytes', v)}
                />
                <SliderField
                  label="Disconnect Grace Window"
                  value={Math.round(draft.disconnectGraceMs / 1000)}
                  min={5}
                  max={300}
                  step={5}
                  unit="s"
                  onChange={(sec) => updateField('disconnectGraceMs', sec * 1000)}
                />
                <SliderField
                  label="Empty Room Auto-Close"
                  value={draft.emptyRoomAutoCloseMinutes ?? 10}
                  min={0}
                  max={120}
                  step={1}
                  unit=" min"
                  hint="Auto-close Talk Rooms with 0 members after N minutes (0 = never)"
                  onChange={(v) => updateField('emptyRoomAutoCloseMinutes', v)}
                />
              </div>
            </section>
          )}

          {/* Active Live Talk Rooms Moderation */}
          {tab === 'rooms' && (
            <section className="glass-card rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold text-[#F8FAFC]">Open Talk Rooms</h2>
                  <p className="text-xs text-[#94A3B8]">Monitor live rooms and force-close if needed.</p>
                </div>
              </div>
              <input className="roomsearch" type="search" aria-label="Search rooms" placeholder="Search room code or member" value={filter} onChange={e=>setFilter(e.target.value)}/>
              {!rooms.length ? (
                <div className="p-4 rounded-xl bg-[#0B1220]/80 border border-slate-400/10 text-xs text-[#64748B]">
                  {filter?'No matching rooms.':'No open Talk Rooms right now.'}
                </div>
              ) : (
                <div className="space-y-2">
                  {rooms.map((r) => (
                    <div
                      key={r.code}
                      className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-[#172033]/70 border border-slate-400/15"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-[#F8FAFC] font-mono">
                          {r.code} <span className="text-xs font-normal text-[#60A5FA]">· {r.members} online</span>
                        </div>
                        <div className="text-xs text-[#94A3B8] truncate">
                          {r.names.join(', ')}
                        </div>
                      </div>
                      <button
                        onClick={() => closeRoom(r.code)}
                        className="shrink-0 px-3 py-1.5 rounded-lg bg-red-500/15 border border-red-500/40 text-xs font-semibold text-red-300 hover:bg-red-500/25"
                      >
                        Close
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar */}
      <nav className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-[#0B1220]/95 backdrop-blur-xl border-t border-slate-400/15 px-2 py-1.5">
        <div className="grid grid-cols-4 sm:grid-cols-8 gap-1">
          {navItems.map((item) => (
            <button
              key={item.id}
              aria-current={tab===item.id?"page":undefined} onClick={() => {if(document.getElementById('ledger-editor')&&!confirm('Discard unsaved funding edits?'))return;setTab(item.id);history.replaceState(null,"","#"+item.id);window.scrollTo(0,0)}}
              className={`py-2 px-1 rounded-xl text-[11px] font-semibold transition ${
                tab === item.id
                  ? 'bg-[#2563EB]/20 text-[#60A5FA]'
                  : 'text-[#64748B]'
              }`}
            >
              {item.id==="talk"?"Talk":item.label}
            </button>
          ))}
        </div>
      </nav>
    </div>
  );
}

createRoot(document.getElementById('root')).render(<AdminApp />);
