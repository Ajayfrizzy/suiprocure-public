/**
 * Shared transport boundary. All finalized agreement and escrow state remains on Sui.
 * Only non-authoritative status vocabulary belongs here in M0.
 */
export const NETWORK = 'testnet' as const;
export const TESTNET_ORIGINAL_PACKAGE = '0x6d686696497ba48b2daca629fc21c6c57595dff48ee40849212e189eff35fcfd';
export const TESTNET_V2_PACKAGE = '0xb7c2c0f1ee98b8d5fe464f7d6719cac6dc6d82242371fe2bedc770124e902c0c';

export const proofDimensions = [
  'integrity',
  'attribution',
  'availability',
  'authorization',
] as const;

export type ProofDimension = (typeof proofDimensions)[number];
export type ProofStatus = 'PASS' | 'FAIL' | 'UNKNOWN';

export type VerificationSummary = Record<ProofDimension, ProofStatus> & {
  physicalTruth: 'NOT_PROVEN_BY_PROTOCOL';
};

export function unknownVerification(): VerificationSummary {
  return {
    integrity: 'UNKNOWN',
    attribution: 'UNKNOWN',
    availability: 'UNKNOWN',
    authorization: 'UNKNOWN',
    physicalTruth: 'NOT_PROVEN_BY_PROTOCOL',
  };
}
export * from './evidence.js';
export * from './sealProfiles.js';
