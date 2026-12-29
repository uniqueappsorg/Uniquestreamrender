import React, {useState,useEffect} from 'react';

const fmt = n => Number(n).toLocaleString();
const size = n => (Number(n)/(1024*1024)).toFixed(2)+' MiB';
const at = t => t ? new Date(t).toLocaleString() : 'No events yet';
function Gauge({used,limit,unit}) {
  const percent = used/limit*100;
  const tone = percent>=95?'#fb7185':percent>=85?'#fb923c':percent>=70?'#facc15':'#60a5fa';
  return <>
    <div className="flex justify-between gap-2 mt-4 mb-2 text-sm">
      <span>{unit==='min'?fmt(used)+' / '+fmt(limit)+' min':size(used)+' / '+size(limit)}</span>
      <strong style={{color:tone}}>{percent.toFixed(1)}% {percent>=95?'Critical':percent>=85?'High':percent>=70?'Watch':''}</strong>
    </div>
    <div className="rounded-full h-2 bg-slate-700 overflow-hidden"><div className="h-full" style={{width:Math.min(percent,100)+'%',background:tone}}/></div>
  </>;
}
function Row({title,value}) {
  return <div className="flex justify-between gap-4 py-2 border-b border-white/10 text-sm"><span className="text-slate-400">{title}</span><strong className="text-right">{value}</strong></div>;
}
export default function Resources({api,paused}) {
  const [data,setData]=useState(null);
  const [error,setError]=useState(false);
  useEffect(()=>{
    let cancelled=false, timer;
    async function load(){
      try {
        const result=await api('/api/admin/resources');
        if (!result.ok) throw Error();
        const snapshot=await result.json();
        if (!cancelled) {setError(false); setData(snapshot);}
      } catch {if(!cancelled) setError(true);}
      finally {if (!cancelled && !paused) timer=setTimeout(load,20000);}
    }
    load();
    return ()=>{cancelled=true;clearTimeout(timer);};
  },[api,paused]);
  if (!data) return <p role="status">{error?'Unable to load monitoring data.':'Loading resource usage…'}</p>;
  const {storage:s,voice:v,cleanup:c}=data;
  const card='min-w-0 rounded-2xl p-5 bg-[#0B1220] border border-white/10';
  return <>
    {error && <p role="alert" className="text-amber-300">Refresh failed. Showing the last snapshot.</p>}
    <div className="grid md:grid-cols-2 gap-4 items-start">
      <section className={card}>
        <h2 className="text-lg font-bold">{s.mode} database</h2>
        <p className="text-xs text-slate-400 mt-1">Database footprint · {at(s.at)}</p>
        {s.capacity?<Gauge used={s.bytes} limit={s.capacity}/>:<Row title="Database size" value={size(s.bytes)}/>}
        <div className="mt-4">{s.counts.map(r=><Row key={r.name} title={r.name.replace(/^talk_/,'').replace(/^./,x=>x.toUpperCase())} value={fmt(r.n)}/>)}</div>
        {!!s.sizes.length && <details className="mt-4"><summary className="cursor-pointer text-blue-300">Table storage including indexes</summary>{s.sizes.map(r=><Row key={r.name} title={r.name} value={size(r.bytes)}/>)}</details>}
        <h3 className="font-semibold mt-6">Cleanup since restart</h3>
        <Row title="Rooms removed" value={fmt(c.rooms)}/><Row title="Messages removed" value={fmt(c.messages)}/>
        <Row title="Sessions expired" value={fmt(c.sessions)}/><Row title="Last cleanup" value={at(c.last)}/>
      </section>
      <section className={card}>
        <h2 className="text-lg font-bold">LiveKit voice</h2>
        {!v.configured?<p className="text-slate-400 mt-3">LiveKit credentials are not configured.</p>:<>
          <p className="text-xs text-slate-400 mt-1">Estimated participant minutes · {v.month} UTC</p>
          {v.error && <p className="mt-3 text-amber-300">LiveKit sync failed. Active counts may be stale.</p>}
          <Gauge used={v.minutes} limit={v.limit} unit="min"/>
          <div className="mt-4">
          <Row title="Estimated remaining" value={fmt(Math.max(0,v.limit-v.minutes))+' min'}/>
          <Row title="Connected participants" value={v.lastCheck||v.lastHook?fmt(v.online):'Unknown'}/>
          <Row title="Last provider check" value={at(v.lastCheck)}/>
          <Row title="Last webhook since restart" value={at(v.lastHook)}/>
          </div>
          <p className="text-xs text-slate-400 mt-4 leading-5">Includes observed connections only. Earlier usage and missed events may be absent. Check LiveKit Cloud for billing totals.</p>
        </>}
      </section>
    </div>
  </>;
}
