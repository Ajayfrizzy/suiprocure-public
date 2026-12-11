'use client';
import {useState,type FormEvent} from 'react';
import {getWallets} from '@wallet-standard/app';
import {FinancialWorkspace} from './FinancialWorkspace';
import {EvidenceCenter} from '../evidence/EvidenceCenter';
import {SourceDocumentCheck} from '../evidence/SourceDocumentCheck';
import {OperationHistory} from '../organizations/OperationHistory';
import {IdentityHeader} from '../IdentityHeader';
import {newOrganizationId} from '../organizationId';

type Rfq={advisory?:{kind:string;finding:string;recommendation:string;sources:{supplier:string;version:number;digest:string}[]};state:'OPEN'|'CLOSED'|'CANCELLED';lines:{lineId:string;specification:string;quantity:string;unit:string}[];id:string;specification:string;unit:string;quantity:string;closesAt:string;
 comparison:{supplier:string;version:number;totalMist:string;expired:boolean}[]};
type RequestLine={lineId:string;specification:string;unit:string;quantity:string};
type PurchaseRequest={id:string;state:string;lines:RequestLine[]};
export default function Procurement(){
 const [org,setOrg]=useState(''),[side,setSide]=useState('buyer'),[rows,setRows]=useState<Rfq[]>([]);
 const [profiles,setProfiles]=useState<{supplier:string;profile:string;category:string;issuer:string;expiresAt:string}[]>([]);
 const [review,setReview]=useState<{id:string;awardId:string;prospective?:{remaining:string[];version:string};ratificationStarted:boolean;fulfillmentDigest?:string;shipmentPlans?:{id:string;lineId:string;quantity:string;createdAt:string}[];credential?:{evidenceDigest:string;issuer:string;category:string};awards:{awardId:string;supplier:string}[];manifestDigest:string;qualification:string;timeline:{id:string;organization:string;action:string;state:string;createdAt:string;digest:string|null;authorityId:string}[];quote:{version:number};
   terms:{partialShipmentsAllowed:boolean;lines:{lineId:string;quantity:string;unitCode:string;lineTotalMist:string}[];taxMist:string;feesMist:string;totalMist:string}}>();
 const [requests,setRequests]=useState<PurchaseRequest[]>([]);
 const [panel,setPanel]=useState<{award:string;eligible:{label:string;wallet:string}[]}>();
 const [lineCount,setLineCount]=useState(1);
 const [status,setStatus]=useState(''),[busy,setBusy]=useState(false);
 async function post(path:string,body:object={}){
  const reply=await fetch('/v1/auth/procurement/'+encodeURIComponent(org)+'/'+path,{method:'POST',
   headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  if(!reply.ok)throw Error(reply.status===401?'Sign in with your wallet.':reply.status===403?'Access denied for this organization and role.':
   reply.status===409?'RFQ closed, quote expired or revision changed. Refresh before retrying.':'Request could not be completed.');
  return reply.json();
 }
 async function run(action:()=>Promise<void>){
  setBusy(true);setStatus('');
  try{await action();setRows(await post(side+'/rfqs'));setRequests(side==='buyer'?await post('requests/list'):[]);}catch(error){setRows([]);setRequests([]);setReview(undefined);setProfiles([]);setStatus(error instanceof Error?error.message:'Request failed.');}
  finally{setBusy(false);}
 }
 async function signAgreement(rfq:string,digest:string,fulfillment=false){
  await run(async()=>{
   const path=side+'/rfqs/'+rfq;
   const op=await post(path+(fulfillment?'/prepare-fulfillment':'/prepare'),{digest});
   if(op.state!=='UNSIGNED'){setStatus('An approval is already recorded. Refresh the review for its current status.');return;}
   const wallet=getWallets().get().find(w=>w.accounts.some(a=>a.address===op.wallet&&a.chains.includes('sui:testnet'))&&'sui:signAndExecuteTransaction' in w.features);
   const account=wallet?.accounts.find(a=>a.address===op.wallet&&a.chains.includes('sui:testnet'));
   if(!wallet||!account)throw Error('Connect the authorized Testnet wallet to continue.');
   const record=async(body:object)=>{
    const response=await fetch('/v1/auth/operations/'+op.operationId,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    if(!response.ok)throw Error('Review the operation history before continuing.');
    return response.json();
   };
   const released=await record({release:true});
   try{
    const feature=wallet.features['sui:signAndExecuteTransaction'] as {signAndExecuteTransaction(input:object):Promise<{digest:string}>};
    const result=await feature.signAndExecuteTransaction({account,chain:'sui:testnet',transaction:{toJSON:async()=>released.transaction}});
    await record({digest:result.digest});setStatus('Submitted. Checkpoint verification is pending.');
   }catch{setStatus('Submission feedback is unavailable. Check operation history before taking another action.');}
   setReview({...await post(path+'/agreement-review',{awardId:review?.awardId}),id:rfq});
  });
 }
 async function draft(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  const fields=new FormData(event.currentTarget);
  const lines=Array.from({length:lineCount},(_,index)=>({lineId:'L'+(index+1),
   specification:fields.get('specification'+index),unit:fields.get('unit'+index),quantity:fields.get('quantity'+index)}));
  await run(async()=>{await post('requests/draft',{id:newOrganizationId(),lines});setStatus('Draft saved.');});
 }
 async function issue(event:FormEvent<HTMLFormElement>,request:PurchaseRequest){
  event.preventDefault();
  const fields=new FormData(event.currentTarget);
  const first=request.lines[0];
  if(!first){setStatus("This request has no lines to issue.");return;}
  await run(async()=>{await post('rfqs/send',{id:newOrganizationId(),requestId:request.id,
   specification:first.specification,unit:first.unit,quantity:first.quantity,
   closesAt:new Date(String(fields.get('deadline'))).toISOString(),suppliers:String(fields.get('suppliers')).trim().split(/\s+/)});
   setStatus('RFQ sent.');});
 }
 return <main className="page identity-page"><IdentityHeader/><div className="identity-panel"><h1>Procurement</h1><a href="/delivery">Delivery command center</a>
 <fieldset disabled={busy}><label>Acting organization ID<input value={org} onChange={e=>{setOrg(e.target.value);setRows([]);setRequests([]);setReview(undefined);setProfiles([]);setStatus('');}}/></label>
 <label>Workspace<select value={side} onChange={e=>{setSide(e.target.value);setRows([]);setRequests([]);setReview(undefined);setProfiles([]);setStatus('');}}>
 <option value="buyer">Buyer</option><option value="supplier">Supplier</option></select></label>
 <button onClick={()=>run(async()=>{})}>Load RFQs</button></fieldset>
 {side==='buyer' && <><form onSubmit={event=>{event.preventDefault();
 const search=String(new FormData(event.currentTarget).get('search')??'');
 void run(async()=>{const found=await post('suppliers/search',{search});setProfiles(found.profiles);
 setStatus(found.more?'Showing the first matching records. Narrow your search.':found.profiles.length?'Search complete.':'No eligible suppliers matched.');});}}>
 <fieldset disabled={busy}><legend>Discover qualified suppliers</legend><label>Supplier profile<input name="search" maxLength={160}/></label>
 <button>Search directory</button></fieldset></form>
 {profiles.map(p=><article key={p.supplier}><h2>{p.profile}</h2><p>{p.category} · Valid until {new Date(p.expiresAt).toLocaleDateString()}</p>
 <details><summary>Testnet credential details</summary><p>Supplier {p.supplier}</p><p>Issuer {p.issuer}</p></details></article>)}
 <form onSubmit={draft}><fieldset disabled={busy}><legend>Create purchase request</legend>
 {Array.from({length:lineCount},(_,index)=><fieldset key={index}><legend>Line {index+1}</legend>
 <label>Specification<textarea required name={'specification'+index}/></label>
 <label>Quantity<input required name={'quantity'+index} pattern="[1-9][0-9]*"/></label>
 <label>Unit<input required name={'unit'+index}/></label></fieldset>)}
 <button type="button" disabled={lineCount>=100} onClick={()=>setLineCount(lineCount+1)}>Add line</button>
 <button>Save draft</button></fieldset></form>
 {requests.map(request=><section key={request.id}><h2>Purchase request {request.id}</h2>
 <p>{request.state}</p><ul>{request.lines.map(line=><li key={line.lineId}>{line.specification} · {line.quantity} {line.unit}</li>)}</ul>
 {(request.state==='DRAFT'||request.state==='SUBMITTED') && <button disabled={busy} onClick={()=>run(async()=>{
 await post('requests/'+(request.state==='DRAFT'?'submit':'approve'),{id:request.id});
 })}>{request.state==='DRAFT'?'Submit request':'Approve request'}</button>}
 {request.state==='APPROVED' && <form onSubmit={event=>issue(event,request)}><fieldset disabled={busy}><legend>Invite suppliers</legend>
 <label>Submission deadline (local time)<input required type="datetime-local" name="deadline"/></label>
 <label>Supplier organization IDs, separated by spaces<textarea required name="suppliers"/></label><button>Send RFQ</button>
 </fieldset></form>}</section>)}</>}
 <p role="status">{status}</p>{rows.map(row=><section key={row.id}><h2>{row.specification}</h2><ul>{row.lines.map(line=><li key={line.lineId}>{line.specification} · {line.quantity} {line.unit}</li>)}</ul><p>{row.state} · deadline {new Date(row.closesAt).toLocaleString()}</p>
 {row.comparison.length>0?<div className="quote-comparison"><table><caption>Latest quotations</caption><thead><tr><th>Supplier</th><th>Revision</th><th>Total (MIST)</th><th>Validity</th></tr></thead>
 <tbody>{row.comparison.map(q=><tr key={q.supplier}><th scope="row">{q.supplier}</th><td>{q.version}</td><td>{q.totalMist}</td><td>{q.expired?'Expired':'Current'}</td></tr>)}</tbody></table></div>:<p>No quotations received.</p>}
 <button disabled={busy} onClick={()=>run(async()=>{setReview(undefined);const result=await post(side+'/rfqs/'+row.id+'/agreement-review');
 setReview({...result,id:row.id});})}>Review selected terms</button>
 {row.advisory&&<section aria-label="Quotation analysis"><h3>Quotation analysis</h3><p>{row.advisory.kind==='MISSING_INFORMATION'?'Missing information':'Recorded prices'} · {row.advisory.finding}</p>
 <p>{row.advisory.recommendation}</p>{row.advisory.sources.length>0&&<details><summary>Source quotations</summary><ul>{row.advisory.sources.map(q=><li key={q.digest}>{q.supplier} · revision {q.version} · <code>{q.digest}</code></li>)}</ul></details>}</section>}
 {review?.id===row.id && <section aria-label="Selected commercial terms"><h3>Commercial review</h3><label>Award<select disabled={busy} value={review.awardId} onChange={event=>{
 const awardId=event.target.value;void run(async()=>setReview({...await post(side+'/rfqs/'+row.id+'/agreement-review',{awardId}),id:row.id}));
 }}>{review.awards.map((award,i)=><option value={award.awardId} key={award.awardId}>Award {i+1} · {award.supplier}</option>)}</select></label><p>Quote revision {review.quote.version}</p>
 {side==='buyer'&&<a href={'/intelligence?'+new URLSearchParams({org,award:review.awardId})}>Open award intelligence</a>}
 {side==='buyer'&&!review.ratificationStarted&&<section><h4>Resolution panel</h4>
 <a href={'/disputes?declaration='+encodeURIComponent(review.awardId)}>Award conflict declaration</a>
 <button disabled={busy} onClick={()=>run(async()=>{const result=await post('rfqs/'+row.id+'/panel',{award:review.awardId});
 setPanel({award:review.awardId,eligible:result.eligible});})}>Load eligible arbitrators</button>
 {panel?.award===review.awardId&&<form onSubmit={e=>{e.preventDefault();const form=new FormData(e.currentTarget);void run(async()=>{
 const payload=await post('rfqs/'+row.id+'/panel',{award:review.awardId,wallets:form.getAll('seat'),exchangeMs:String(BigInt(String(form.get('hours')))*3600000n)});
 await post('rfqs/'+row.id+'/reselect',payload);setReview({...await post('buyer/rfqs/'+row.id+'/agreement-review',{awardId:review.awardId}),id:row.id});
 setStatus('Panel included in the terms for bilateral ratification.');});}}><fieldset disabled={busy}><legend>Appoint primary and alternate members</legend>
 {[0,1,2,3,4,5].map(i=><label key={i}>{i<3?'Primary':'Alternate'} member {i%3+1}<select name="seat" defaultValue="" required><option value="">Select an eligible member</option>
 {panel.eligible.map(c=><option key={c.wallet} value={c.wallet}>{c.label}</option>)}</select></label>)}
 <label>Evidence exchange (hours)<input name="hours" type="number" min="1" step="1" required/></label><button>Save proposed panel</button></fieldset></form>}</section>}
 <ul>{review.terms.lines.map(line=><li key={line.lineId}>{line.lineId} · {line.quantity} {line.unitCode} · {line.lineTotalMist} MIST</li>)}</ul>
 <dl><dt>Tax</dt><dd>{review.terms.taxMist} MIST</dd><dt>Fees</dt><dd>{review.terms.feesMist} MIST</dd>
 <dt>Total</dt><dd>{review.terms.totalMist} MIST</dd></dl><p>Qualification decision: {review.qualification}</p>
 <section aria-label="Delivery planning"><h3>Delivery planning</h3>
 {review.fulfillmentDigest&&<button disabled={busy||review.timeline.some(t=>t.action===(side==='buyer'?'fulfillment_ratify':'fulfillment_propose')&&!['FAILED','EXPIRED_UNSIGNED'].includes(t.state))||
   (side==='buyer'&&!review.timeline.some(t=>t.action==='fulfillment_propose'&&t.state==='STEP_CONFIRMED'))}
   onClick={()=>signAgreement(row.id,review.manifestDigest,true)}>{side==='buyer'?'Approve delivery schedule':'Propose delivery schedule'}</button>}
 {review.fulfillmentDigest&&<details><summary>Delivery schedule verification</summary><p>Commitment calculated from the finalized agreement and selected quotation.</p><code>{review.fulfillmentDigest}</code></details>}
 {review.terms.lines.map((line,i)=>{
   const capacity=review.prospective?.remaining[i]??line.quantity;
   const plans=(review.shipmentPlans??[]).filter(plan=>plan.lineId===line.lineId);
   const planned=plans.reduce((sum,plan)=>sum+BigInt(plan.quantity),0n);
   const remaining=BigInt(capacity)-planned;
   return <article key={line.lineId}><h4>{line.lineId}</h4><dl><dt>{review.prospective?'Prospective quantity · v'+review.prospective.version:'Ordered'}</dt><dd>{capacity} {line.unitCode}</dd>
   <dt>Planned</dt><dd>{planned.toString()} {line.unitCode}</dd><dt>Available to plan</dt><dd>{remaining.toString()} {line.unitCode}</dd></dl>
   {plans.length>0&&<ul>{plans.map(plan=><li key={plan.id}>{new Date(plan.createdAt).toLocaleDateString()} · Shipment planned · {plan.quantity} {line.unitCode}</li>)}</ul>}
   {side==='supplier'&&(review.terms.partialShipmentsAllowed||line===review.terms.lines[0])&&remaining>0n&&review.timeline.some(t=>t.action==='agreement_ratify'&&t.state==='CONFIRMED_AND_PROJECTED')&&
   <form onSubmit={event=>{event.preventDefault();const quantity=String(new FormData(event.currentTarget).get('quantity'));
     const key=['shipment-plan',org,review.awardId,line.lineId,quantity].join('/');
     const id=sessionStorage.getItem(key)??newOrganizationId();sessionStorage.setItem(key,id);
     void run(async()=>{await post('supplier/awards/'+review.awardId+'/shipments/plan',{id,lineId:line.lineId,quantity});
       const refreshed=await post(side+'/rfqs/'+row.id+'/agreement-review',{awardId:review.awardId});
       setReview({...refreshed,id:row.id});sessionStorage.removeItem(key);});}}>
   <label>Shipment quantity ({line.unitCode})<input name="quantity" inputMode="numeric" pattern="[1-9][0-9]*" defaultValue={review.terms.partialShipmentsAllowed?undefined:capacity} readOnly={!review.terms.partialShipmentsAllowed} required/></label>
   <button disabled={busy}>{review.terms.partialShipmentsAllowed?'Plan shipment':'Plan all agreement lines together'}</button></form>}</article>;
 })}</section>
 {review.fulfillmentDigest&&<FinancialWorkspace key={org+side+review.awardId} org={org} side={side} award={review.awardId}/>}
 <EvidenceCenter key={org+side+review.awardId} organization={org} side={side} award={review.awardId}/>
 <SourceDocumentCheck key={review.manifestDigest} credential={review.credential} eligible={review.qualification==='ELIGIBLE'}/>
 <h4>Approvals</h4>{review.timeline.length===0?<p>Awaiting the supplier’s signature.</p>:
 <ol>{review.timeline.map(step=><li key={step.createdAt}>{step.action==='agreement_propose'?'Supplier approval':'Buyer ratification'} · {step.state.replaceAll('_',' ').toLowerCase()}
 {step.digest&&<details><summary>Transaction evidence</summary><code>{step.digest}</code>{step.organization===org&&['STEP_CONFIRMED','CONFIRMED_AND_PROJECTED'].includes(step.state)&&<a download href={'/v1/auth/procurement/'+org+'/'+side+'/proofs/'+step.id}>Download verification package</a>}</details>}</li>)}</ol>}
 <p>A commercial grant must cover this award and its full SUI amount.</p>
 <button disabled={busy||review.qualification!=='ELIGIBLE'||review.timeline.some(t=>t.state==='CONFIRMED_AND_PROJECTED')} onClick={()=>signAgreement(row.id,review.manifestDigest)}>
 {side==='supplier'?'Approve terms with wallet':'Ratify agreement with wallet'}</button>
 <details><summary>Verification details</summary><p>Award ID {review.awardId}</p><p>Source artifact verification is outstanding.</p><code>{review.manifestDigest}</code></details></section>}
 {side==='buyer' && row.state!=='CANCELLED' && <fieldset disabled={busy}><legend>RFQ actions</legend>
 {(['close','cancel'] as const).filter(action=>action==='cancel'||row.state==='OPEN').map(action=><button key={action} onClick={()=>run(async()=>{
 await post('rfqs/'+row.id+'/'+action);setStatus(action==='close'?'RFQ closed.':'RFQ cancelled.');
 })}>{action==='close'?'Close submissions':'Cancel RFQ'}</button>)}</fieldset>}
 {side==='supplier' && row.state==='OPEN' && <form onSubmit={e=>{e.preventDefault();const fields=new FormData(e.currentTarget);
 void run(async()=>{await post('rfqs/'+row.id+'/quote',{previousVersion:row.comparison[0]?.version??0,totalMist:fields.get('price'),
 expiresAt:new Date(String(fields.get('expiry'))).toISOString()});setStatus('Quote revision submitted.');});}}>
 <fieldset disabled={busy}><label>Total price (MIST)<input name="price" required pattern="[1-9][0-9]*"/></label>
 <label>Quote expiry (local time)<input type="datetime-local" required name="expiry"/></label><button>Submit quote revision</button></fieldset></form>}</section>)}
 <OperationHistory/></div></main>;
}
