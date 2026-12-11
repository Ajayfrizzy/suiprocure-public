import {expect,it,vi} from 'vitest';
import {registrationTrust} from '../src/registration.js';
import {qualificationConfig} from '../src/qualificationRegistry.js';
import {arbitratorState} from '../src/arbitrator.js';
const addr=(n:number)=>'0x'+n.toString(16).padStart(64,'0');
const valid={NODE_ENV:'production',SUIPROCURE_HOSTED_REALM:'synthetic-testnet-v1',API_HOST:'127.0.0.1',
  WEB_ORIGIN:'https://demo.example',DATABASE_URL:'postgresql://fixture.invalid/demo',
  SUIPROCURE_TRUST_DOMAIN:'synthetic-testnet',SUI_TESTNET_GENESIS_DIGEST:'69WiPg3DAQiwdxfncX6wYQ2siKwAe6L9BZthQea3JNMD',
  SUI_TESTNET_PACKAGE_ID:'0x6d686696497ba48b2daca629fc21c6c57595dff48ee40849212e189eff35fcfd',
  SUI_TESTNET_APPROVED_V2_PACKAGE_ID:'0xb7c2c0f1ee98b8d5fe464f7d6719cac6dc6d82242371fe2bedc770124e902c0c',
  SUI_TESTNET_REGISTRY_ID:'0xc686fa32366258c18e082ab321decfc19b1c626383c027fe6f541d4c02d77121',
  SUI_TESTNET_REGISTRAR:'0x52b86903d8cd8c8f094f45ee19f4d29cca49ce154e1bdd576241effff65a299e',
  SUI_TESTNET_VERIFIER:'0x9354fdd0234896c316f38f388e31a130fc242014f22a38e575325524e1d87d01',
  SUI_TESTNET_ISSUER_VERSION:'1',SUI_TESTNET_ARBITRATOR_PACKAGE_ID:'0xb7c2c0f1ee98b8d5fe464f7d6719cac6dc6d82242371fe2bedc770124e902c0c',
  SUI_TESTNET_ARBITRATOR_TRUST_ID:'0x010af1a5c157c8254196d5a1b1f71eff2c98eb23acb77908963f54c5369d52d6',
  SUI_TESTNET_ARBITRATOR_REGISTRAR:addr(1),SUI_TESTNET_ARBITRATOR_VERIFIER:addr(2),
  QUALIFICATION_MODE:'synthetic-testnet',QUALIFICATION_TESTNET_GOVERNANCE:addr(3)};
const settings={...valid,QUALIFICATION_BUYER_POLICIES:JSON.stringify({'019b0000-0000-7000-8000-000000000001':{category:'produce',limitMist:'10000000'}})};
it('permits the reviewed registration and qualification config only with an explicit production opt-in',()=>{
  expect(registrationTrust(settings).registry).toBe(settings.SUI_TESTNET_REGISTRY_ID);
  expect(qualificationConfig(settings)?.governance).toBe(settings.QUALIFICATION_TESTNET_GOVERNANCE);
  const denied={...settings,SUIPROCURE_HOSTED_REALM:undefined};
  expect(()=>registrationTrust(denied)).toThrow();
  expect(qualificationConfig(denied)).toBeUndefined();
});
it('fails closed for substituted Trust before any arbitration read',async()=>{
  for(const [key,value] of Object.entries({...settings,SUI_TESTNET_ARBITRATOR_TRUST_ID:addr(99)}))vi.stubEnv(key,value);
  try { await expect(arbitratorState(addr(6))).rejects.toThrow('Arbitrator trust unavailable'); }
  finally { vi.unstubAllEnvs(); }
});
