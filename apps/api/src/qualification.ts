// The evidence verifier and organization policy reader supply these facts out of band.
// HTTP clients cannot supply verification results or approval limits.
export type QualificationScope = { buyer:string; supplier:string; rfqId:string };
export type ProcurementEvidence = QualificationScope & {
  evidenceId:string;
  credentialIssuer:string;
  issuerAuthorized:boolean;
  integrityVerified:boolean;
  attributionVerified:boolean;
  accessAuthorized:boolean;
  revoked:boolean;
  validFrom:number;
  expiresAt:number;
  approvalLimitMist:string;
};
export type ProcurementEvidenceReader = (scope:QualificationScope)=>Promise<ProcurementEvidence|null>;

export async function evaluateQualification(scope:QualificationScope,totalMist:string,read?:ProcurementEvidenceReader){
  if(!read)return {status:'UNAVAILABLE'} as const;
  let record;
  try{record=await read(scope);}catch{return {status:'UNAVAILABLE'} as const;}
  if(!record)return {status:'UNVERIFIED'} as const;
  if(record.buyer!==scope.buyer||record.supplier!==scope.supplier||record.rfqId!==scope.rfqId||
    !record.evidenceId||!record.credentialIssuer||record.issuerAuthorized!==true||
    record.integrityVerified!==true||record.attributionVerified!==true||record.accessAuthorized!==true)
    return {status:'UNVERIFIED'} as const;
  if(record.revoked!==false)return {status:'REVOKED'} as const;
  const now=Date.now();
  if(!Number.isSafeInteger(record.expiresAt)||!Number.isSafeInteger(record.validFrom)||
    record.validFrom>now||record.expiresAt<=now)return {status:'OUTSIDE_VALIDITY'} as const;
  const mist=/^(0|[1-9][0-9]{0,19})$/;
  if(!mist.test(record.approvalLimitMist)||!mist.test(totalMist)||
    BigInt(record.approvalLimitMist)>18446744073709551615n||BigInt(totalMist)>BigInt(record.approvalLimitMist))
    return {status:'EXCEEDS_APPROVAL_LIMIT'} as const;
  return {status:'ELIGIBLE',evidenceId:record.evidenceId,issuer:record.credentialIssuer,expiresAt:record.expiresAt} as const;
}
