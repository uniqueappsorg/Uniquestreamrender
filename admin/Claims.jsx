import React,{useEffect,useState} from 'react';

const stamp=ms=>new Date(ms).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})+' IST';
export default function Claims({api,load,categories,ledger}){
 const [items,setItems]=useState([]),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const [tab,setTab]=useState('pending'),[selected,setSelected]=useState(''),[category,setCategory]=useState('General');
 const [matched,setMatched]=useState(false);
 async function refresh(){
   try{
     const r=await api('/api/admin/claims');
     if(!r.ok)throw Error();
     setItems(await r.json());
   }catch{setNotice('Could not refresh requests. Try again.')}
 }
 useEffect(()=>{refresh()},[api]);
 function open(id){setSelected(id);setMatched(false);setCategory('General');setNotice('')}
 async function decide(id,decision){
   if(busy||!confirm(decision==='approve'?'Publish this bank-verified contribution once?':'Reject this request without adding a donation?'))return;
   setBusy(true);
   try{
     const result=await api('/api/admin/claims',{method:'POST',headers:{'Content-Type':'application/json'},
       body:JSON.stringify({id,decision,category,matched})});
     open('');
     setNotice(result.ok?(decision==='approve'?'Verified contribution added.':'Request rejected.'):
       result.status===409?'Already reviewed. Check history.':'Could not save. Refresh to confirm.');
   }catch{setNotice('Connection interrupted. Refresh to check the decision.')}
   finally{await Promise.all([refresh(),load()]);setBusy(false)}
 }
 const rows=items.filter(x=>x.status===tab);
 return <section className="glass-card p-4 rounded-2xl space-y-3 claims">
  <div className="flex flex-wrap justify-between gap-3 items-center"><h2 className="font-bold">Payment verification</h2>
  <button disabled={busy} onClick={()=>{open('');refresh()}}>Refresh requests</button></div>
  <p>Match the credit in your bank history. The last six digits alone do not prove who paid. Check for manual entries before approving.</p>
  <div className="flex flex-wrap gap-2">{['pending','approved','rejected'].map(t=><button key={t} disabled={busy} aria-pressed={tab===t}
   onClick={()=>{setTab(t);open('')}}>{t} · {items.filter(x=>x.status===t).length}</button>)}</div>
  <p role="status">{notice}</p>
  {!rows.length&&<p>No {tab} requests in this view.</p>}
  {rows.map(x=><div key={x.id} className="claimRow">
   <strong>{x.name||'Anonymous'} · ₹{(x.amount/100).toFixed(2)}</strong>
   <p>{x.date} · UTR ending {x.reference} · Receipt {x.id.slice(6,14)}</p>
   <p>{x.withdrawn?'Name permission withdrawn '+stamp(x.withdrawn):x.consent?'Name display permitted':'Anonymous only'}</p>
   <details><summary>Consent record</summary>
   <p>Received {stamp(x.submitted)} · {x.policy}</p>
   <p>18+ confirmed · Support terms and refund policy accepted · Name permission at submission {x.consent?'yes':'no'}</p>
   {x.reviewed&&<p>Reviewed {stamp(x.reviewed)}</p>}</details>
   {tab==='pending'&&(selected!==x.id?<button disabled={busy} onClick={()=>open(x.id)}>Review</button>:
   <div className="space-y-3">
    {ledger.some(d=>d.type==='donation'&&d.amount===x.amount&&d.date===x.date)&&<p className="text-amber-300">A donation with this date and amount exists. Check for a duplicate.</p>}
    <label>Category<select value={category} onChange={e=>setCategory(e.target.value)}>{categories.map(c=><option key={c}>{c}</option>)}</select></label>
    <label className="block"><input type="checkbox" checked={matched} onChange={e=>setMatched(e.target.checked)}/> I verified the credit, amount, date and reference and checked for duplicates.</label>
    <div className="flex flex-wrap gap-2"><button disabled={busy||!matched} onClick={()=>decide(x.id,'approve')}>Approve &amp; publish</button>
    <button disabled={busy} onClick={()=>decide(x.id,'reject')}>Reject</button></div>
   </div>)}
  </div>)}
  {items.length===200&&<p>Showing 200 records, pending first. Refresh after reviewing.</p>}
 </section>
}
