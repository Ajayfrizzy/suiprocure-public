'use client';
import {useEffect,useState} from 'react';

type Report={award:string;manifest:string;ratified:boolean;suppliers:{supplier:string;revision:number;total:string;expires:string;qualification:string;digest:string}[];
 obligations:{lineId:string;quantity:string;unitCode:string;accepted:string;outstanding:string;deadline:string}[];
 findings:{category:string;priority:string;kind:string;detail:string;source:string;action:string}[];
 model:{status:string;text?:string;source?:string;provider?:string}};

export default function Intelligence(){
 const [report,setReport]=useState<Report>(),[status,setStatus]=useState(''),[busy,setBusy]=useState(false);
 const [scope,setScope]=useState<{org:string;award:string}>();
 useEffect(()=>{const p=new URLSearchParams(window.location.search);const org=p.get('org'),award=p.get('award');
   if(org&&award)setScope({org,award});else setStatus('Select an award in Procurement to open its intelligence report.');
 },[]);
 async function load(interpret:boolean){
   if(!scope)return;
   setBusy(true);
   try{
     const r=await fetch('/v1/auth/procurement/'+encodeURIComponent(scope.org)+'/buyer/intelligence',{method:'POST',headers:{'Content-Type':'application/json'},
       body:JSON.stringify({award:scope.award,interpret})});
     if(!r.ok)throw Error(r.status===403?'Your current role cannot view this award.':'Report unavailable. Check your session and award.');
     setReport(await r.json());setStatus('Report refreshed.');
   }catch(e){setReport(undefined);setStatus((e as Error).message);}finally{setBusy(false);}
 }
 useEffect(()=>{if(scope)void load(false);},[scope]);
 return <main className="page identity-page"><section className="identity-panel"><header><a href="/procurement">Procurement</a><h1>Procurement intelligence</h1></header>
 <p role="status">{status}</p>{scope&&<button disabled={busy} onClick={()=>load(false)}>Refresh records</button>}
 {report&&<><section><h2>Award overview</h2><p>{report.ratified?'Ratified agreement':'Selected quotation'} · {report.suppliers.length} suppliers · {report.findings.filter(f=>f.priority==='Review').length} findings to review</p>
 <details><summary>Commercial terms reference</summary><code>{report.manifest}</code></details></section>
 <section><h2>Supplier comparison</h2><div className="intelligence-scroll"><table><thead><tr>{['Supplier','Quote total (MIST)','Valid until','Qualification','Source'].map(s=><th key={s} scope="col">{s}</th>)}</tr></thead>
 <tbody>{report.suppliers.map(s=><tr key={s.supplier}><th scope="row">{s.supplier}</th><td>{s.total}</td><td>{new Date(s.expires).toLocaleString()}</td><td>{s.qualification}</td><td><details><summary>Revision {s.revision}</summary><code>{s.digest}</code></details></td></tr>)}</tbody></table></div></section>
 <section><h2>Delivery obligations</h2>{report.obligations.map(o=><article key={o.lineId}><h3>{o.lineId}</h3>
 <p>{o.accepted} of {o.quantity} {o.unitCode} finally accepted · {o.outstanding} outstanding</p>
 <p>Delivery window ends <time>{new Date(Number(o.deadline)).toLocaleString()}</time></p></article>)}</section>
 <section><h2>Review queue</h2>{!report.findings.length&&<p>No findings for the available records.</p>}
 {report.findings.map(f=><article key={f.category+f.source+f.detail}><p>{f.priority} · {f.kind}</p><h3>{f.category}</h3><p>{f.detail}</p>
 <p><strong>Suggested review</strong> {f.action}</p><details><summary>Source record</summary><code>{f.source}</code></details></article>)}</section>
 <section><h2>Advisory interpretation</h2><button disabled={busy} onClick={()=>load(true)}>Request advisory interpretation</button>
 {report.model.status==='MODEL_INTERPRETATION'?<article><p>{report.model.provider==='Apple Foundation Models'?'Generated locally by Apple Foundation Models':report.model.provider}</p><p>{report.model.text}</p><details><summary>Supporting record</summary><code>{report.model.source}</code></details></article>:
 report.model.status==='MODEL_UNAVAILABLE'?<p>The configured model is unavailable. The record-based findings above are available for review.</p>:null}</section></>}
 </section></main>;
}
