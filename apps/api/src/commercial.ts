import {createHash} from 'node:crypto';

// The manifest schema uses exact decimal strings and positive safe integer version fields.
export function canonical(value:unknown):string {
  if(typeof value==='string'){
    if(/[\uD800-\uDFFF]/u.test(value))throw Error('Invalid Unicode');
    return JSON.stringify(value);
  }
  if(value===null || typeof value==='boolean' || Number.isSafeInteger(value))return JSON.stringify(value);
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(typeof value==='object' && Object.getPrototypeOf(value)===Object.prototype){
    const obj=value as Record<string,unknown>;
    return '{'+Object.keys(obj).sort().map(key=>canonical(key)+':'+canonical(obj[key])).join(',')+'}';
  }
  throw Error('Unsupported canonical value');
}
export function commercialDigest(bytes:string){
  return createHash('sha256').update('suiprocure.commercial.v1\n').update(bytes,'utf8').digest('hex');
}
/** The private preimage is included only on fresh, panel-aware terms. */
export function ratifiedPanel(terms: Record<string, unknown>) {
  if (!Object.hasOwn(terms, 'resolutionPolicy')) return;
  const p = terms.resolutionPolicy as Record<string, unknown>;
  const digest = createHash('sha256').update(canonical(p)).digest('hex');
  const address = (v: unknown): v is string =>
    typeof v === 'string' && /^0x[0-9a-f]{64}$/.test(v) && BigInt(v) !== 0n;
  const roster = (v: unknown): v is string[] =>
    Array.isArray(v) && v.length === 3 && v.every(address);
  if (terms.resolutionPolicyDigest !== 'sha256:' + digest ||
      !address(p.trust) || !roster(p.primary) || !roster(p.alternate) ||
      new Set([...p.primary, ...p.alternate]).size !== 6 ||
      p.quorum !== 2 || p.decisionWindowMs !== '604800000' ||
      p.appealWindowMs !== '259200000' || p.alternateWindowMs !== '1209600000' ||
      p.bilateralWindowMs !== '1209600000' || p.fallback !== 'DISPUTED_BUYER_REFUND' ||
      typeof p.exchangeMs !== 'string' || !/^[1-9][0-9]{0,15}$/.test(p.exchangeMs) ||
      Object.keys(p).length !== 10) throw Error('Unsupported or mismatched resolution policy');
  return {trust: p.trust, wallets: [...p.primary, ...p.alternate], exchangeMs: p.exchangeMs};
}
export function parseCommercialTerms(raw:string,totalMist:string) {
  const t=JSON.parse(raw);
  // Requiring the canonical wire representation also detects duplicate JSON keys.
  if(canonical(t)!==raw)throw Error('Commercial terms require canonical JSON');
  for(const field of ['deliveryLocationCommitment','inspectionPolicyDigest','acceptancePolicyDigest',
    'settlementPolicyDigest','resolutionPolicyDigest','evidencePolicyDigest','cancellationPolicyDigest']){
    if(!/^sha256:[a-f0-9]{64}$/.test(t[field]))throw Error('Missing policy commitment');
  }
  if(t.currency!=='SUI'||t.currencyPrecision!==9||typeof t.partialShipmentsAllowed!=='boolean'||
    !Array.isArray(t.lines)||!t.lines.length)throw Error('Invalid commercial terms');
  function amount(value:unknown){
    if(typeof value!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(value)||BigInt(value)>2n**64n-1n)throw Error('Invalid u64');
    return BigInt(value);
  }
  const ids=new Set<string>();let sum=amount(t.taxMist)+amount(t.feesMist);
  for(const line of t.lines){
    if(typeof line.lineId!=='string'||!line.lineId||ids.has(line.lineId)||typeof line.unitCode!=='string'||!line.unitCode||
      !/^sha256:[a-f0-9]{64}$/.test(line.specificationCommitment)||amount(line.quantity)===0n)throw Error('Invalid commercial line');
    ids.add(line.lineId);sum+=amount(line.lineTotalMist);
  }
  if(sum!==amount(totalMist)||sum!==amount(t.totalMist)||amount(t.deliveryStartMs)>=amount(t.deliveryEndMs)||
    amount(t.inspectionWindowMs)===0n||amount(t.challengeWindowMs)===0n)throw Error('Commercial totals or windows differ');
  ratifiedPanel(t);
  return t;
}
