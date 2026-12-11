import {sealProfile} from '@suiprocure/contracts';

export function evidenceSealConfig() {
  const profile = process.env.SUI_TESTNET_SEAL_PROFILE ?? 'independent-v1';
  const servers = (process.env.SUI_TESTNET_SEAL_SERVER_IDS ?? '').split(',');
  try {
    sealProfile(profile, servers);
    return {profile, servers};
  } catch {
    return undefined;
  }
}
