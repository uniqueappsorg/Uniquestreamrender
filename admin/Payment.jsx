import React from 'react';
import jsQR from 'jsqr';
import {validUpi,payment} from '../payment';

export default function Payment({draft,patch,busy,setBusy,message}){
 const {qr}=React.useMemo(()=>payment(draft.note),[draft.note]);
 async function scan(e){
   const file=e.target.files[0];
   if(!file)return;
   e.target.value='';
   setBusy(true);message('Reading payment QR…');
   let bitmap;
   try{
     if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>5*1024*1024)throw Error('Choose a PNG, JPG or WebP up to 5 MB.');
     bitmap=await createImageBitmap(file);
     const scale=Math.min(1,1500/Math.max(bitmap.width,bitmap.height));
     const canvas=document.createElement('canvas');
     const w=canvas.width=Math.round(bitmap.width*scale),h=canvas.height=Math.round(bitmap.height*scale);
     const ctx=canvas.getContext('2d');
     ctx.fillStyle='white';ctx.fillRect(0,0,w,h);ctx.drawImage(bitmap,0,0,w,h);
     const result=jsQR(ctx.getImageData(0,0,w,h).data,w,h);
     if(!result||!/^upi:\/\/pay\?/i.test(result.data))throw Error('Use a clear UPI payment QR or enter the ID manually.');
     const query=new URL(result.data).searchParams;
     const id=query.get('pa');
     if(query.getAll('pa').length!==1||!validUpi(id))throw Error('Invalid payment address. Check the QR.');
     if(draft.note&&draft.note!==id&&!confirm('Replace '+draft.note+' with '+id+'?')){message('Address unchanged');return}
     patch('note',id);message('UPI ID imported. Verify the address and scan the preview before publishing.');
   }catch(error){message(error.message)}
   finally{bitmap?.close();setBusy(false)}
 }
 return <div className="payGrid md:col-span-2">
  <div><label>Import Google Pay / UPI QR<input disabled={busy} type="file" accept="image/png,image/jpeg,image/webp" onChange={scan}/></label>
  <p>PNG, JPG or WebP · up to 5 MB. Only the payment address is imported. Your photo and any fixed amount stay off the website.</p>
  <label>Public UPI ID<input required={draft.published&&!draft.archived} disabled={busy} maxLength={128} placeholder="name@bank" value={draft.note} onChange={e=>patch('note',e.target.value.trim())}/></label></div>
  <div className="qrPreview">{qr?<><img onLoad={e=>{if(window.innerWidth<1024)e.currentTarget.scrollIntoView({block:"center"})}} alt="Payment QR preview" src={qr}/><strong>{draft.note}</strong><button type="button" onClick={()=>patch('note','')}>Clear UPI &amp; QR</button></>:<p>Enter a valid UPI ID to preview your QR.</p>}</div>
 </div>
}
