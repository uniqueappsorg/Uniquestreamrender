import Claims from './Claims';
import Payment from './Payment';
const presets=['General','Domain','Server','Neon','TalkRoom','Google Play','Firebase','Storage','Bandwidth','Monitoring','Development','Maintenance','Support','Other'];
const labels={Domain:'Website domain',Server:'Render server',Neon:'Neon database',TalkRoom:'TalkRoom · LiveKit','Google Play':'Google Play registration'};
import React,{useState,useEffect} from 'react';
const money=n=>(n/100).toLocaleString('en-IN',{style:'currency',currency:'INR'});
const types={goal:'Goal',donation:'Donation',expense:'Expense',settings:'Payment settings'};
const fresh=type=>({type,id:type==='settings'?undefined:crypto.randomUUID(),name:type==='settings'?'UPI':'',category:'General',
 date:new Date().toLocaleDateString('sv-SE'),rupees:type==='settings'?'0':'',note:'',published:false,verified:false,consent:false,archived:false});
export default function Funding({api}){
 const [data,setData]=useState(null),[draft,setDraft]=useState(null),[busy,setBusy]=useState(false);
 const [custom,setCustom]=useState(false);
 const [date,choose]=useState('');
 const [msg,message]=useState(''),[month,setMonth]=useState(''),[search,filter]=useState('');
 const endpoint='/api/admin/funding';
 async function load(){
   try{
    const r=await api(endpoint);
    if(!r.ok)throw Error();
    setData(await r.json());
   }catch{message('Could not load records. Check your connection.')}
 }
 useEffect(()=>{load()},[api]);
 useEffect(()=>{
   if(!draft)return;
   const warn=e=>{e.preventDefault();e.returnValue=true};
   window.addEventListener('beforeunload',warn);
   return ()=>window.removeEventListener('beforeunload',warn);
 },[draft]);
 const patch=(key,value)=>setDraft(old=>({...old,[key]:value}));
 async function save(e){
   e.preventDefault();
   if(busy)return;
   setBusy(true);
   try{
    const r=await api(endpoint,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({...draft,amount:Math.round(Number(draft.rupees)*100)})});
    if(!r.ok){message((await r.json()).error||'Save failed');return}
    setDraft(null);message('Record saved');await load();
   }catch{message('Could not confirm save. Reload records before retrying.')}
   finally{setBusy(false)}
 }
 if(!data)return <button onClick={load}>{msg||'Loading ledger…'}</button>;
 const claimed=draft?.id?.startsWith('claim-');
 const edit=x=>{setCustom(false);message('');setDraft({...x,rupees:x.amount/100})};
 const rows=data.rows.filter(x=>x.date.startsWith(date||month)&&[x.name,x.category,x.type,x.date].join(' ').toLowerCase().includes(search.toLowerCase())).sort((a,b)=>b.date.localeCompare(a.date));
 const visible=x=>x.published&&!x.archived&&(x.type!=='donation'||x.verified);
 const total=type=>data.rows.reduce((n,x)=>n+(visible(x)&&type===x.type?x.amount:0),0);
 function download(){
   const lines=[['Date','Category','Type','Title','INR','Published'],...rows.filter(x=>x.type!=='settings').map(x=>[x.date,x.category,x.type,x.name,x.amount/100,visible(x)])];
   const csv=lines.map(row=>row.map(x=>'"'+String(x).replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"').join(',')).join('\r\n');
   const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));a.download='Funding.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
 }
 return <div className="ledger space-y-4">
 <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
 {Object.entries({Target:total('goal'),Received:total('donation'),Spent:total('expense'),Balance:total('donation')-total('expense')}).map(([k,v])=><div key={k} className="glass-card p-4 rounded-2xl">{k}<strong className="block text-lg">{money(v)}</strong></div>)}</div>
 <p className="text-sm" role="status">{data.claimProtection?'Turnstile keys configured · 3 per IP / hour · 5 per browser / day':'New submissions paused. Set TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY on Render.'} Pending requests expire after 30 days, rejected requests after 7 days.</p>
 {!draft&&<Claims api={api} load={load} ledger={data.rows} categories={[...new Set([...presets,...data.rows.map(x=>x.category)])]}/>}
 <section className="glass-card p-5 rounded-2xl space-y-4">
 <h2 className="font-bold">Funding ledger · published totals</h2>
 {!draft&&<details><summary>Plan a goal · editable estimates</summary>
 <p>Choose a template, check the current price and publish only the goals you need. Use one goal per category.</p>
 <div className="flex flex-wrap gap-2">{[['Domain',3000,'First year'],['Server',2100,'Three months at ₹700 per month'],['Google Play',2500,'One-time developer registration'],['Neon',1600,'One month if the free allowance is exceeded'],['TalkRoom',5000,'One month of LiveKit if the free allowance is exceeded']].map(([name,rupees,note])=><button key={name} disabled={data.rows.some(x=>x.type==='goal'&&!x.archived&&x.category===name)} onClick={()=>{setCustom(false);setDraft({...fresh('goal'),name,rupees,note,category:name})}}>{name} · ₹{rupees}</button>)}</div></details>}
 <p role="status">{msg}</p>
 {!draft?<div className="ledgerActions">{Object.entries(types).map(([k,title])=><button key={k} onClick={()=>{
 const settings=k==='settings'&&data.rows.find(x=>x.type===k);
 if(settings)edit(settings);else{message('');setCustom(false);setDraft(fresh(k))}
 }}>{k==='settings'?title:'+ '+title}</button>)}</div>:
 <form id="ledger-editor" className="grid gap-4 md:grid-cols-2" onSubmit={save}>
 <strong className="md:col-span-2">{types[draft.type]} · {draft.rev?'Edit':'New entry'}</strong>
 {draft.type!=='settings'&&<>
 <div><label>Category<select value={custom?'':draft.category} onChange={e=>{
   const category=e.target.value;
   setCustom(!category);
   const auto=draft.type!=='donation'&&(!draft.name||draft.name===(labels[draft.category]||draft.category));
   setDraft({...draft,category,name:auto?(labels[category]||category):draft.name});
 }}>
 {[...new Set([...presets,...data.rows.map(x=>x.category)])].map(c=><option key={c} value={c}>{labels[c]||c}</option>)}
 <option value="">+ Custom category</option></select></label>
 {custom&&<input aria-label="Custom category" required placeholder="Category name" maxLength={64} value={draft.category} onChange={e=>patch('category',e.target.value)}/>}</div>
 <label>{draft.type==='donation'?'Supporter name or Anonymous':'Title'}<input required maxLength={90} placeholder={draft.type==='donation'?'Anonymous':'Choose a category or enter a title'} disabled={claimed} value={draft.name} onChange={e=>patch('name',e.target.value)}/></label>
 <label>Amount in INR<input type="number" min=".01" step=".01" max="100000000" required inputMode="decimal" placeholder="0.00" disabled={claimed} value={draft.rupees} onChange={e=>patch('rupees',e.target.value)}/></label>
 <label>Date<input type="date" required disabled={claimed} value={draft.date} onChange={e=>patch('date',e.target.value)}/></label>
 </>}
 {draft.type==='settings'?<Payment {...{draft,patch,busy,setBusy,message}}/>:<label>{draft.type==='goal'?'Public purpose':'Private reference · no bank details'}<input maxLength={500} value={draft.note} onChange={e=>patch('note',e.target.value)}/></label>}
 {draft.type==='donation'&&<>
 <label><input type="checkbox" disabled={claimed} checked={draft.verified} onChange={e=>patch('verified',e.target.checked)}/> Payment verified</label>
 <label><input type="checkbox" disabled={claimed} checked={draft.consent} onChange={e=>patch('consent',e.target.checked)}/> Permission to publish donor name with amount</label></>}
 <label><input type="checkbox" checked={draft.published} onChange={e=>patch('published',e.target.checked)}/> Publish on website {draft.type==='donation'&&'after verification (amount and date visible)'}</label>
 {draft.rev&&<label><input type="checkbox" checked={draft.archived} onChange={e=>patch('archived',e.target.checked)}/> Archive and hide</label>}
 <div className="flex gap-2"><button disabled={busy} type="button" onClick={()=>setDraft(null)}>Cancel</button><button disabled={busy} type="submit">{busy?'Saving…':'Save record'}</button></div></form>}
 </section>
 <section className="glass-card p-4 rounded-2xl space-y-3"><div className="flex flex-wrap gap-2">
 <input aria-label="Filter month" type="month" value={month} onChange={e=>{choose('');setMonth(e.target.value)}}/>
 <input type="date" aria-label="Calendar day" value={date} onChange={e=>{choose(e.target.value);setMonth(e.target.value.slice(0,7))}}/>
 <input aria-label="Search ledger" placeholder="Search or YYYY-MM-DD" value={search} onChange={e=>filter(e.target.value)}/>
 <button onClick={download}>Export CSV</button><button onClick={load}>Refresh</button></div>
 <p>Published in selection · Received {money(rows.filter(x=>visible(x)&&x.type==='donation').reduce((n,x)=>n+x.amount,0))} · Spent {money(rows.filter(x=>visible(x)&&x.type==='expense').reduce((n,x)=>n+x.amount,0))}</p>
 <div className="max-h-96 overflow-auto">{!rows.length&&'No matching records.'}{rows.map(x=><div key={x.id} className="flex flex-wrap items-center gap-3 border-b border-slate-700 py-3">
 <span className="grow">{x.name} · {x.category}<small className="block">{x.date} · {types[x.type]} · {x.archived?'Archived':visible(x)?'Public':'Draft'}</small></span>
 {x.type!=='settings'&&money(x.amount)}<button disabled={!!draft} onClick={()=>{edit(x);window.scrollTo(0,0)}}>Edit</button></div>)}</div>
 <details><summary>Recent saves</summary>{data.history.map(h=><p key={h.id+h.rev}>{new Date(Number(h.changed)).toLocaleString()} · {data.rows.find(x=>x.id===h.id)?.name} · v{h.rev}</p>)}</details>
 </section></div>
}
