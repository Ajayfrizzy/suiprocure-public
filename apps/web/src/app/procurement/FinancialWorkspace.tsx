'use client';
import {Amendments} from './Amendments';
import {useState} from 'react';
import {getWallets} from '@wallet-standard/app';

function sui(mist:string){
 const n=BigInt(mist),fraction=String(n%1000000000n).padStart(9,'0').replace(/0+$/,'');
 return (n/1000000000n).toLocaleString()+(fraction?'.'+fraction:'')+' SUI';
}
type Overview={principal:string;paid:string;locked:string;refunded:string;offered:boolean;funded:boolean;consented:boolean;closed:boolean;
 lots:string[];buyerRecipient?:string;supplierRecipient?:string;lines:{lineId:string;accepted:string;available:string;reserved:string;allocation:string;lineTotalMist:string}[];
 history:{id:string;stage:string;state:string;digest?:string;checkpoint?:string}[]};
async function post(path:string,input:object){
 const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
 if(!r.ok)throw Error(r.status===403?'Your wallet lacks the required financial grant.':r.status===503?'The Testnet escrow package is unavailable.':'The financial state changed or the request is unavailable.');
 return r.json();
}
export function FinancialWorkspace({org,side,award}:{org:string;side:string;award:string}){
 const [view,setView]=useState<Overview>(),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 const path='/v1/auth/procurement/'+org+'/'+side+'/finance/';
 async function run(stage:string,body:object={}){
   setBusy(true);setMessage('');
   try{
    if(stage!=='overview'){
     const op=await post(path+stage,{award,...body});
     if(op.state==='UNSIGNED'){
      const wallet=getWallets().get().find(w=>'sui:signAndExecuteTransaction' in w.features&&w.accounts.some(a=>a.address===op.wallet&&a.chains.includes('sui:testnet')));
      const account=wallet?.accounts.find(a=>a.address===op.wallet&&a.chains.includes('sui:testnet'));
      if(!wallet||!account)throw Error('Connect the authorized Testnet wallet to review this transaction.');
      const record='/v1/auth/operations/'+op.operationId;
      const release=await post(record,{release:true});
      const feature=wallet.features['sui:signAndExecuteTransaction'] as {signAndExecuteTransaction(i:object):Promise<{digest:string}>};
      try{const result=await feature.signAndExecuteTransaction({account,chain:'sui:testnet',transaction:{toJSON:async()=>release.transaction}});
       await post(record,{digest:result.digest});setMessage('Submitted. Checkpoint verification is pending.');}
      catch{setMessage('Submission feedback is uncertain. Check operation history before retrying.');}
     }else setMessage('Existing operation · '+op.state.toLowerCase().replaceAll('_',' '));
    }
    setView(await post(path+'overview',{award}));
   }catch(e){setMessage((e as Error).message);}finally{setBusy(false);}
 }
 return <section aria-label="Financial workspace"><h3>Agreement finances</h3>
 <button disabled={busy} onClick={()=>run('overview')}>{view?'Refresh balances':'View agreement balances'}</button><p role="status">{message}</p>
 {view&&<><dl>{[['Total funded principal',view.principal],['Locked in escrow',view.locked],['Released to supplier',view.paid],['Refunded to buyer',view.refunded]].map(([k,v])=><div key={k}><dt>{k}</dt><dd>{sui(v!)}</dd></div>)}</dl>
 <h4>Settlement by delivery line</h4><ul>{view.lines.map(l=><li key={l.lineId}>{l.lineId} · {l.accepted} finally accepted · {sui(l.available)} eligible · {sui(l.reserved)} attributable to contested quantities</li>)}</ul>
 {side==='supplier'&&!view.offered&&<form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void run('offer',{buyerRecipient:f.get('buyer'),supplierRecipient:f.get('supplier'),totals:view.lines.map((_,i)=>f.get('total'+i))});}}>
 <fieldset disabled={busy}><legend>Review settlement instructions</legend>
 <label>Buyer refund address<input name="buyer" required defaultValue={view.buyerRecipient}/></label>
 <label>Supplier payment address<input name="supplier" required defaultValue={view.supplierRecipient}/></label>
 {view.lines.map((l,i)=><label key={l.lineId}>{l.lineId} allocation in MIST<input name={'total'+i} defaultValue={l.lineTotalMist} pattern="[0-9]+" required/></label>)}
 <button>Propose settlement instructions</button></fieldset></form>}
 {view.offered&&<details><summary>Settlement instructions</summary><ul>{view.lines.map(l=><li key={l.lineId}>{l.lineId} · {sui(l.allocation)}</li>)}</ul><p>Buyer refund · {view.buyerRecipient}</p><p>Supplier payout · {view.supplierRecipient}</p></details>}
 {side==='buyer'&&view.offered&&!view.funded&&<button disabled={busy} onClick={()=>run('fund')}>Review funding of {sui(view.principal)}</button>}
 {view.funded&&!view.closed&&<>{side==='supplier'&&view.lots.map(l=><button key={l} disabled={busy} onClick={()=>run('payout',{lot:l})}>Review payout for shipment {l.slice(-8)}</button>)}
 {side==='supplier'&&!view.consented&&<button disabled={busy} onClick={()=>run('consent')}>Consent to unused agreement refund</button>}
 {side==='buyer'&&view.consented&&<button disabled={busy} onClick={()=>run('refund')}>Review buyer refund</button>}
 {side==='buyer'&&view.locked==='0'&&<button disabled={busy} onClick={()=>run('close')}>Close financial ledger</button>}</>}
 {view.funded&&<Amendments org={org} award={award} side={side} lines={view.lines.map(l=>l.lineId)}/>}
 <details><summary>Financial history and verification</summary><ol>{view.history.map(h=><li key={h.id}>{h.stage} · {h.state.toLowerCase().replaceAll('_',' ')} {h.checkpoint&&'· checkpoint '+h.checkpoint}<p>{h.digest}</p></li>)}</ol></details></>}</section>;
}
