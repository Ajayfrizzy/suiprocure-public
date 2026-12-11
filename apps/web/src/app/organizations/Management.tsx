'use client';
import {useEffect,useState,type FormEvent} from 'react';
import {getWallets} from '@wallet-standard/app';

export function Management({organization,generation}:{organization:string;generation:string}) {
  const [action,setAction] = useState('invite');
  const [status,setStatus] = useState('');
  const [busy,setBusy] = useState(false);
  const [operation,setOperation] = useState('');
  useEffect(()=>{setOperation(sessionStorage.getItem('management:'+organization) ?? '');},[organization]);
  async function record(id:string,body:object) {
    const reply = await fetch('/v1/auth/operations/'+id,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    if (!reply.ok) throw new Error('Operation update unavailable');
    return reply.json();
  }
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values:Record<string,string> = {};
    new FormData(event.currentTarget).forEach((value,key)=>{values[key]=String(value);});
    if(values.expiry)values.expiresMs=String(Date.parse(values.expiry));
    setBusy(true);
    setStatus('Checking current authority…');
    let preparedId:string|undefined;
    try {
      if(action==='inspect_ratification'){
        const response=await fetch('/v1/auth/organizations/'+encodeURIComponent(organization)+'/ratification-limit',{
          method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({awardId:values.awardId,nonce:values.nonce})});
        if(!response.ok)throw Error('Limit unavailable');
        const limit=await response.json();
        setStatus(limit.state==='ABSENT'?'No limit recorded at checkpoint '+limit.checkpoint:
          limit.state+' · '+limit.limitMist+' MIST · expires '+new Date(Number(limit.expiresMs)).toLocaleString()+' · checkpoint '+limit.checkpoint);
        return;
      }
      const reply = await fetch('/v1/auth/organizations/'+encodeURIComponent(organization)+'/prepare',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({...values,role:values.role ? Number(values.role):undefined,action,generation}),
      });
      if (!reply.ok) {
        setStatus(reply.status===503?'Chain reader unavailable.':reply.status===409?'Authority changed. Review the organization again.':'Request rejected or expired.');
        return;
      }
      const prepared = await reply.json();
      preparedId = prepared.operationId;
      setOperation(prepared.operationId);
      sessionStorage.setItem('management:'+organization,prepared.operationId);
      const wallet = getWallets().get().find(candidate =>
        candidate.accounts.some(account=>account.address===prepared.wallet && account.chains.includes('sui:testnet')) &&
        'sui:signAndExecuteTransaction' in candidate.features);
      const account = wallet?.accounts.find(item=>item.address===prepared.wallet && item.chains.includes('sui:testnet'));
      if (!wallet || !account) {setStatus('Connect the signed-in wallet on Sui Testnet.');return;}
      const feature = wallet.features['sui:signAndExecuteTransaction'] as {
        signAndExecuteTransaction(input:{account:typeof account;chain:string;transaction:{toJSON:()=>Promise<string>}}):Promise<{digest:string}>
      };
      const released=await record(prepared.operationId,{release:true});
      if (!wallet.accounts.some(item=>item.address===prepared.wallet && item.chains.includes('sui:testnet'))) {
        setStatus('Wallet account changed. Review the organization again.'); return;
      }
      setStatus('Signature requested. Review the operation in your wallet.');
      const result = await feature.signAndExecuteTransaction({account,chain:'sui:testnet',
        transaction:{toJSON:async()=>released.transaction}});
      await record(prepared.operationId,{digest:result.digest});
      setStatus('Submitted · '+result.digest+' · Awaiting verified finality.');
    } catch(error) {
      if (preparedId && typeof error==='object' && error!==null && 'code' in error && error.code===4001)
        await record(preparedId,{canceled:true}).catch(()=>undefined);
      setStatus(typeof error==='object' && error!==null && 'code' in error && error.code===4001 ?
        'Signature canceled.' : 'Outcome unknown. Check your wallet before retrying.');
    } finally {setBusy(false);}
  }
  return <form onSubmit={submit}><fieldset disabled={busy}><legend>Manage organization</legend>
    <label>Operation <select value={action} onChange={event=>{setAction(event.target.value);setStatus('');}}>
      <option value="invite">Invite or delegate</option><option value="accept">Accept invitation</option>
      <option value="revoke">Revoke grant</option><option value="propose_rotation">Propose signer rotation</option>
      <option value="inspect_ratification">Inspect award approval limit</option><option value="authorize_ratification">Set award approval limit</option><option value="revoke_ratification">Revoke award approval limit</option>
      <option value="accept_rotation">Accept signer rotation</option></select></label>
    {(action==='invite'||action==='propose_rotation') && <label>Wallet address <input name="wallet" required/></label>}
    {(action==='accept'||action==='revoke') && <label>Grant nonce <input name="nonce" required/></label>}
    {action.endsWith('_ratification') && <><label>Award ID<input name="awardId" required/></label>
    <label>Approver grant number<input name="nonce" inputMode="numeric" required/></label>
    {action==='authorize_ratification' && <><label>Maximum commercial amount (MIST)<input name="limitMist" pattern="[1-9][0-9]*" required/></label>
    <label>Limit expiry (local time)<input name="expiry" type="datetime-local" required/></label></>}</>}
    {action==='invite' && <><label>Role <select name="role">{['Organization administrator','Buyer approver','Supplier approver',
      'Carrier agent','Receiving officer','Inspector','Arbitrator','Auditor'].map((role,index)=>
      <option key={role} value={index+1}>{role}</option>)}</select></label>
      <label>Scope object ID <input name="scope" required/></label><label>Permission bits <input name="permissions" required/></label>
      <label>Funding limit (MIST) <input name="limitMist" defaultValue="0" required/></label>
      <label>Expiry (Unix milliseconds) <input name="expiresMs" required/></label></>}
    <button>{action==='inspect_ratification'?'Check current limit':'Review in wallet'}</button></fieldset>{operation && <button type="button" onClick={async()=>{
      try {const result=await record(operation,{});setStatus(result.state.replaceAll('_',' ') + (result.checkpoint?' · Checkpoint '+result.checkpoint:''));}
      catch {setStatus('Verification status unavailable.');}
    }}>Check operation status</button>}<p role="status">{status}</p></form>;
}
