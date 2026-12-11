'use client';
import {useEffect,useState} from 'react';
import type {Shared} from '../evidence/DocumentPreparation';
import {manifestDigest} from '@suiprocure/contracts';
import {getWallets} from '@wallet-standard/app';

type Candidate={label:string;wallet:string;expiry:string;status:string};
type Directory={role:'REGISTRAR'|'VERIFIER'|'APPLICANT';wallet:string;candidates:Candidate[]};
const labels={request:'Request admission',attest:'Attest identity',countersign:'Countersign admission',suspend:'Suspend admission',revoke:'Revoke admission'};
async function post(path:string,input:object){
  const r=await fetch('/v1/auth/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
  if(!r.ok)throw Error(r.status===401?'Sign in with your wallet to review admissions.':r.status===503?'Arbitrator trust could not be verified.':'The current request or your authority has changed. Refresh the directory.');
  return r.json();
}
export default function Disputes(){
  const [directory,setDirectory]=useState<Directory>(),[busy,setBusy]=useState(false),[status,setStatus]=useState('');
  const [award,setAward]=useState('');
  useEffect(()=>setAward(new URLSearchParams(window.location.search).get('declaration')??''),[]);
  const [operation,setOperation]=useState('');
  const [appointments,setAppointments]=useState<{id:string;lot:string;round:number;held:string;deadline:string;votes:number;canVote:boolean}[]>();
  const [location,setLocation]=useState<{base:string;lot:string;award:string;organization:string;side:string}>();
  const [file,setFile]=useState(''),[files,setFiles]=useState<{id:string;version:number;category:string}[]>([]);
  const [view,setView]=useState<{voters:string[];offers:{id:string;supplierMist:string;buyerMist:string;organization:string}[];current:null|{decision:string;round:number;held:string;deadline:string;appealUntil:string;settled:boolean;supplierMist:string;buyerMist:string};
    history:{stage:string;id:string;checkpoint:string|null}[]}>();
  useEffect(()=>{
    const p=new URLSearchParams(window.location.search);
    const organization=p.get('organization'),side=p.get('side'),lot=p.get('lot'),award=p.get('award');
    if(organization&&(side==='buyer'||side==='supplier')&&lot&&award)setLocation({organization,side,lot,award,base:'procurement/'+encodeURIComponent(organization)+'/'+side+'/disputes'});
  },[]);
  async function refreshCase(){
    if(!location)return;
    setBusy(true);
    try{
      const [overview,library]=await Promise.all([post(location.base,{stage:'overview',award:location.award,lot:location.lot}),
        post('procurement/'+encodeURIComponent(location.organization)+'/delivery/'+location.side+'/library',{})]);
      setFiles(library.find((r:{lot:string})=>r.lot===location.lot)?.evidence??[]);setView(overview);setStatus('Case refreshed.');
    }catch(e){setView(undefined);setStatus((e as Error).message);}finally{setBusy(false);}
  }
  const [documents,setDocuments]=useState<{caseId:string;documents:Shared[];agreement:string;trust:string;buyer:string;supplier:string;
    wallet:string;packageId:string;profile?:string;servers:string[]}>();
  async function retrieve(row:Shared){
    if(!documents)return;
    setBusy(true);
    try{
      const m=row.manifest,a=m.artifacts[0];
      if(!a||m.packageId!==documents.packageId||await manifestDigest(m)!==row.manifestDigest)throw Error('Document binding changed.');
      const context={packageId:m.packageId,agreementId:m.agreementId,agreementVersion:m.agreementVersion,eventId:m.eventId,artifactId:a.artifactId,policyDigest:m.policy};
      const wallet=getWallets().get().find(w=>'sui:signPersonalMessage' in w.features&&w.accounts.some(a=>a.address===documents.wallet&&a.chains.includes('sui:testnet')));
      const account=wallet?.accounts.find(a=>a.address===documents.wallet&&a.chains.includes('sui:testnet'));
      if(!wallet||!account)throw Error('Connect the appointed wallet.');
      const feature=wallet.features['sui:signPersonalMessage'] as {signPersonalMessage(input:object):Promise<{signature:string}>};
      const {evidenceStorage}=await import('../evidence/storage');
      const storage=evidenceStorage(m.packageId,documents.servers,documents.profile);
      const session=await storage.authorizeRead(context,row.document,row.version,documents.agreement,'','',documents.wallet,
        async message=>(await feature.signPersonalMessage({message,account})).signature,documents);
      const bytes=await storage.readPortable(a.walrusBlobId,a.walrusBlobObjectId,context,{...a,protectedBlobDigest:m.protectedBlobDigest},session.sessionKey,session.approvalTransaction);
      const url=URL.createObjectURL(new Blob([new Uint8Array(bytes)],{type:'application/octet-stream'}));bytes.fill(0);
      const link=document.createElement('a');link.href=url;link.download='case-evidence-v'+row.version;link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);setStatus('Document integrity verified. Download started.');
    }catch(e){setStatus((e as Error).message);}finally{setBusy(false);}
  }
  async function load(){
    setBusy(true);
    try{setDirectory(await post('arbitrators',{}));setStatus('Directory refreshed.');}
    catch(e){setDirectory(undefined);setStatus((e as Error).message);}finally{setBusy(false);}
  }
  async function sign(endpoint:string,payload:object){
    setBusy(true);
    try{
      const op=await post(endpoint,payload);
      setOperation(op.operationId);
      if(op.state!=='UNSIGNED'){setStatus('Existing operation · '+op.state);return;}
      const wallet=getWallets().get().find(w=>'sui:signAndExecuteTransaction' in w.features&&w.accounts.some(a=>a.address===op.wallet&&a.chains.includes('sui:testnet')));
      const account=wallet?.accounts.find(a=>a.address===op.wallet&&a.chains.includes('sui:testnet'));
      if(!wallet||!account)throw Error('Connect your signed-in Testnet wallet to continue.');
      const path='operations/'+op.operationId;
      const released=await post(path,{release:true});
      const feature=wallet.features['sui:signAndExecuteTransaction'] as {signAndExecuteTransaction(input:object):Promise<{digest:string}>};
      const result=await feature.signAndExecuteTransaction({account,chain:'sui:testnet',transaction:{toJSON:async()=>released.transaction}});
      await post(path,{digest:result.digest});setStatus('Submitted. Check the operation for checkpoint confirmation.');
    }catch(e){setStatus((e as Error).message+' Check operation history before retrying.');}finally{setBusy(false);}
  }
  return <main className="page identity-page"><section className="identity-panel"><header><a href="/delivery">Delivery workspace</a>
    <h1>Dispute resolution</h1></header>
    {location&&<section><h2>Delivery case</h2>{location.side==='buyer'&&<a href={'/intelligence?'+new URLSearchParams({org:location.organization,award:location.award})}>Review award intelligence</a>}<button disabled={busy} onClick={refreshCase}>Refresh case</button>
    {view&&<><p>{!view.current?'Ready to file':view.current.settled?'Settled':view.current.decision?'Decision recorded':view.current.round===0?'Primary proceedings':'Alternate proceedings'}</p>
    {view.current&&<dl><dt>Disputed reserve</dt><dd>{view.current.held} MIST</dd><dt>Supplier allocation</dt><dd>{view.current.supplierMist} MIST</dd>
      <dt>Buyer allocation</dt><dd>{view.current.buyerMist} MIST</dd><dt>Voting deadline</dt><dd>{new Date(Number(view.current.deadline)).toLocaleString()}</dd>
      {view.current.decision&&<><dt>Appeal deadline</dt><dd>{new Date(Number(view.current.appealUntil)).toLocaleString()}</dd></>}</dl>}
    {!view.current&&<label>Evidence for this claim<select value={file} onChange={e=>setFile(e.target.value)}><option value="">Choose a recorded document</option>
      {files.map(f=><option key={f.id} value={f.id}>{f.category} · version {f.version}</option>)}</select></label>}
    {!view.current?.settled&&<button disabled={busy||(!view.current&&!file)||(view.current?Date.now()<(view.current.decision?Number(view.current.appealUntil):
      Number(view.current.deadline)+(view.current.round===1?1209600000:0)):false)} onClick={()=>sign(location.base,{award:location.award,lot:location.lot,
      stage:!view.current?'open':view.current.decision?'settle':view.current.round===0?'escalate':'default_buyer',...(!view.current?{evidenceId:file}:{})})}>
      {!view.current?'File dispute in wallet':view.current.decision?'Settle recorded decision':view.current.round===0?'Refer to alternate panel':'Apply agreed buyer fallback'}</button>}
    {view.current&&!view.current.settled&&<form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);
      void sign(location.base,{award:location.award,lot:location.lot,stage:(e.nativeEvent as SubmitEvent).submitter?.getAttribute('value'),
        evidenceId:f.get('document'),expires:String(new Date(String(f.get('expiry'))).getTime())});}}>
      <fieldset disabled={busy}><legend>Panel evidence access</legend><label>Recorded document<select name="document" required><option value="">Choose a document</option>
        {files.map(f=><option key={f.id} value={f.id}>{f.category} · version {f.version}</option>)}</select></label>
        <label>Disclosure expiry<input type="datetime-local" name="expiry" required/></label><button value="disclose">Authorize disclosure</button>
        <button value="withdraw_disclosure">Withdraw disclosure</button></fieldset></form>}
    {view.current?.decision&&!view.current.settled&&view.current.round===0&&Number(view.current.appealUntil)>Date.now()&&
      <form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void sign(location.base,{award:location.award,lot:location.lot,
        stage:'appeal_conflict',voter:f.get('voter'),evidenceId:f.get('evidence')});}}><fieldset disabled={busy}><legend>Appeal a recorded voter conflict</legend>
        <label>Panel member<select name="voter" required>{view.voters.map((v,i)=><option key={v} value={v}>Voter {i+1} · {v.slice(-8)}</option>)}</select></label>
        <label>Supporting evidence<select name="evidence" required>{files.map(f=><option key={f.id} value={f.id}>{f.category} · version {f.version}</option>)}</select></label>
        <button>Review appeal in wallet</button></fieldset></form>}
    {view.current?.round===1&&!view.current.decision&&Date.now()>=Number(view.current.deadline)&&Date.now()<Number(view.current.deadline)+1209600000&&
      <section><h3>Bilateral disposition</h3><form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void sign(location.base,{
        award:location.award,lot:location.lot,stage:'propose_joint',supplierMist:f.get('amount'),reason:f.get('reason')});}}>
        <fieldset disabled={busy}><legend>Propose a split of the disputed reserve</legend>
        <label>Supplier allocation in MIST<input name="amount" inputMode="numeric" pattern="0|[1-9][0-9]*" required/></label>
        <label>Reason<textarea name="reason" required maxLength={4000}/></label><button>Review proposal in wallet</button></fieldset></form>
        {view.offers.map(o=><article key={o.id}><p>Supplier {o.supplierMist} MIST · Buyer {o.buyerMist} MIST</p>
          <button disabled={busy} onClick={()=>sign(location.base,{award:location.award,lot:location.lot,stage:'countersign_joint',offerId:o.id})}>Countersign proposal</button></article>)}</section>}
    <details><summary>Case history and checkpoints</summary><ol>{view.history.map(h=><li key={h.id}>{h.stage.replaceAll('_',' ')} · {h.checkpoint?'Checkpoint '+h.checkpoint:'Awaiting confirmation'}</li>)}</ol></details></>}</section>}
    {award&&<section><h2>Award conflict declaration</h2><p>Award {award}</p>
      <button disabled={busy} onClick={()=>sign('panel/declarations',{award,conflict:false})}>Declare no conflict in wallet</button>
      <button disabled={busy} onClick={()=>sign('panel/declarations',{award,conflict:true})}>Record a conflict in wallet</button></section>}
    <section><h2>Panel appointments</h2>
      <button disabled={busy} onClick={async()=>{setBusy(true);try{setAppointments((await post('panel/cases',{})).cases);}
        catch(e){setAppointments(undefined);setStatus((e as Error).message);}finally{setBusy(false);}}}>Load assigned cases</button>
      {appointments?.length===0&&<p>No active appointments available for this wallet.</p>}
      {appointments?.map(c=><article key={c.id}><h3>{c.round===0?'Primary':'Alternate'} panel · delivery {c.lot.slice(-8)}</h3>
        <p>Protected reserve {c.held} MIST · {c.votes} votes recorded</p><p>Voting closes {new Date(Number(c.deadline)).toLocaleString()}</p>
        <button disabled={busy} onClick={async()=>{setDocuments(undefined);setBusy(true);try{setDocuments(await post('panel/cases',{caseId:c.id,documents:true}));}
          catch(e){setStatus((e as Error).message);}finally{setBusy(false);}}}>Review disclosed evidence</button>
        {documents?.caseId===c.id&&<section><h4>Disclosed documents</h4>{!documents.documents.length&&<p>No current disclosures.</p>}
          {documents.documents.map(d=><button disabled={busy} key={d.id} onClick={()=>retrieve(d)}>Download {d.category} · version {d.version}</button>)}</section>}
        {c.canVote&&<form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);
          void sign('panel/cases',{caseId:c.id,supplierMist:String(f.get('supplier')),reason:String(f.get('reason'))});}}>
          <fieldset disabled={busy}><legend>Propose an allocation</legend><label>Supplier allocation in MIST<input name="supplier" inputMode="numeric" pattern="0|[1-9][0-9]*" required/></label>
          <p>The buyer receives the remainder. Two panel members must agree on both the split and the reason.</p>
          <label>Decision reason<textarea name="reason" required maxLength={4000}/></label><button>Review vote in wallet</button></fieldset></form>}</article>)}</section>
    <h2>Arbitrator admissions</h2><p>Review synthetic Testnet identities and manage admission to the panel directory.</p>
    <button disabled={busy} onClick={load}>Refresh directory</button><p role="status">{status}</p>
    {operation&&<button disabled={busy} onClick={async()=>{try{const r=await post('operations/'+operation,{});setStatus(r.state+(r.checkpoint?' · checkpoint '+r.checkpoint:''));}catch(e){setStatus((e as Error).message);}}}>Check operation</button>}
    {directory&&<section><h2>{directory.role==='APPLICANT'?'Your admission':'Identity reviews'}</h2>
      {!directory.candidates.length&&<p>No synthetic identity records are assigned to this wallet.</p>}
      {directory.candidates.map(c=><article key={c.wallet}><h3>{c.label}</h3><p>{c.status.replaceAll('_',' ')} · expires {new Date(Number(c.expiry)).toLocaleDateString()}</p>
      <details><summary>Identity binding</summary><code>{c.wallet}</code></details>
      <fieldset disabled={busy}><legend>Wallet actions</legend>{(c.status==='AWAITING_ADMISSION'?
        [directory.role==='APPLICANT'?'request':directory.role==='REGISTRAR'?'attest':'countersign'] as const:
        directory.role==='APPLICANT'||['REVOKED','IDENTITY_MISMATCH'].includes(c.status)?[]:c.status==='SUSPENDED'?['revoke'] as const:['suspend','revoke'] as const)
        .map(a=><button key={a} onClick={()=>sign('arbitrators',{candidate:c.wallet,action:a})}>{labels[a]}</button>)}</fieldset></article>)}</section>}
    </section></main>;
}
