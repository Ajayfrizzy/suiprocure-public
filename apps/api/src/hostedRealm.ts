// An explicit, operator-selected exception for the reviewed Testnet deployment only.
// NODE_ENV remains production. No real-world identity or Mainnet trust is enabled.
export const HOSTED_SYNTHETIC_MODE = 'synthetic-testnet-v1';
const pinned = {
  SUIPROCURE_TRUST_DOMAIN: 'synthetic-testnet',
  SUI_TESTNET_GENESIS_DIGEST: '69WiPg3DAQiwdxfncX6wYQ2siKwAe6L9BZthQea3JNMD',
  SUI_TESTNET_PACKAGE_ID: '0x6d686696497ba48b2daca629fc21c6c57595dff48ee40849212e189eff35fcfd',
  SUI_TESTNET_APPROVED_V2_PACKAGE_ID: '0xb7c2c0f1ee98b8d5fe464f7d6719cac6dc6d82242371fe2bedc770124e902c0c',
  SUI_TESTNET_REGISTRY_ID: '0xc686fa32366258c18e082ab321decfc19b1c626383c027fe6f541d4c02d77121',
  SUI_TESTNET_REGISTRAR: '0x52b86903d8cd8c8f094f45ee19f4d29cca49ce154e1bdd576241effff65a299e',
  SUI_TESTNET_VERIFIER: '0x9354fdd0234896c316f38f388e31a130fc242014f22a38e575325524e1d87d01',
  SUI_TESTNET_ISSUER_VERSION: '1',
  SUI_TESTNET_ARBITRATOR_PACKAGE_ID: '0xb7c2c0f1ee98b8d5fe464f7d6719cac6dc6d82242371fe2bedc770124e902c0c',
  SUI_TESTNET_ARBITRATOR_TRUST_ID: '0x010af1a5c157c8254196d5a1b1f71eff2c98eb23acb77908963f54c5369d52d6',
  QUALIFICATION_MODE: 'synthetic-testnet',
} as const;
function address(value: string | undefined): value is string {
  return typeof value === 'string' && /^0x[0-9a-f]{64}$/.test(value) && BigInt(value) !== 0n;
}
export function hostedSyntheticRealm(env: NodeJS.ProcessEnv): boolean {
  if (env.NODE_ENV !== 'production' || env.SUIPROCURE_HOSTED_REALM !== HOSTED_SYNTHETIC_MODE ||
      env.API_HOST !== '127.0.0.1' || !env.DATABASE_URL ||
      !Object.entries(pinned).every(([key, value]) => env[key] === value)) return false;
  try {
    const origin = new URL(env.WEB_ORIGIN ?? 'invalid:');
    if (origin.protocol !== 'https:' || origin.origin !== env.WEB_ORIGIN || origin.username || origin.password) return false;
    const db = new URL(env.DATABASE_URL);
    if (!['postgresql:', 'postgres:'].includes(db.protocol) || !db.hostname || db.pathname.length <= 1) return false;
  } catch { return false; }
  const registrar = env.SUI_TESTNET_ARBITRATOR_REGISTRAR;
  const verifier = env.SUI_TESTNET_ARBITRATOR_VERIFIER;
  const governance = env.QUALIFICATION_TESTNET_GOVERNANCE;
  return address(registrar) && address(verifier) && registrar !== verifier && address(governance) &&
    ![env.SUI_TESTNET_REGISTRAR, env.SUI_TESTNET_VERIFIER].includes(governance);
}
export function syntheticGovernanceAllowed(env: NodeJS.ProcessEnv): boolean {
  if (env.NODE_ENV === 'production' || env.SUIPROCURE_HOSTED_REALM !== undefined) return hostedSyntheticRealm(env);
  // Preserve existing local fixture/development behavior; callers still enforce their own trust checks.
  return true;
}
