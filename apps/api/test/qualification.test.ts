import {expect,it} from 'vitest';
import {evaluateQualification,type ProcurementEvidence} from '../src/qualification.js';

const scope={buyer:'buyer',supplier:'supplier',rfqId:'rfq'};
const fixture:ProcurementEvidence={...scope,evidenceId:'synthetic-private-reference',credentialIssuer:'synthetic-issuer',
  issuerAuthorized:true,integrityVerified:true,attributionVerified:true,accessAuthorized:true,revoked:false,
  validFrom:0,expiresAt:4102444800000,approvalLimitMist:'9007199254740993'};
it.each([
  [{},'ELIGIBLE'],[{buyer:'other'},'UNVERIFIED'],[{supplier:'other'},'UNVERIFIED'],
  [{rfqId:'other'},'UNVERIFIED'],[{issuerAuthorized:false},'UNVERIFIED'],[{accessAuthorized:false},'UNVERIFIED'],
  [{integrityVerified:false},'UNVERIFIED'],[{attributionVerified:false},'UNVERIFIED'],
  [{revoked:true},'REVOKED'],[{expiresAt:1},'OUTSIDE_VALIDITY'],
  [{approvalLimitMist:'9007199254740992'},'EXCEEDS_APPROVAL_LIMIT'],
] as const)('evaluates synthetic credential %j as %s',async(change,status)=>{
  expect((await evaluateQualification(scope,'9007199254740993',async()=>({...fixture,...change}))).status).toBe(status);
});
it('fails closed without a reader',async()=>{
  expect((await evaluateQualification(scope,'1')).status).toBe('UNAVAILABLE');
});
