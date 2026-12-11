'use client';

import {useEffect,useState} from 'react';

type Row = {id:string;organization:string;action:string;state:string;createdAt:string};
const labels:Record<string,string> = {
  UNSIGNED:'Awaiting signature', POSSIBLY_SUBMITTED:'Possibly submitted · checking chain history',
  PENDING:'Submitted · awaiting verified confirmation', CONFIRMED_AND_PROJECTED:'Confirmed and projected',
  EXPIRED_UNSIGNED:'Expired before wallet release', FAILED:'Execution failed', UNRESOLVED:'Unresolved',
  CANCELED:'Wallet reported cancellation', REJECTED:'Receipt rejected',
};

export function OperationHistory() {
  const [page,setPage]=useState<{wallet:string;operations:Row[];next:string|null}>();
  const [cursor,setCursor]=useState('');
  const [revision,setRevision]=useState(0);
  const [message,setMessage]=useState('');
  useEffect(()=>{
    const abort=new AbortController();
    async function load() {
      try {
        const reply=await fetch('/v1/auth/operations',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify(cursor?{before:cursor}:{}),signal:abort.signal});
        if(!reply.ok) throw new Error(reply.status===401?'Sign in to see your operation history.':'History unavailable.');
        const result=await reply.json();
        if(!abort.signal.aborted){setPage(result);setMessage('');}
      } catch(error) {
        if(!abort.signal.aborted){setPage(undefined);setMessage(error instanceof Error?error.message:'History unavailable.');}
      }
    }
    void load();
    return ()=>abort.abort();
  },[cursor,revision]);
  return <section><h2>Your wallet operations</h2>
    <button type="button" onClick={()=>{setCursor('');setRevision(value=>value+1);}}>Refresh history</button>
    <p role="status">{message}</p>
    {page && <><p>Signed in as {page.wallet}</p>{page.operations.map(row=><article key={row.id}>
      <h3>{row.action.replaceAll('_',' ')}</h3><p>{row.organization} · {labels[row.state] ?? row.state}</p>
      <time dateTime={row.createdAt}>{new Date(row.createdAt).toLocaleString()}</time>
      {row.state==='UNRESOLVED' && <form onSubmit={async event=>{
        event.preventDefault();
        const digest=new FormData(event.currentTarget).get('digest');
        try {
          const reply=await fetch('/v1/auth/operations/'+row.id,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({digest})});
          if(!reply.ok)throw new Error();
          setRevision(value=>value+1);
        } catch {setMessage('Unable to attach this digest.');}
      }}><label>Transaction digest from wallet history <input name="digest" required pattern="[1-9A-HJ-NP-Za-km-z]{43,44}"/></label>
        <button>Verify existing transaction</button></form>}
    </article>)}{page.next && <button onClick={()=>setCursor(page.next!)}>Older operations</button>}</>}
  </section>;
}
