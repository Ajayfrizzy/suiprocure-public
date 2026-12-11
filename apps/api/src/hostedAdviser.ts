// A private, bounded inference adapter. No document text, wallet data, tools or actions.
export const HOSTED_MODEL='qwen3:4b-instruct-2507-q4_K_M';
export const HOSTED_PROVIDER='Qwen3 4B Instruct · hosted Ollama';
type Signal={index:number;category:string;priority:string;kind:string};
const categories=new Set(['Supplier eligibility','Delivery deadline','Late receipt','Inspection discrepancy','Evidence completeness','Storage verification','Dispute history']);
const priorities=new Set(['Review','Monitor','Information']);
const kinds=new Set(['Recorded fact','Missing information','Potential risk']);
let busy=false;
let lastStart=0;
async function json(url:URL,init:RequestInit,signal:AbortSignal):Promise<any>{
 const response=await fetch(url,{...init,signal,redirect:'error'});
 if(!response.ok||!response.body){await response.body?.cancel();throw Error('Inference service unavailable');}
 const reader=response.body.getReader();const chunks:Uint8Array[]=[];let bytes=0;
 try{for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>65536)throw Error('Inference response too large');chunks.push(part.value);}}
 finally{await reader.cancel();}
 return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
export async function hostedInference(rows:Signal[]):Promise<string>{
 const origin=new URL(process.env.SUIPROCURE_OLLAMA_ORIGIN??'invalid:');
 if(origin.protocol!=='http:'||!/^([a-z0-9-]+\.)+rumpty\.internal$/.test(origin.hostname)||origin.port!=='11434'||origin.origin!==process.env.SUIPROCURE_OLLAMA_ORIGIN)throw Error('Private inference origin required');
 const digest=process.env.SUIPROCURE_OLLAMA_DIGEST??'';
 if(!/^[a-f0-9]{64}$/.test(digest)||!digest.startsWith('0edcdef34593'))throw Error('Reviewed model digest required');
 if(!rows.length||rows.length>24||rows.some((r,i)=>r.index!==i||!categories.has(r.category)||!priorities.has(r.priority)||!kinds.has(r.kind)))throw Error('Invalid advisory input');
 if(busy||Date.now()-lastStart<3000)throw Error('Inference busy');
 busy=true;lastStart=Date.now();
 try{
  const signal=AbortSignal.timeout(20000);
  const models=await json(new URL('/api/tags',origin),{},signal);
  if(!Array.isArray(models.models)||!models.models.some((m:any)=>m.name===HOSTED_MODEL&&m.digest===digest&&!m.remote_model&&!m.remote_host))throw Error('Model identity mismatch');
  const allowed=rows.filter(r=>r.priority===rows[0]!.priority).map(r=>r.index);
  const context=rows.map(({index,category,priority,kind})=>({index,category,priority,kind}));
  const result=await json(new URL('/api/chat',origin),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:HOSTED_MODEL,stream:false,think:false,keep_alive:'5m',options:{temperature:0,seed:42,num_ctx:2048,num_predict:128},format:{type:'object',additionalProperties:false,required:['index','interpretation'],properties:{index:{type:'integer',enum:allowed},interpretation:{type:'string',maxLength:240}}},messages:[{role:'system',content:'Choose one highest priority observation. Give one optional concrete review step beginning with Consider. Use only the category. For eligibility review quote and credential; for inspection compare receipt and inspection evidence; for dispute review case timeline and submissions. Never infer causes, patterns, fraud, fault, legal conclusions or physical outcomes. Never instruct signing, payment or changes to orders. Return only the requested JSON.'},{role:'user',content:JSON.stringify(context)}]})},signal);
  if(result.model!==HOSTED_MODEL||result.done!==true||result.done_reason!=='stop'||typeof result.message?.content!=='string'||result.message.tool_calls?.length)throw Error('Invalid model response');
  const out=JSON.parse(result.message.content);
  if(!out||Object.keys(out).sort().join(',')!=='index,interpretation'||!allowed.includes(out.index)||typeof out.interpretation!=='string'||!/^Consider\s/i.test(out.interpretation)||out.interpretation.length>240||/[<>\u0000-\u001f]|https?:|\d|\b(pay|transfer|sign|approve|release funds|refund|execute|fraud|fault|guilty|must)\b/i.test(out.interpretation))throw Error('Invalid advisory recommendation');
  return JSON.stringify({index:out.index,interpretation:out.interpretation,provider:HOSTED_PROVIDER});
 }finally{busy=false;}
}
