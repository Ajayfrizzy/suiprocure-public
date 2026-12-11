'use client';

import {IdentityHeader} from '../IdentityHeader';

import {useState, type FormEvent} from 'react';

import {OperationHistory} from './OperationHistory';
import {Management} from './Management';

export default function Organizations() {
  const [organization, setOrganization] = useState('');
  const [status, setStatus] = useState('');
  const [generation,setGeneration] = useState('');
  const [busy, setBusy] = useState(false);
  const [members,setMembers] = useState<{wallet:string;role:string;status:string}[]>([]);
  const [contact,setContact]=useState<{channel:string;email:string|null}>();
  const [owner,setOwner]=useState(false);
  async function saveContact(event:FormEvent){
    event.preventDefault();
    if(!contact)return;
    setBusy(true);
    try{
      const response=await fetch('/v1/auth/organizations/'+encodeURIComponent(organization)+'/contact-preference',{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(contact.channel==='email'?contact:{channel:'workspace'})});
      setStatus(response.ok?'Contact preference saved.':'Unable to save the contact preference. Reopen the organization to check access.');
    }catch{setStatus('Connection interrupted. Reopen the organization to check the saved preference.');}
    finally{setBusy(false);}
  }
  async function open(event:FormEvent) {
    event.preventDefault();
    setBusy(true);
    setContact(undefined);setOwner(false);setGeneration('');
    setMembers([]);
    setStatus('Checking finalized membership…');
    try {
      const response = await fetch('/v1/auth/organizations/'+encodeURIComponent(organization),{method:'POST'});
      if (response.status === 401) setStatus('Sign in with your wallet.');
      else if (response.status === 403) setStatus('Access denied for this wallet.');
      else if (response.status === 503) setStatus('Finalized authority is unavailable. Access is pending verification.');
      else if (response.ok) {
        const result = await response.json();
        setStatus(result.state === 'ACTION_AVAILABLE' ? [result.rotation ? 'Signer rotation awaiting your acceptance.' : '',
          ...result.invitations.map((item:{nonce:string;role:string})=>'Invitation '+item.nonce+' · '+item.role)].filter(Boolean).join(' · ') :
          result.role+' · Confirmed at checkpoint '+result.checkpoint);
        setContact(result.contactPreference);setOwner(result.role==='ORG_OWNER');setGeneration(result.generation);
        setMembers(result.members ?? []);
      } else setStatus('Unable to open this organization.');
    } catch { setStatus('Connection interrupted. Try again.'); }
    finally { setBusy(false); }
  }
  return <main className="page identity-page"><IdentityHeader/><div className="identity-panel"><h1>Organization membership</h1><form onSubmit={open}>
    <label>Organization ID <input required disabled={busy} value={organization} onChange={event=>{
      setContact(undefined);setOwner(false);setGeneration('');setOrganization(event.target.value);setMembers([]);setStatus('');
    }}/></label><button disabled={busy}>Open organization</button></form><p role="status">{status}</p>
    {contact && <section><h2>Contact preference</h2>{owner?<form onSubmit={saveContact}><fieldset disabled={busy}><legend>Preferred contact method</legend>
      <label>Channel<select value={contact.channel} onChange={e=>setContact({channel:e.target.value,email:null})}>
      <option value="workspace">Procurement workspace</option><option value="email">Email</option></select></label>
      {contact.channel==='email'&&<label>Business email<input type="email" required maxLength={254} value={contact.email??''}
        onChange={e=>setContact({...contact,email:e.target.value})}/></label>}
      <button>Save contact preference</button></fieldset></form>:<p>{contact.channel==='email'?contact.email:'Procurement workspace'}</p>}</section>}
    {members.length > 0 && <ul>{members.map((member,index)=><li key={index}>{member.wallet} · {member.role} · {member.status}</li>)}</ul>}
    {generation && <Management organization={organization} generation={generation}/>}
    <a href="/registration">Register a synthetic Testnet organization</a><OperationHistory/><a href="/login">Wallet sign-in</a></div></main>;
}
