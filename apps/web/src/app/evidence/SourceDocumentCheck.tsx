'use client';
import {useRef,useState} from 'react';
import {evidenceHash} from '@suiprocure/contracts';

export function SourceDocumentCheck({credential,eligible}:{credential?:{evidenceDigest:string;issuer:string;category:string};eligible:boolean}){
  const [result,setResult]=useState('');
  const sequence=useRef(0);
  return <section aria-label="Supplier qualification evidence"><h4>Qualification document</h4>
    {credential&&eligible?<><p>Compare a local copy with the {credential.category} credential. The file stays on this device.</p>
    <label>Source document<input type="file" onChange={async event=>{
      const request=++sequence.current;
      const file=event.target.files?.[0];
      if(!file){setResult('');return;}
      setResult('Checking document…');
      try{
        const hash=await evidenceHash(new Uint8Array(await file.arrayBuffer()));
        if(request===sequence.current)setResult(hash==='sha256:'+credential.evidenceDigest?
          'File matches the issuer’s signed digest. The underlying business claim remains unassessed.':'File differs from the issuer’s signed digest.');
      }catch{if(request===sequence.current)setResult('Unable to read this document.');}
    }}/></label><p role="status">{result}</p>
    <details><summary>Signed reference</summary><p>Issuer {credential.issuer}</p><code>{credential.evidenceDigest}</code></details></>:
    <p>A current issuer credential is required for document comparison.</p>}</section>;
}
