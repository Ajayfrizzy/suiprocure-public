'use client';
import {Amendments} from '../procurement/Amendments';
import {useState} from 'react';
import {getWallets} from '@wallet-standard/app';
type Row={lot:string;award:string;challengeDeadline:string|null;lines:{lineId:string;unitCode:string;quantity:string;planned:string;outstanding:string}[];
 history:{sequence:number|null;requestExpiry:string|null;revision:number|null;historical:boolean|null;manifest:string|null;stage:string;observedAt:string;digest:string;checkpoint:string;quantities:string[];rejected:string[];contested:string[]}[];
 evidence:{id:string;category:string;version:number}[]};
const labels:Record<string,string>={request_reinspection:'Request re-inspection',consent_reinspection:'Consent to proposed finding',dispatch:'Dispatch shipment',receive:'Record delivery',inspect:'Submit inspection',challenge:'Challenge quantities',submit_evidence:'Submit dispute evidence',accept:'Accept undisputed quantities'};
async function post(path:string,body:object){
 const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 if(!response.ok)throw Error(response.status===403?'Your current grant does not authorize this action.':response.status===409?'The shipment state, evidence or quantities changed. Refresh before continuing.':'Request unavailable. Check your session.');
 return response.json();
}
type Custody={lot:string;stage:string;sequence:number;carrier:string;wallet:string;evidenceId:string;actionable:boolean;checkpoint:string;digest:string};
export default function Delivery(){
 const [org,setOrg]=useState(''),[role,setRole]=useState('buyer'),[rows,setRows]=useState<Row[]>([]),[message,status]=useState(''),[busy,setBusy]=useState(false);
 const [amendmentAward,setAmendmentAward]=useState('');
 const [custody,setCustody]=useState<Custody[]>([]);
 const base='/v1/auth/procurement/'+encodeURIComponent(org);
 async function load(){
   const history=await post(base+'/delivery/custody/history',{});
   const shipments=role==='carrier'?[]:await post(base+'/delivery/'+role+'/library',{});
   setCustody(history);setRows(shipments);
   status(history.length||shipments.length?'Shipment list refreshed.':'No shipments are visible for this organization and responsibility. Check the organization ID and your assignment.');
 }
 async function act(row:Row,stage:string,form:FormData){
  setBusy(true);
  try{
   const body:Record<string,unknown>={lot:row.lot};
   if(stage.endsWith('_reinspection')){body.sequence=Number(form.get('sequence'));if(stage==='request_reinspection')body.expires=String(new Date(String(form.get('expires'))).getTime());}
   if(['request_reinspection','receive','inspect','challenge','submit_evidence'].includes(stage)){
    body.evidenceId=form.get('evidence');
    for(const field of stage==='submit_evidence'?[]:stage==='receive'?['quantities']:stage==='challenge'?['quantities','rejected']:['quantities','rejected','contested'])
      body[field]=row.lines.map((_,i)=>String(form.get(field+i)??'0'));
   }
   const op=await post(base+'/'+(role==='supplier'?'supplier':'buyer')+'/awards/'+row.award+'/delivery/'+stage,body);
   if(op.state!=='UNSIGNED'){status('The existing operation is awaiting reconciliation. Check operation history.');return;}
   await sign(op);
  }catch(e){status((e as Error).message+' Check operation history before retrying.');}finally{setBusy(false);}
 }
 async function sign(op:{operationId:string;wallet:string}){
   const wallet=getWallets().get().find(w=>'sui:signAndExecuteTransaction' in w.features&&w.accounts.some(a=>a.address===op.wallet&&a.chains.includes('sui:testnet')));
   const account=wallet?.accounts.find(a=>a.address===op.wallet&&a.chains.includes('sui:testnet'));
   if(!wallet||!account)throw Error('Connect your authorized wallet and resume the prepared operation in operation history.');
   const path='/v1/auth/operations/'+op.operationId;
   const release=await post(path,{release:true});
   const feature=wallet.features['sui:signAndExecuteTransaction'] as {signAndExecuteTransaction(input:object):Promise<{digest:string}>};
   const result=await feature.signAndExecuteTransaction({account,chain:'sui:testnet',transaction:{toJSON:async()=>release.transaction}});
   await post(path,{digest:result.digest});status('Submitted. Refresh to check the finalized checkpoint.');
 }
 async function attest(lot:string,stage:string,form:FormData,last?:Custody){
   setBusy(true);
   try{
     const op=await post(base+'/delivery/custody',{lot,stage,sequence:last?last.sequence+1:0,
       carrier:form.get('carrier')||last?.carrier,wallet:form.get('wallet')||last?.wallet,evidenceId:form.get('evidence')||last?.evidenceId});
     await sign(op);
   }catch(e){status((e as Error).message+' Check operation history before retrying.');}finally{setBusy(false);}
 }
 function controls(lot:string,stage:string,last?:Custody,row?:Row){
   return <form key={stage} onSubmit={e=>{e.preventDefault();void attest(lot,stage,new FormData(e.currentTarget),last);}}>
    <fieldset disabled={busy}><legend>{{assign:'Assign carrier',pickup:'Attest pickup',handover:'Hand over custody',deliver:'Attest delivery'}[stage]}</legend>
    {['assign','handover'].includes(stage)&&<><label>Receiving carrier organization ID<input name="carrier" required/></label>
    <label>Authorized carrier wallet<input name="wallet" pattern="0x[0-9a-f]{64}" required/></label></>}
    {row&&<label>Shipment evidence<select required name="evidence" defaultValue=""><option value="">Choose recorded evidence</option>{row.evidence.map(v=><option value={v.id} key={v.id}>{v.category} · version {v.version}</option>)}</select></label>}
    <button>Review in wallet</button></fieldset></form>;
 }
 return <main className="page identity-page"><div className="identity-panel"><header><a href="/procurement">Procurement</a><h1>Delivery command center</h1></header>
 <fieldset disabled={busy}><label>Organization ID<input value={org} onChange={e=>{setOrg(e.target.value);setRows([]);setCustody([]);status('');}}/></label>
 <label>Responsibility<select value={role} onChange={e=>{setRole(e.target.value);setRows([]);setCustody([]);status('');}}><option value="buyer">Buyer</option><option value="supplier">Supplier</option><option value="receiving">Receiving officer</option><option value="carrier">Carrier</option><option value="inspector">Inspector</option></select></label>
 <button onClick={async()=>{setBusy(true);try{await load();}catch(e){setRows([]);setCustody([]);status((e as Error).message);}finally{setBusy(false);}}}>Load shipments</button></fieldset>
 {role==='inspector'&&<section><label>Review an amendment by award ID<input value={amendmentAward} onChange={e=>setAmendmentAward(e.target.value)}/></label>
 {/^[a-f0-9-]{36}$/.test(amendmentAward)&&<Amendments key={org+amendmentAward} org={org} award={amendmentAward} side="inspector" lines={[]}/>}</section>}
 <p role="status">{message}</p>{Array.from(new Set(custody.map(h=>h.lot))).map(lot=>{
 const history=custody.filter(h=>h.lot===lot),last=history[history.length-1]!;
 return <section key={lot}><h2>Carrier custody</h2><p>Shipment {lot}</p><ol>{history.map(h=><li key={h.digest}>{h.stage} · Checkpoint {h.checkpoint}<details><summary>Carrier and transaction</summary>{h.carrier} · {h.wallet} · {h.digest}</details></li>)}</ol>
 {role==='carrier'&&last.actionable&&(last.stage==='pickup'?['handover','deliver']:['assign','handover'].includes(last.stage)?['pickup']:[]).map(stage=>controls(lot,stage,last))}</section>;
 })}{rows.map((row,n)=>{
 const stages=row.history.map(h=>h.stage),inspected=stages.includes('inspect'),closed=stages.includes('accept');
 const next=closed?[]:role==='supplier'&&!stages.includes('dispatch')?['dispatch']:role==='receiving'&&stages.includes('dispatch')&&!stages.includes('receive')?['receive']:
 role==='inspector'&&stages.includes('receive')&&!inspected?['inspect']:inspected&&['buyer','supplier'].includes(role)?
 (Number(row.challengeDeadline)>Date.now()?['challenge']:role==='buyer'?['accept']:[]):[];
 const latest=row.history.filter(h=>h.stage==='request_reinspection').sort((a,b)=>b.sequence!-a.sequence!)[0];
 const open=latest&&Number(latest.requestExpiry)>Date.now()&&!row.history.some(h=>h.stage==='consent_reinspection'&&h.sequence===latest.sequence);
 if(inspected&&(closed||Number(row.challengeDeadline)>Date.now())){
   if(!open&&['buyer','supplier'].includes(role))next.push('request_reinspection');
   if(open&&role==='inspector'&&latest.historical===closed)next.push('consent_reinspection');
 }
 const challenged=row.history.some(h=>['inspect','challenge'].includes(h.stage)&&h.contested.some(q=>BigInt(q)>0n));
 if(challenged&&['buyer','supplier'].includes(role))next.push('submit_evidence');
 return <article key={row.lot}><h2>Shipment {n+1}</h2>{role==='buyer'&&<a href={'/intelligence?'+new URLSearchParams({org,award:row.award})}>Review obligations and discrepancies</a>}{row.lines.map(l=><section key={l.lineId}><h3>{l.lineId}</h3>
 <progress aria-label={'Accepted quantity for '+l.lineId} max={100} value={Number((BigInt(l.quantity)-BigInt(l.outstanding))*100n/BigInt(l.quantity))}/>
 <p>{l.planned} {l.unitCode} planned in this shipment · {l.outstanding} of {l.quantity} {l.unitCode} outstanding on the award</p></section>)}
 {role==='inspector'&&rows.find(r=>r.award===row.award)?.lot===row.lot&&<Amendments org={org} award={row.award} side="inspector" lines={row.lines.map(l=>l.lineId)}/>}
 {row.challengeDeadline&&<p>Challenge deadline <time>{new Date(Number(row.challengeDeadline)).toLocaleString()}</time></p>}
 {challenged&&<section aria-label="Dispute overview"><h3>Contested delivery</h3>{['buyer','supplier'].includes(role)&&<a href={'/disputes?'+new URLSearchParams({organization:org,side:role,award:row.award,lot:row.lot})}>Open dispute workspace</a>}<p>Both parties can submit a recorded evidence version. Access to each document follows its recipient policy.</p></section>}
 <ol>{row.history.map(h=><li key={h.digest}><strong>{labels[h.stage]}</strong>{h.sequence&&<> · Request {h.sequence}, finding v{h.revision}{h.historical&&' · historical correction'} · expires {new Date(Number(h.requestExpiry)).toLocaleString()} · {h.manifest}</>} · {new Date(Number(h.observedAt)).toLocaleString()}
 <details><summary>Quantities and verification</summary>{h.stage!=='submit_evidence'&&row.lines.map((l,i)=><p key={l.lineId}>{l.lineId} · {h.quantities[i]} {l.unitCode}{h.rejected.length>0&&' · rejected '+h.rejected[i]+' · contested '+h.contested[i]}</p>)}<p>Checkpoint {h.checkpoint}</p><code>{h.digest}</code></details></li>)}</ol>
 {role==='supplier'&&stages.includes('dispatch')&&!custody.some(h=>h.lot===row.lot)&&controls(row.lot,'assign',undefined,row)}
 {next.map(stage=><form key={stage} onSubmit={e=>{e.preventDefault();void act(row,stage,new FormData(e.currentTarget));}}><fieldset disabled={busy}><legend>{labels[stage]}</legend>
 {stage.endsWith('_reinspection')&&<><input type="hidden" name="sequence" value={stage==='request_reinspection'?(latest?.sequence??0)+1:latest?.sequence??0}/><p>{closed?'Historical annotation only. Accepted quantities and settlement remain final.':'The original challenge deadline applies.'}</p></>}
 {stage==='consent_reinspection'&&latest&&<p>Approve request {latest.sequence}, finding v{latest.revision} · {latest.manifest} · conforming {latest.quantities.join(', ')} · rejected {latest.rejected.join(', ')} · contested {latest.contested.join(', ')}</p>}
 {stage==='request_reinspection'&&<label>Request expiry (local time)<input type="datetime-local" step="1" name="expires" required/></label>}
 {['request_reinspection','receive','inspect','challenge','submit_evidence'].includes(stage)&&<><label>Supporting evidence<select name="evidence" required defaultValue=""><option value="">Choose a recorded document</option>{row.evidence.map(e=><option key={e.id} value={e.id}>{e.category} · version {e.version}</option>)}</select></label>
 {stage!=='submit_evidence'&&row.lines.map((l,i)=><fieldset key={l.lineId}><legend>{l.lineId} ({l.unitCode})</legend>{(stage==='receive'?['quantities']:['inspect','request_reinspection'].includes(stage)?['quantities','rejected','contested']:['quantities','rejected']).map(field=><label key={field}>{field==='quantities'?(stage==='receive'?'Received':['inspect','request_reinspection'].includes(stage)?'Conforming':'Challenge conforming'):field==='rejected'&&stage==='challenge'?'Challenge rejected':field}<input name={field+i} inputMode="numeric" pattern="0|[1-9][0-9]*" defaultValue="0" required/></label>)}</fieldset>)}</>}
 <button>Review in wallet</button></fieldset></form>)}</article>})}</div></main>;
}
