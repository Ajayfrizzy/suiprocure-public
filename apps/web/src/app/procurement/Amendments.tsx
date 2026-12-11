'use client';
import {useState} from 'react';
import {getWallets} from '@wallet-standard/app';

type Terms={version:string;allocated:string[];remaining:string[];totals:string[];specification:string;deposit:string;refund:string;expires:string};
type RecordRow={lineIds:string[];id:string;stage:string;version:number;commitment:string;terms:Terms;checkpoint:string;reference:object};
type Prepared={operationId:string;wallet:string;state:string;terms:Terms;commitment:string};
async function post(path:string,body:object){
 const res=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 if(!res.ok)throw Error(res.status===403?'Your current grant does not authorize the amendment.':'Refresh the amendment history and check the quantities and expiry.');
 return res.json();
}
export function Amendments({org,award,side,lines}:{org:string;award:string;side:string;lines:string[]}){
 const [rows,setRows]=useState<RecordRow[]>(),[op,setOp]=useState<Prepared>(),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const path='/v1/auth/procurement/'+org+'/delivery/amendments/'+side+'/';
 const version=Math.max(1,...(rows??[]).filter(r=>r.stage==='activate').map(r=>r.version))+1;
 async function run(action:()=>Promise<void>){
  setBusy(true);try{await action();}catch(e){setMessage((e as Error).message);}finally{setBusy(false);}
 }
 async function prepare(stage:string,input:object){
  setOp(undefined);
  const result:Prepared=await post(path+stage,{award,version,...input});
  if(result.state==='UNSIGNED')setOp(result);else setMessage('Operation status · '+result.state);
 }
 function review(t:Terms){return <><ul>{(lines.length?lines:rows?.[0]?.lineIds??[]).map((l,i)=><li key={l}>{l} · {t.allocated[i]} already dispatched · {t.remaining[i]} prospective units for {t.totals[i]} MIST</li>)}</ul>
  <p>Buyer deposit {t.deposit} MIST · refund to the agreed buyer recipient {t.refund} MIST · expires {new Date(Number(t.expires)).toLocaleString()}</p>
  {t.specification&&<p>Prospective specification digest <code>{t.specification}</code></p>}</>;}
 async function sign(){
  if(!op)return;
  const wallet=getWallets().get().find(w=>w.accounts.some(a=>a.address===op.wallet&&a.chains.includes('sui:testnet'))&&w.features['sui:signAndExecuteTransaction']);
  const account=wallet?.accounts.find(a=>a.address===op.wallet&&a.chains.includes('sui:testnet'));
  if(!wallet||!account)throw Error('Connect the authorized Testnet wallet.');
  const endpoint='/v1/auth/operations/'+op.operationId;
  const release=await post(endpoint,{release:true});setOp(undefined);
  const feature=wallet.features['sui:signAndExecuteTransaction'] as {signAndExecuteTransaction(input:object):Promise<{digest:string}>};
  const receipt=await feature.signAndExecuteTransaction({account,chain:'sui:testnet',transaction:{toJSON:async()=>release.transaction}});
  await post(endpoint,{digest:receipt.digest});setMessage('Submitted. Refresh history for the confirmed checkpoint.');
 }
 return <section><h4>Agreement amendments</h4><fieldset disabled={busy}>
 <button onClick={()=>run(async()=>{setOp(undefined);setRows(await post(path+'history',{award}));})}>Load amendment history</button>
 {rows&&side==='supplier'&&<form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);
 void run(()=>prepare('propose',{remaining:lines.map((_,i)=>f.get('q'+i)),totals:lines.map((_,i)=>f.get('p'+i)),specification:f.get('spec'),
 expires:String(new Date(String(f.get('expiry'))).getTime())}));}}><h5>Propose version {version}</h5>{lines.map((l,i)=><fieldset key={l}><legend>{l}</legend>
 <label>Prospective quantity<input name={'q'+i} pattern="0|[1-9][0-9]*" required/></label><label>Total for this quantity in MIST<input name={'p'+i} pattern="0|[1-9][0-9]*" required/></label></fieldset>)}
 <label>New specification SHA-256, if applicable<input name="spec" pattern="[0-9a-f]{64}"/></label><label>Expiry<input name="expiry" type="datetime-local" required/></label><button>Review proposal</button></form>}
 {rows?.map(r=><details key={r.id}><summary>Version {r.version} · {r.stage} · checkpoint {r.checkpoint}</summary>{review(r.terms)}<code>{r.commitment}</code>
 <a download={'amendment-v'+r.version+'.json'} href={'data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(r.reference))}>Download verification reference</a>
 {r.version===version&&r.stage==='propose'&&Number(r.terms.expires)>Date.now()&&
 ((side==='inspector'&&r.terms.specification&&!rows.some(h=>h.stage==='inspect'&&h.commitment===r.commitment))||
 (side==='buyer'&&(!r.terms.specification||rows.some(h=>h.stage==='inspect'&&h.commitment===r.commitment))))&&
 <button onClick={()=>run(()=>prepare(side==='buyer'?'activate':'inspect',{commitment:r.commitment}))}>{side==='buyer'?'Review activation':'Review inspector consent'}</button>}</details>)}
 {op&&<section><h5>Wallet authorization for version {op.terms.version}</h5>{review(op.terms)}<code>{op.commitment}</code>
 <button onClick={()=>run(sign)}>Authorize in Testnet wallet</button></section>}</fieldset><p role="status">{message}</p></section>;
}
