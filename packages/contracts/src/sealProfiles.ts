// Reviewed Sui Testnet profiles. Profile names travel separately from envelope bytes.
export const committeeV1 = {
  version: 'committee-v1',
  objectId: '0xb012378c9f3799fb5b1a7083da74a4069e3c3f1c93de0b27212a5799ce1e1e98',
  aggregatorUrl: 'https://seal-aggregator-testnet.mystenlabs.com',
  evidencePolicy: 'Encrypted version-bound documents; Walrus certified ciphertext; committee-v1 Testnet Seal service 0xb012378c9f3799fb5b1a7083da74a4069e3c3f1c93de0b27212a5799ce1e1e98 via https://seal-aggregator-testnet.mystenlabs.com, one outer service and three of five internal members; custody, receipt and inspection use distinct attestations.',
  policyDigest: 'sha256:5fc9e248bd830ea5221455026b989080e1e35809d586f680b4408cf0f35554d4',
  internalThreshold: 3,
  members: 5,
  // SHA-256 of the on-chain V2 record, including threshold, roster and public keys.
  publicKeyHash: '07ed79804a0c5f74dd4dbb9a78cfa23ed91b95096cdd7d02d7be4a3540a234c6',
  recordHash: 'd276448a3f53daf28bcd3f9139644fc9c5468eb416db0098146c9661c4bb2714',
} as const;

export const independentServers = [
  '0x73d05d62c18d9374e3ea529e8e0ed6161da1a141a94d3f76ae3fe4e99356db75',
  '0x6068c0acb197dddbacd4746a9de7f025b2ed5a5b6c1b1ab44dade4426d141da2',
  '0x4cded1abeb52a22b6becb42a91d3686a4c901cf52eee16234214d0b5b2da4c46',
] as const;

export function sealProfile(version: string, ids: readonly string[]) {
  if (version === committeeV1.version && ids.length === 1 && ids[0] === committeeV1.objectId) {
    return {version, threshold: 1, servers: [{objectId: committeeV1.objectId, aggregatorUrl: committeeV1.aggregatorUrl, weight: 1}]};
  }
  if (version === 'independent-v1' && ids.length === 3 && independentServers.every(id => ids.includes(id))) {
    return {version, threshold: 2, servers: ids.map(objectId => ({objectId, weight: 1}))};
  }
  throw Error('Untrusted Seal profile');
}

export function matchesSealPolicy(profile: string, policyDigest: string) {
  return (profile === committeeV1.version) === (policyDigest === committeeV1.policyDigest);
}

export const historicalPolicyDigest = 'sha256:4bbbc6a24145501964803ab0e8824955be722800f3d7c91deb6a8d1bc96e4aa3';

export function sealWriteVersion(profile: string, policyDigest: string, unfinishedHistoricalUpload = false) {
  if (profile === committeeV1.version && policyDigest === committeeV1.policyDigest) return committeeV1.version;
  if ((profile === committeeV1.version || profile === 'independent-v1') &&
      unfinishedHistoricalUpload && policyDigest === historicalPolicyDigest) return 'independent-v1';
  return undefined;
}
