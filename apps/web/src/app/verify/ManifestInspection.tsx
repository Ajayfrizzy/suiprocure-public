'use client';
import {useState} from 'react';
import {manifestDigest} from '@suiprocure/contracts';

type Observation={type:string;fields:Record<string,unknown>};

export function ManifestInspection({checks,observations}:{checks:Record<string,string>;observations:Observation[]}) {
  const [result,setResult]=useState('');
  const [busy,setBusy]=useState(false);
  async function inspect(file:File) {
    setBusy(true);
    try {
      if(file.size>1024*1024)throw Error('Choose a manifest smaller than 1 MiB.');
      const manifest=JSON.parse(await file.text());
      if(manifest?.schema!=='suiprocure.evidence.v1'||manifest.network!=='sui:testnet')throw Error('Choose a SuiProcure Testnet evidence manifest.');
      const digest=await manifestDigest(manifest);
      const records=observations.filter(o=>o.type==='evidence::ManifestRecorded');
      if(!records.length||['chain','package','execution','checkpoint'].some(k=>checks[k]!=='PASS')){
        setResult('Unknown. This transaction has no independently confirmed manifest record.');
        return;
      }
      const matches=records.some(({fields})=>{
        const raw=fields.manifest;
        const bytes=typeof raw==='string'&&/^[A-Za-z0-9+/]{43}=$/.test(raw)?Array.from(atob(raw),c=>c.charCodeAt(0)):raw;
        return Array.isArray(bytes)&&bytes.length===32&&bytes.every(n=>Number.isInteger(n)&&n>=0&&n<=255)&&
          digest==='sha256:'+bytes.map(n=>n.toString(16).padStart(2,'0')).join('');
      });
      setResult(matches?'Manifest digest matches the recorded commitment.':'Manifest digest differs from the recorded commitment.');
    }catch(error){setResult(error instanceof SyntaxError?'Choose a valid JSON manifest.':(error as Error).message);}
    finally{setBusy(false);}
  }
  return <fieldset disabled={busy}><legend>Compare a private manifest</legend>
    <label>Evidence manifest (JSON)<input type="file" accept=".json,application/json" onChange={e=>{
      const file=e.target.files?.[0];if(file)void inspect(file);
    }}/></label><p>Comparison runs on this device.</p><p role="status">{busy?'Reading manifest…':result}</p></fieldset>;
}
