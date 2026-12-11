'use client';

import {IdentityHeader} from '../IdentityHeader';
import {useEffect,useState,type FormEvent} from 'react';
import {getWallets} from '@wallet-standard/app';
async function post(path:string,data:object){
  const r=await fetch('/v1/auth/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  if(!r.ok)throw Error('Request rejected or verification unavailable.');
  return r.json();
}
import {organizationIdPattern} from '../organizationId';
export default function Registration(){
  const [organization,setOrganization]=useState('');
  useEffect(()=>{
    const candidate=new URLSearchParams(window.location.search).get('organization');
    if(candidate && organizationIdPattern.test(candidate))setOrganization(candidate);
  },[]);
  const [action,change]=useState('request'),[status,setStatus]=useState(''),[id,setId]=useState(''),
    [actor,setActor]=useState(''),[review,setReview]=useState(''),[busy,setBusy]=useState(false);
  async function prepare(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setBusy(true);setReview('');setId('');
    const f=new FormData(event.currentTarget);
    const data:Record<string,unknown>={action};
    f.forEach((v,k)=>{data[k]=k==='guardians'||k==='people'?String(v).trim().split(/\s+/):String(v);});
    try{const r=await post('registration/prepare',data);setId(r.operationId);setActor(r.wallet);setReview(JSON.stringify(r.review,null,2));setStatus('Review the verified roster before signing.');}
    catch{setStatus('Registration preparation rejected or chain verification unavailable.');}finally{setBusy(false);}
  }
  async function sign(){
    setBusy(true);
    try{
      const wallet=getWallets().get().find(w=>w.accounts.some(a=>a.address===actor && a.chains.includes('sui:testnet')) && 'sui:signAndExecuteTransaction' in w.features);
      const account=wallet?.accounts.find(a=>a.address===actor && a.chains.includes('sui:testnet'));
      if(!wallet || !account){setStatus('Connect the designated Testnet signer.');return;}
      const released=await post('operations/'+id,{release:true});
      const feature=wallet.features['sui:signAndExecuteTransaction'] as {signAndExecuteTransaction(a:object):Promise<{digest:string}>};
      setReview('');setStatus('Signature requested.');
      const result=await feature.signAndExecuteTransaction({account,chain:'sui:testnet',transaction:{toJSON:async()=>released.transaction}});
      await post('operations/'+id,{digest:result.digest});setStatus('Submitted. Awaiting verified effects.');
    }catch{setStatus('Signature interrupted or feedback unavailable. Check operation status before retrying.');}finally{setBusy(false);}
  }
  return <main className="page identity-page"><IdentityHeader/><div className="identity-panel"><h1>Synthetic Testnet registration</h1><p>Use fictional person commitments and guardian wallets. Keep identity records private.</p>
    <a href="/login">First-time controller? Generate an organization ID and sign in</a>
    <form onSubmit={prepare} onChange={()=>{setId('');setReview('');setStatus('');}}><fieldset disabled={busy}>
    <label>Registration step <select value={action} onChange={e=>change(e.target.value)}>
    <option value="request">Controller request</option><option value="registrar">Registrar approval</option>
    <option value="verifier">Independent verifier countersignature</option><option value="complete">Controller completion</option></select></label>
    <label>Organization UUIDv7 <input name="organization" value={organization} onChange={e=>setOrganization(e.target.value)} pattern={organizationIdPattern.source} required/></label>
    {action==='request'?<>{[['guardians','Three guardian addresses'],['people','Three fictional person commitments (hex)'],
    ['commitment','Organization commitment (hex)'],['guardianPolicy','Guardian policy digest (hex)'],['expiresMs','Expiry (Unix milliseconds)']].map(([key,label])=>
      <label key={key}>{label}<textarea name={key} required/></label>)}</>:<label>Registration request object ID <input name="requestId" required/></label>}
    <button>Prepare for review</button></fieldset></form>
    {review && <><pre>{review}</pre><button disabled={busy} onClick={sign}>Approve in wallet</button></>}
    {id && <button disabled={busy} onClick={async()=>{try{const r=await post('operations/'+id,{});
      setStatus(r.state+(r.checkpoint?' · checkpoint '+r.checkpoint+' · object '+r.objectId:''));}catch{setStatus('Status unavailable.');}}}>Check operation status</button>}
    <p role="status">{status}</p><a href="/organizations">Operation history</a></div></main>;
}
