import React, {useEffect,useState} from 'react';

const fmt=n=>n==null?'—':n.toLocaleString('en-US');
function offset(day,n){
  const d=new Date(day+'T12:00:00Z');
  d.setUTCDate(d.getUTCDate()+n);
  return d.toISOString().slice(0,10);
}
function Table({rows}){
  return <div className="overflow-auto max-h-80"><table className="w-full text-left text-xs whitespace-nowrap">
    <thead className="sticky top-0 bg-slate-900 text-slate-300"><tr>{rows[0].map(x=><th key={x} className="p-2">{x}</th>)}</tr></thead>
    <tbody>{rows.slice(1).map((row,i)=><tr key={i} className="border-b border-slate-700">{row.map((x,j)=><td key={j} className="p-2 tabular-nums">{fmt(x)}</td>)}</tr>)}</tbody>
  </table></div>
}
const button='rounded-lg bg-slate-800 px-3 py-2 text-xs border border-slate-600 hover:border-blue-400';
const field='bg-slate-900 border border-slate-600 text-sm rounded-lg px-2 py-1.5 text-white';
export default function Usage({api,paused,today,pct}){
  const [from,setFrom]=useState(today),[to,setTo]=useState(today);
  const [r,setReport]=useState(null),[msg,setMsg]=useState(''),[refresh,setRefresh]=useState(0);
  const [official,setOfficial]=useState('');
  const headers={'Content-Type':'application/json'};
  useEffect(()=>{
    let alive=true;
    setReport(null);
    async function load(){
      try{
        if(!from||!to||from>to) throw Error();
        const res=await api('/api/admin/usage?from='+from+'&to='+to,{headers});
        if(!res.ok) throw Error();
        const data=await res.json();
        if(alive){setReport(data);setMsg('');}
      }catch{if(alive)setMsg('Report unavailable. Check the date range and server connection.');}
    }
    load();
    const timer=paused?null:setInterval(()=>{if(!document.hidden)load()},60000);
    return ()=>{alive=false;clearInterval(timer);};
  },[from,to,api,paused,refresh]);
  async function save(){
    try{
      const res=await api('/api/admin/usage',{method:'POST',headers,body:JSON.stringify({date:to,units:Number(official)})});
      if(!res.ok)throw Error();
      setOfficial('');setRefresh(x=>x+1);
    }catch{setMsg('Could not record Google usage.');}
  }
  const c=r?.counts||{},hours=(r?.liveMs||0)/3600000;
  const rate=hours>=1?Math.round(r.units/hours):null;
  const cards=r?[
    ['Live now in range',r.live],['Completed',r.history.filter(x=>x.state==='ended').length],
    ['Failed',r.history.filter(x=>x.state==='failed').length],['Reconnecting',r.history.filter(x=>x.state==='reconnecting').length],
    ['Avg minutes',r.sessions?(hours*60/r.sessions).toFixed(1):null],['Unreserved',c.unreserved||0],
    ['StreamList seconds',Math.round((c.streamMs||0)/1000)],['Empty batch %',c.pages?Math.round((c.empty||0)*100/c.pages):null],['Active creators',r.active],['Unique creators',r.users],['Live sessions',r.sessions],
    ['Peak streams · est.',r.peak],['Stream hours',hours.toFixed(2)],['Est. units',r.units],['Units / hour',rate],
    ['Visible on device',c.displayed],['Queue skips',c.uiSkipped],['Priority visible',c.priorityShown],['UI batches',c.uiBatches],
    ['Recent msgs/s (active)',c.last60==null?null:+(c.last60/60).toFixed(2)],['Peak msgs/s (one session)',c.peakMps],
    ['Incoming',c.incoming||0],['Sent to YouTube',c.outgoing||0],['Send taps',c.sendTap||0],['Failed sends',c.sendFailed||0],
    ['History messages',c.history||0],['Empty batches',c.empty||0],['Chat batches',c.pages||0],['Duplicates',c.duplicates||0],
    ['Self echoes',c.echoes||0],['Super Chats',c.superChat||0],['Membership events',c.membership||0],
    ['Published → received · avg ms',c.delayed?Math.round(c.delayMs/c.delayed):null],
    ['Received → first visible · avg ms',c.drawSamples?Math.round(c.drawMs/c.drawSamples):null],
    ['Chat reservation · avg ms',c.reserveSamples?Math.round(c.reserveMs/c.reserveSamples):null],['Reconnects',c.reconnect||0],
    ['StreamList mode · recent',c.recentStream||0],['Polling mode · recent',c.recentPoll||0],
    ['Avg normal stream · sec',c.streamEnds?(c.streamMs/1000/c.streamEnds).toFixed(1):null],
    ['Eligible public names',c.subEligible],['Malformed subscriber rows',c.subFetched==null?null:c.subFetched-(c.subEligible||0)-(c.subOld||0)],
    ['Public subscriber rows',c.subFetched],['Outside time window',c.subOld],['Duplicate names by ID',c.subRepeat],['Added to bell',c.subAdded],
    ['Full pages (50)',c.subFull],['Name checks denied',c.subDenied],['Name reservations unavailable',c.subOffline],
    ['StreamList completions',c.streamEnds],['Planned wait · total sec',c.streamWaitMs==null?null:Math.round(c.streamWaitMs/1000)],
    ['Short streams',c.fallbackShort||0],['HTTP fallbacks',c.fallbackHttp||0],['Network fallbacks',c.fallbackNetwork||0],
    ['Quota errors',c.quotaError||0],['Budget blocks',c.limited||0],['Network errors',c.networkError||0],
    ['1k × 2h · est. units',rate==null?null:rate*2000]
  ]:[];
  const methods=[['API method','Requests','Errors','Retries','Avg ms','P99 ≤ ms','Est. units'],
    ...(r?.calls||[]).map(v=>[v.method,v.requests,v.errors,v.retry,v.avgMs,v.p99UpperMs,v.units])];
  const sessions=[['Pacific day','Session','State','Last report UTC','Minutes','Received','Visible','Queue skips','Peak msgs/s','Sent','Est. units','Reconnects','Resolution','Avg FPS','Avg kbps','Drops'],
    ...(r?.history||[]).slice().sort((a,b)=>b.at-a.at).map(v=>[v.day,v.id,v.state,new Date(v.at).toISOString(),(v.liveMs/60000).toFixed(1),v.incoming,v.displayed,v.skipped,v.peakMps,v.outgoing,v.units,v.reconnect,v.resolution,v.fps,v.kbps,v.dropped])];
  const days=[['Pacific day','Reserved','App estimate','Google · manual','Google − reserved','Google − app','Recorded UTC']];
  if(r) for(let d=r.to;d>=r.from;d=offset(d,-1)){
    const o=r.official.find(x=>x.day===d),v=r.reserved.find(x=>x.day===d)?.units;
    days.push([d,v,r.daily[d],o?.units,o&&v!=null?o.units-v:null,o&&r.daily[d]!=null?o.units-r.daily[d]:null,o?new Date(Number(o.observed)).toISOString():null]);
  }
  function download(){
    const rows=[['UniqueStream','From',from,'To',to],...cards,[],...days,[],...methods,[],...sessions];
    const csv=rows.map(row=>row.map(v=>'"'+(typeof v==='string'&&/^\s*[=+@-]/.test(v)?"'"+v:String(v??'')).replaceAll('"','""')+'"').join(',')).join('\r\n');
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));a.download='UniqueStream-'+from+'-'+to+'.csv';
    a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  }
  return <section id="usage" className="glass-card rounded-2xl p-4 space-y-4 text-sm">
    <div className="flex items-center justify-between flex-wrap gap-3">
      <h2 className="text-lg font-bold">YouTube activity</h2>
      <div className="flex gap-2 flex-wrap print:hidden">{[1,2,7,14,30].map(n=>
        <button className={button} key={n} onClick={()=>{setFrom(offset(today,1-n));setTo(n===2?offset(today,-1):today);setOfficial('')}}>{n===1?'Today':n===2?'Yesterday':n+' days'}</button>)}</div>
    </div>
    <div className="flex flex-wrap items-center gap-2 print:hidden">
      <input aria-label="From" className={field} type="date" min={offset(today,-29)} max={today} value={from} onChange={e=>setFrom(e.target.value)}/>
      to <input aria-label="Through" className={field} type="date" min={from} max={today} value={to} onChange={e=>{setTo(e.target.value);setOfficial('')}}/>
      <button className={button} onClick={()=>setRefresh(x=>x+1)}>Refresh</button>
      {r&&<><button className={button} onClick={download}>Export CSV</button><button className={button} onClick={()=>window.print()}>Print / PDF</button></>}
    </div>
    {msg&&<p role="alert" className="text-amber-300">{msg}</p>}
    {r&&<>
      <p className="text-xs text-slate-300">{from} – {to} · Pacific time · Updated clients only. Empty reports mean no telemetry. Mode counts reflect the latest attempt per active session reporting in 90 seconds. Live counts expire after 150 seconds without a heartbeat.</p>
      {pct>=70&&<p className="text-amber-300">Today’s reserved budget is {pct}%. {pct>=98?'Only live status and transitions remain available.':pct>=95?'New broadcasts and thumbnails are limited.':pct>=80?'Statistics may pause to preserve chat.':'Review Google usage.'}</p>}
      {(c.fallbackShort||0)+(c.fallbackNetwork||0)+(c.fallbackHttp||0)>=3&&<p className="text-amber-300">Repeated StreamList fallbacks. Review network and HTTP errors.</p>}
      {c.duplicates>10&&<p className="text-amber-300">Repeated chat IDs detected. Check recovery cursors and overlapping sessions.</p>}
      {days.slice(1).some(x=>x[4]!=null && Math.abs(x[4])>Math.max(50,x[3]*0.03))&&<p className="text-amber-300">Google and reservation totals differ. Compare the same time window and check older clients.</p>}
      {c.empty>c.pages*0.8&&<p className="text-amber-300">Over 80% of chat batches are empty. Check polling intervals.</p>}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">{cards.map(([k,v])=><div key={k} className="rounded-xl bg-slate-800 p-3"><div className="text-xs text-slate-300">{k}</div><b className="text-lg tabular-nums">{fmt(v)}</b></div>)}</div>
      {hours<1&&<p className="text-amber-300">Hourly rate and forecast need at least one recorded stream hour.</p>}
      <h3 className="font-semibold">Daily reconciliation</h3>
      <Table rows={days}/>
      <div className="flex gap-2 flex-wrap items-center print:hidden">
        <label>Google Cloud units for {to} <input className={field} type="number" min="0" value={official} onChange={e=>setOfficial(e.target.value)}/></label>
        <button className={button} disabled={!official} onClick={save}>Record observation</button>
      </div>
      <p className="text-xs text-slate-300">Reservations and estimates overlap. Do not add them together. Manual observations do not change the budget. Compare identical Pacific day windows. Attempts include failed calls. The forecast assumes the same mix of activity.</p>
      <h3 className="font-semibold">API attempts · estimated costs</h3>
      {r.calls.map(x=><div className="flex items-center gap-2 text-xs" key={x.method}><span className="w-48 truncate">{x.method}</span>
        <div className="flex-1 bg-slate-800 rounded h-2"><div className="bg-blue-500 h-2 rounded" style={{width:(100*x.units/Math.max(1,r.units))+'%'}}/></div><span>{fmt(x.units)}</span></div>)}
      <Table rows={methods}/>
      <h3 className="font-semibold">Sessions · daily snapshots</h3>
      <p className="text-xs text-slate-300">Recent rate sums 60-second device windows reported within 90 seconds. Peaks include delivery bursts. Visible counts first draw across surfaces. Off-screen rows may never appear. Older clients lack these counters.</p>
      <Table rows={sessions}/>
      <p className="text-xs text-slate-300">Setup includes calls outside active broadcasts. Incoming excludes initial history, duplicates and sender echoes. Sent counts API messages, including split replies. P99 is a histogram upper bound.</p>
    </>}
  </section>
}
