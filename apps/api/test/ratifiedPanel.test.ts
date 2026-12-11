import {createHash} from 'node:crypto';
import {describe, expect, it} from 'vitest';
import {canonical, ratifiedPanel} from '../src/commercial.js';

const address = (n: number) => '0x' + n.toString(16).padStart(64, '0');
const policy = {
  trust: address(7), primary: [1, 2, 3].map(address), alternate: [4, 5, 6].map(address),
  quorum: 2, decisionWindowMs: '604800000', appealWindowMs: '259200000',
  alternateWindowMs: '1209600000', bilateralWindowMs: '1209600000',
  fallback: 'DISPUTED_BUYER_REFUND', exchangeMs: '86400000'
};
function terms(resolutionPolicy: typeof policy) {
  return {resolutionPolicy, resolutionPolicyDigest: 'sha256:' +
    createHash('sha256').update(canonical(resolutionPolicy)).digest('hex')};
}
describe('panel ratification', () => {
  it('retains the legacy agreement path', () => expect(ratifiedPanel({})).toBeUndefined());
  it('preserves signed panel ordering and duration', () => {
    expect(ratifiedPanel(terms(policy))).toEqual({trust: policy.trust,
      wallets: [...policy.primary, ...policy.alternate], exchangeMs: policy.exchangeMs});
  });
  it('rejects a substituted alternate', () => {
    expect(() => ratifiedPanel({...terms(policy), resolutionPolicy: {...policy, alternate: [8, 5, 6].map(address)}})).toThrow();
  });
  it('rejects overlapping rosters even with a matching digest', () => {
    expect(() => ratifiedPanel(terms({...policy, alternate: [1, 5, 6].map(address)}))).toThrow();
  });
  it('rejects an unsupported fallback even with a matching digest', () => {
    expect(() => ratifiedPanel(terms({...policy, fallback: 'SUPPLIER'}))).toThrow();
  });
});
