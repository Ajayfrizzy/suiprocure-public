import {amendmentReceipt,type Amendment} from './amendments.js';
import {SuiGraphQLClient} from '@mysten/sui/graphql';
import {Transaction,TransactionDataBuilder} from '@mysten/sui/transactions';
import {agreementLayout,typedCommitment} from './agreement.js';
import {caseLayout} from './dispute.js';
import {escrowType} from './finance.js';
import {canonicalEvidence,TESTNET_ORIGINAL_PACKAGE,TESTNET_V2_PACKAGE} from '@suiprocure/contracts';
import {createHash} from 'node:crypto';

export const genesis='69WiPg3DAQiwdxfncX6wYQ2siKwAe6L9BZthQea3JNMD';
export const originalPackage=TESTNET_ORIGINAL_PACKAGE;
const address=/^0x[0-9a-f]{64}$/;
const digest=/^[1-9A-HJ-NP-Za-km-z]{43,44}$/;
const eventNames=['escrow::AmendmentObserved','terms::AgreementRatified','terms::ShipmentDispatched','delivery::DeliveryObserved','delivery::AcceptanceRecorded',
  'escrow::FinancialEvent','dispute::CaseEvent','evidence::ManifestRecorded','organization::RecoveryNotice'];
export type Reference={version:1;network:'sui:testnet';packageId:string;transaction:string;agreement?:string;
  signer?:string;event?:string;eventDigest?:string;termsDigest?:string;checkpoint?:string};
export function parseReference(input:unknown):Reference{
  if(!input||typeof input!=='object'||Array.isArray(input))throw Error('Expected a verification package');
  const r=input as Reference;
  const allowed=['version','network','packageId','transaction','agreement','signer','event','eventDigest','termsDigest','checkpoint'];
  if(Object.keys(r).some(k=>!allowed.includes(k))||r.version!==1||r.network!=='sui:testnet'||
    typeof r.packageId!=='string'||!address.test(r.packageId)||typeof r.transaction!=='string'||!digest.test(r.transaction)||
    [r.agreement,r.signer].some(v=>v!==undefined&&(typeof v!=='string'||!address.test(v)))||
    (r.event!==undefined&&!eventNames.includes(r.event))||
    (r.eventDigest!==undefined&&(!r.event||!/^sha256:[0-9a-f]{64}$/.test(r.eventDigest)))||
    (r.termsDigest!==undefined&&(!r.agreement||!/^[0-9a-f]{64}$/.test(r.termsDigest)))||
    (r.checkpoint!==undefined&&!/^(0|[1-9][0-9]{0,15})$/.test(r.checkpoint)))throw Error('Unsupported verification package or invalid reference');
  return r;
}
// Only direct single-call receipts can attribute an emitted event to a particular entry point.
const guards:Record<string,string[]> = {
 'terms::AgreementRatified':['terms::ratify','terms::ratify_with_panel'],
 'terms::ShipmentDispatched':['terms::dispatch'],
 'delivery::DeliveryObserved':['delivery::receive','delivery::inspect','delivery::challenge','delivery::submit_evidence'],
 'delivery::AcceptanceRecorded':['delivery::accept_undisputed'],
 'evidence::ManifestRecorded':['evidence::record'],
 'escrow::FinancialEvent':['escrow::fund','escrow::payout','escrow::refund_unused','escrow::close'],
 'dispute::CaseEvent':['dispute::open','dispute::cast','dispute::appeal_conflict','dispute::countersign_joint','dispute::disclose','dispute::withdraw_disclosure']
};
type ChainEvent={contents:{type:{repr:string};json:Record<string,unknown>}};
type Receipt={genesis:{digest:string};transaction:null|{transactionBcs:string;effects:null|{status:string;
  objectChanges?:{nodes:{outputState:null|{address:string;asMoveObject?:{contents:{type:{repr:string};bcs:string}}}}[]};checkpoint:{sequenceNumber:number;digest:string};events:{nodes:ChainEvent[];pageInfo:{hasNextPage:boolean}}}}};
export function chainReader(url=process.env.SUIPROCURE_PROOF_GRAPHQL??'https://graphql.testnet.sui.io/graphql'){
  const client=new SuiGraphQLClient({network:'testnet',url});
  return async(transaction:string)=>{
    const result=await client.query<Receipt>({query:`query($digest:String!){genesis:checkpoint(sequenceNumber:0){digest}
      transaction(digest:$digest){transactionBcs effects{status checkpoint{sequenceNumber digest}
      objectChanges(first:50){nodes{outputState{address asMoveObject{contents{type{repr} bcs}}}}} events(first:50){nodes{contents{type{repr} json}} pageInfo{hasNextPage}}}}}`,variables:{digest:transaction},signal:AbortSignal.timeout(6000)});
    if(result.errors?.length||!result.data)throw Error('Independent reader unavailable');
    return result.data;
  };
}
type Status='PASS'|'FAIL'|'UNKNOWN';
export async function verifyReference(input:unknown,read=chainReader()){
  const ref=parseReference(input);
  const checks:Record<string,Status>={chain:'UNKNOWN',package:'UNKNOWN',checkpoint:'UNKNOWN',execution:'UNKNOWN',
    attribution:'UNKNOWN',authorization:'UNKNOWN',event:'UNKNOWN',integrity:'UNKNOWN',availability:'UNKNOWN',financialConservation:'UNKNOWN',commercialCommitment:'UNKNOWN',bilateralRatification:'UNKNOWN',beneficiaryAllocation:'UNKNOWN'};
  const observations:{type:string;fields:Record<string,unknown>}[]=[];
  const report={version:1,reference:ref,checkedAt:new Date().toISOString(),checks,observations,physical_truth:'NOT_PROVEN_BY_PROTOCOL'};
  const pkg=ref.packageId;
  const amendment=ref.event==='escrow::AmendmentObserved';
  if(pkg!==originalPackage&&pkg!==TESTNET_V2_PACKAGE&&!(amendment&&pkg===process.env.SUI_TESTNET_ESCROW_PACKAGE_ID)){checks.package='FAIL';return report;}
  try{
    const data=await read(ref.transaction);
    if(!data.genesis?.digest)return report;
    checks.chain=data.genesis.digest===genesis?'PASS':'FAIL';
    if(checks.chain==='FAIL')return report;
    const tx=data.transaction,fx=tx?.effects,cp=fx?.checkpoint;
    if(!tx||!fx||!cp||!digest.test(cp.digest)||!Number.isSafeInteger(cp.sequenceNumber)||cp.sequenceNumber<0)return report;
    const bytes=Buffer.from(tx.transactionBcs,'base64');
    if(TransactionDataBuilder.getDigestFromBytes(bytes)!==ref.transaction||
      (ref.checkpoint!==undefined&&String(cp.sequenceNumber)!==ref.checkpoint)){checks.checkpoint='FAIL';return report;}
    checks.checkpoint='PASS';
    checks.execution=fx.status==='SUCCESS'?'PASS':fx.status==='FAILURE'?'FAIL':'UNKNOWN';
    if(checks.execution!=='PASS')return report;
    const actual=Transaction.from(bytes).getData();
    if(ref.signer)checks.attribution=actual.sender===ref.signer?'PASS':'FAIL';
    const events=fx.events.nodes.filter(e=>e.contents.type.repr.startsWith(pkg+'::')&&
      eventNames.includes(e.contents.type.repr.slice(pkg.length+2)));
    if(events.length||actual.commands.some(c=>c.MoveCall?.package===pkg))checks.package='PASS';
    else if(!fx.events.pageInfo.hasNextPage)checks.package='FAIL';
    for(const {contents} of events){
      const type=contents.type.repr.slice(pkg.length+2),fields=contents.json;
      const agreement=type==='escrow::AmendmentObserved'?(fields.terms as Amendment)?.agreement:fields.agreement;
      if(ref.event&&type!==ref.event||ref.agreement&&agreement!==ref.agreement)continue;
      if(ref.eventDigest&&'sha256:'+createHash('sha256').update(canonicalEvidence(fields)).digest('hex')!==ref.eventDigest)continue;
      observations.push({type,fields});
    }
    if(ref.event||ref.agreement)checks.event=observations.length?'PASS':fx.events.pageInfo.hasNextPage?'UNKNOWN':'FAIL';
    const call=actual.commands.length===1?actual.commands[0]?.MoveCall:undefined;
    if(call?.package===pkg&&ref.event&&ref.signer&&checks.event==='PASS'&&
       guards[ref.event]?.includes(call.module+'::'+call.function)){
      checks.authorization=checks.attribution==='PASS'&&observations.every(({fields})=>
        (fields.signer??fields.actor??actual.sender)===actual.sender)?'PASS':'FAIL';
    }
    const states=fx.objectChanges?.nodes.flatMap(n=>n.outputState?[n.outputState]:[])??[];
    if(amendment&&ref.termsDigest&&ref.signer&&observations.length===1){
      const f=observations[0]!.fields,t=f.terms as Amendment;
      const stage=['','propose','inspect','activate'][Number(f.stage)];
      const result=amendmentReceipt({stage:stage??'',commitment:ref.termsDigest,proposal:null},ref.signer,
        [{sender:{address:actual.sender??''},contents:{type:{repr:pkg+'::escrow::AmendmentObserved'},json:f}}],pkg);
      checks.commercialCommitment=result?'PASS':'FAIL';
      const calls=actual.commands.filter(c=>c.MoveCall);
      const fn=stage==='inspect'?'consent_amendment':stage+'_amendment';
      const direct=calls.length===1&&calls[0]?.MoveCall?.package===pkg&&calls[0].MoveCall.module==='escrow'&&calls[0].MoveCall.function===fn&&
        actual.commands.every(c=>c.MoveCall||c.SplitCoins);
      checks.authorization=direct&&result&&checks.attribution==='PASS'?'PASS':'FAIL';
      if(stage==='activate'&&result&&direct){
        const output=states.find(s=>s.address===t.escrow)?.asMoveObject?.contents;
        if(output?.type.repr===pkg+'::escrow::Escrow'){
          const vault=escrowType.fromBase64(output.bcs),b=result.balances;
          checks.financialConservation=vault.id===t.escrow&&vault.schedule.agreement===t.agreement&&
            vault.principal===b.principal&&vault.funds===b.locked&&vault.paid===b.paid&&vault.refunded===b.refunded?'PASS':'FAIL';
          checks.bilateralRatification=checks.authorization;
        }
      }
    }
    for(const o of observations){
      const state=states.find(s=>s.address===(o.type==='terms::AgreementRatified'?o.fields.agreement:o.fields.case_id));
      const contents=state?.asMoveObject?.contents;
      if(!contents)continue;
      if(o.type==='terms::AgreementRatified'&&contents.type.repr===pkg+'::terms::Agreement'){
        const a=agreementLayout.fromBase64(contents.bcs),terms=Buffer.from(a.digest).toString('hex');
        const bound=a.id===state?.address&&a.buyer===o.fields.buyer&&a.supplier===o.fields.supplier&&a.buyer!==a.supplier&&
          a.award.length===16&&a.digest.length===32&&(!ref.termsDigest||terms===ref.termsDigest)&&
          typedCommitment(a.buyer,a.supplier,Buffer.from(a.award),a.amount_mist,terms)===Buffer.from(a.commitment).toString('hex');
        checks.commercialCommitment=bound?'PASS':'FAIL';
        checks.bilateralRatification=bound&&a.buyer_signer===actual.sender&&a.supplier_signer!==a.buyer_signer?'PASS':'FAIL';
      }
      if(o.type==='dispute::CaseEvent'&&o.fields.action===5&&contents.type.repr===pkg+'::dispute::Case'){
        const c=caseLayout.fromBase64(contents.bcs);
        const escrow=states.find(s=>s.address===c.escrow)?.asMoveObject?.contents;
        if(escrow?.type.repr!==pkg+'::escrow::Escrow')continue;
        const vault=escrowType.fromBase64(escrow.bcs);
        const payments=events.filter(e=>e.contents.type.repr===pkg+'::escrow::FinancialEvent').map(e=>e.contents.json);
        const paid=(action:number,recipient:string,amount:string)=>payments.filter(f=>f.action===action&&f.agreement===c.agreement&&
          f.principal===vault.principal&&f.locked===vault.funds&&f.paid===vault.paid&&f.refunded===vault.refunded&&f.escrow===vault.id&&f.amount===amount&&f.recipient===recipient&&f.actor===actual.sender).length===1;
        checks.beneficiaryAllocation=payments.length===2&&c.ballot.provisional.length===32&&typeof o.fields.at==='string'&&
          BigInt(o.fields.at)>=BigInt(c.ballot.appeal_until)&&BigInt(vault.principal)===BigInt(vault.paid)+BigInt(vault.refunded)+BigInt(vault.funds)&&c.settled&&c.id===state?.address&&c.agreement===o.fields.agreement&&vault.schedule.agreement===c.agreement&&
          vault.id===c.escrow&&BigInt(c.held)===BigInt(c.buyer_mist)+BigInt(c.supplier_mist)&&
          paid(5,vault.schedule.supplier_recipient,c.supplier_mist)&&paid(6,vault.schedule.buyer_recipient,c.buyer_mist)?'PASS':'FAIL';
      }
    }
    const ledger=observations.filter(o=>o.type==='escrow::FinancialEvent');
    if(ledger.length)checks.financialConservation=ledger.every(({fields})=>{
      const amounts=['principal','paid','refunded','locked'].map(k=>fields[k]);
      if(!amounts.every(v=>typeof v==='string'&&/^(0|[1-9]\d{0,19})$/.test(v)))return false;
      const [principal,paid,refunded,locked]=amounts.map(v=>BigInt(String(v)));
      return principal===paid!+refunded!+locked!;
    })?'PASS':'FAIL';
  }catch{/* Missing independent observations remain UNKNOWN. */}
  return report;
}
