'use client';
import {TESTNET_ORIGINAL_PACKAGE,TESTNET_V2_PACKAGE} from '@suiprocure/contracts';
import {useState} from 'react';
import {ManifestInspection} from './ManifestInspection';
import {IdentityHeader} from '../IdentityHeader';

type Report={checks:Record<string,string>;checkedAt:string;observations:{type:string;fields:Record<string,unknown>}[]};
function download(data:unknown,name:string){
 const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
 const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export default function Verify(){
 const [packageId,setPackageId]=useState<string>(TESTNET_V2_PACKAGE);
 const [digest,setDigest]=useState(''),[agreement,setAgreement]=useState(''),[status,setStatus]=useState(''),[busy,setBusy]=useState(false);
 const [report,setReport]=useState<Report>(),[reference,setReference]=useState<object>();
 async function run(input:Record<string,unknown>){
   setReport(undefined);setReference(undefined);setBusy(true);setStatus('Checking the independent Testnet reader…');
   try{
     const text=JSON.stringify(input);
     if(text.length>4096||Object.keys(input).some(k=>!['version','network','packageId','transaction','agreement','signer','event','eventDigest','termsDigest','checkpoint'].includes(k))||
        Object.values(input).some(v=>typeof v!=='string'&&typeof v!=='number'))throw Error('Choose a public transaction reference package.');
     const response=await fetch('/v1/verification',{method:'POST',headers:{'Content-Type':'application/json'},body:text});
     if(!response.ok)throw Error('Check the package format and transaction reference.');
     setReport(await response.json());setReference(input);setStatus('Verification report ready.');
   }catch(e){setStatus((e as Error).message);}finally{setBusy(false);}
 }
 return <main className="page identity-page"><IdentityHeader/><section className="identity-panel"><h1>Independent verification</h1>
 <p>Inspect a finalized Testnet transaction and the public records it produced.</p>
 <fieldset disabled={busy}><legend>Inspect a reference</legend><form onSubmit={e=>{e.preventDefault();void run({version:1,network:'sui:testnet',packageId,transaction:digest.trim(),...(agreement.trim()?{agreement:agreement.trim()}:{})});}}>
 <label>Package version<select value={packageId} onChange={e=>setPackageId(e.target.value)}><option value={TESTNET_V2_PACKAGE}>Version 2</option><option value={TESTNET_ORIGINAL_PACKAGE}>Version 1</option></select></label>
 <label>Transaction digest<input required value={digest} onChange={e=>setDigest(e.target.value)} /></label>
 <label>Agreement object ID (optional)<input value={agreement} onChange={e=>setAgreement(e.target.value)} /></label>
 <button>Verify transaction</button></form>
 <label>Open a public verification package<input type="file" accept=".json,application/json" onChange={async e=>{
 const file=e.target.files?.[0];if(!file)return;
 try{if(file.size>4096)throw Error();await run(JSON.parse(await file.text()));}catch{setReport(undefined);setStatus('Choose a verification JSON file up to 4 KB.');}
 }}/></label></fieldset><p role="status">{status}</p>
 {report&&<section><h2>Verification results</h2><p>UNKNOWN means evidence for that check is incomplete. Physical delivery requires independent corroboration.</p>
 <ManifestInspection checks={report.checks} observations={report.observations}/>
 <dl className="proof-results">{Object.entries(report.checks).map(([key,value])=><div key={key}><dt>{key==='financialConservation'?'Escrow balance reconciliation':key.replace(/([A-Z])/g,' $1').toLowerCase()}</dt><dd data-status={value}><strong>{value}</strong></dd></div>)}</dl>
 {report.observations.map((o,i)=><details key={i}><summary>{o.type.split('::').pop()}</summary><pre style={{overflowX:'auto'}}>{JSON.stringify(o.fields,null,2)}</pre></details>)}
 <button onClick={()=>download(report,'verification-report.json')}>Download report</button>
 <button onClick={()=>download(reference,'verification-package.json')}>Download public package</button></section>}
 </section></main>;
}
