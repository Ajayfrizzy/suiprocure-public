import {createHmac} from 'node:crypto';
import {createServer} from 'node:https';
import {readFileSync} from 'node:fs';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {expect,it} from 'vitest';
import {relayProofs} from '../src/proofAudit.js';

it.skipIf(!process.env.M9_WEBHOOK_TLS_DIR)('delivers a signed retry to an independent loopback HTTPS receiver',async()=>{
  const dir=process.env.M9_WEBHOOK_TLS_DIR!;
  const secret='local-receiver-fixture-secret-only';
  const received:string[]=[];
  const signatures:boolean[]=[];
  const server=createServer({key:readFileSync(dir+'/key.pem'),cert:readFileSync(dir+'/cert.pem')},async(req,res)=>{
    const chunks:Buffer[]=[];
    for await(const chunk of req)chunks.push(Buffer.from(chunk));
    const body=Buffer.concat(chunks);
    const signature=createHmac('sha256',secret).update(String(req.headers['x-proof-timestamp'])+'.').update(body).digest('hex');
    signatures.push(signature===req.headers['x-proof-signature']);
    received.push(JSON.parse(body.toString()).id);
    res.writeHead(received.length===1?503:204).end();
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try{
    const env={SUIPROCURE_PROOF_WEBHOOK:'https://127.0.0.1:'+String((server.address() as AddressInfo).port),
      SUIPROCURE_PROOF_WEBHOOK_ORG:'00000000-0000-7000-8000-000000000004',SUIPROCURE_PROOF_WEBHOOK_SECRET:secret};
    let recorded=false;
    const db={$queryRaw:async()=>recorded?[]:[{id:env.SUIPROCURE_PROOF_WEBHOOK_ORG,digest:'fixture',checkpoint:7n}],
      $executeRaw:async()=>{recorded=true;}};
    await expect(relayProofs(db as never,env)).rejects.toThrow('Proof receiver unavailable');
    expect(recorded).toBe(false);
    await relayProofs(db as never,env);
    await relayProofs(db as never,env);
    expect(signatures).toEqual([true,true]);
    expect(received[1]).toEqual(received[0]);
  }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
