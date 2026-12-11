'use client';

import {useEffect,useState} from 'react';
import {DocumentPreparation} from './DocumentPreparation';
import {manifestDigest,canonicalEvidence} from '@suiprocure/contracts';

type Version={id:string;documentId:string;version:number;category:string;manifestDigest:string;createdAt:string;wallet:string};
export function EvidenceCenter({organization,side,award}:{organization:string;side:string;award:string}){
 const [versions,setVersions]=useState<Version[]>([]),[query,setQuery]=useState(''),[status,setStatus]=useState('Loading history…');
 const [checked,setChecked]=useState('');
 useEffect(()=>{
  const controller=new AbortController();
  fetch('/v1/auth/procurement/'+encodeURIComponent(organization)+'/'+side+'/awards/'+encodeURIComponent(award)+'/evidence/history',{
    method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal:controller.signal})
    .then(async response=>{if(!response.ok)throw Error();const rows:Version[]=await response.json();
      if(!controller.signal.aborted){setVersions(rows);setStatus(rows.length?'':'No signed evidence versions recorded.');}})
    .catch(()=>{if(!controller.signal.aborted)setStatus('Evidence history is unavailable.');});
  return ()=>controller.abort();
 },[organization,side,award]);
 async function compare(file?:File){
   if(!file)return;
   setChecked('Checking manifest locally…');
   try{
     const content=await file.text(),manifest=JSON.parse(content);
     if(canonicalEvidence(manifest)!==content||manifest.schema!=='suiprocure.evidence.v1'||manifest.agreementId!==award)throw Error();
     const digest=await manifestDigest(manifest),version=versions.find(v=>v.manifestDigest===digest);
     setChecked(version?'Matches signed version '+version.version+'.':'No matching signed version in this history.');
   }catch{setChecked('Choose a canonical evidence manifest for this award.');}
 }
 const visible=versions.filter(row=>(row.category+' '+row.documentId).toLowerCase().includes(query.trim().toLowerCase()));
 return <section aria-label="Evidence center"><h3>Evidence center</h3>
 <DocumentPreparation base={'/v1/auth/procurement/'+encodeURIComponent(organization)+'/'+side+'/awards/'+encodeURIComponent(award)+'/evidence'}/>
 <p role="status">{status}</p><label>Search document history<input type="search" value={query} onChange={e=>setQuery(e.target.value)}/></label>
 <ul>{visible.map(row=><li key={row.id}><strong>{row.category.replaceAll('_',' ').toLowerCase()}</strong> · Version {row.version}
 <p>{versions.some(other=>other.documentId===row.documentId&&other.version>row.version)?'Superseded':'Current signed version'} · {new Date(row.createdAt).toLocaleString()}</p>
 <details><summary>Verification details</summary><p>Storage certification unknown. Business claim unassessed.</p><p>Attesting wallet {row.wallet}</p>
 <code>{row.manifestDigest}</code></details></li>)}</ul>
 <fieldset onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();void compare(e.dataTransfer.files[0]);}}>
 <legend>Compare a local manifest</legend><label>Drop a manifest here or choose a file<input type="file" accept=".json,application/json"
 onChange={e=>void compare(e.target.files?.[0])}/></label><p role="status">{checked}</p></fieldset></section>;
}
