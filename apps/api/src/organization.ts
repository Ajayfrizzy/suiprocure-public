// A reader must return an atomic snapshot at the current finalized checkpoint.
// The application has no production registration or chain reader configured.
export type OrganizationSnapshot = {
  organization: string;
  packageId: string;
  network: 'sui:testnet';
  authorityId: string;
  generation: string;
  checkpoint: string;
  observedHead: string;
  status: 'finalized' | 'pending';
  active: boolean;
  controller: string;
  rotation?: string | null;
  members: {
    nonce?: string; permissions?: string; remainingMist?: string; wallet: string; generation: string; scope: string; role: string;
    expiresAt: number; status: 'invited' | 'accepted' | 'revoked';
  }[];
};

export type AuthorityReader = (organization: string) => Promise<OrganizationSnapshot | null>;

export function organizationView(snapshot: OrganizationSnapshot | null, organization: string,
  wallet: string, packageId: string, now: number) {
  if (!snapshot || snapshot.network !== 'sui:testnet' || snapshot.packageId !== packageId ||
      snapshot.status !== 'finalized' || !/^\d+$/.test(snapshot.checkpoint) ||
      snapshot.observedHead !== snapshot.checkpoint || snapshot.organization !== organization) {
    return {status:503, body:{state:'AWAITING_VERIFICATION'}};
  }
  const roles = new Set(['ORG_ADMIN','BUYER_APPROVER','SUPPLIER_APPROVER','CARRIER_AGENT',
    'RECEIVING_OFFICER','INSPECTOR','ARBITRATOR','AUDITOR']);
  const membership = snapshot.members.find(member =>
    member.wallet === wallet && member.scope === snapshot.authorityId && roles.has(member.role) &&
    member.generation === snapshot.generation && member.expiresAt > now && member.status === 'accepted');
  const controller = wallet === snapshot.controller;
  if (snapshot.active && !controller && !membership) {
    const invitations = snapshot.members.filter(member => member.wallet === wallet &&
      member.status === 'invited' && member.generation === snapshot.generation && member.expiresAt > now)
      .map(({nonce,role,scope,expiresAt}) => ({nonce,role,scope,expiresAt}));
    if (invitations.length || snapshot.rotation === wallet) return {status:200,body:{state:'ACTION_AVAILABLE',
      generation:snapshot.generation,invitations,rotation:snapshot.rotation === wallet}};
  }
  if (!snapshot.active || (!controller && !membership)) return {status:403, body:{state:'ACCESS_DENIED'}};
  return {status:200, body:{state:'FINALIZED', organization, authorityId:snapshot.authorityId,
    checkpoint:snapshot.checkpoint, generation:snapshot.generation, role:controller ? 'ORG_OWNER' : membership!.role,
    members:controller || membership?.role === 'ORG_ADMIN' ? snapshot.members : undefined}};
}
