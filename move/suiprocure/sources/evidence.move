module suiprocure::evidence;

use sui::clock::Clock;
use sui::table::{Self, Table};
use suiprocure::organization::{Self, Authority};
use suiprocure::terms::{Self, Agreement};

const E_SCOPE: u64 = 1;
const E_VERSION: u64 = 2;

public struct Document has key {
    id: UID,
    agreement: ID,
    owner: ID,
    owner_role: u8,
    version: u64,
    manifest: vector<u8>,
    context_digest: vector<u8>,
    access: Table<AccessKey,u64>,
}
public struct AccessKey has copy,drop,store { organization: ID, wallet: address, version: u64 }
public struct ManifestRecorded has copy,drop {
    document: ID, agreement: ID, version: u64, previous: vector<u8>, manifest: vector<u8>, signer: address
}

fun party(agreement: &Agreement, org: &Authority): u8 {
    let (buyer,supplier)=terms::evidence_parties(agreement);
    if(object::id(org)==buyer) 2 else { assert!(object::id(org)==supplier,E_SCOPE); 3 }
}
public fun create(agreement: &Agreement, org: &Authority, nonce:u64, clock:&Clock, ctx:&mut TxContext) {
    let role=party(agreement,org);
    organization::assert_authorized(org,nonce,role,object::id(org),1,clock,ctx);
    transfer::share_object(Document{id:object::new(ctx),agreement:object::id(agreement),owner:object::id(org),
        owner_role:role,version:0,manifest:vector[],context_digest:vector[],access:table::new(ctx)});
}
fun editor(doc:&Document,org:&Authority,nonce:u64,clock:&Clock,ctx:&TxContext){
    assert!(doc.owner==object::id(org),E_SCOPE);
    organization::assert_authorized(org,nonce,doc.owner_role,doc.owner,1,clock,ctx);
}
public fun record(doc:&mut Document,org:&Authority,nonce:u64,previous:vector<u8>,manifest:vector<u8>,context_digest:vector<u8>,clock:&Clock,ctx:&TxContext){
    editor(doc,org,nonce,clock,ctx);
    assert!(context_digest.length()==32 && previous==doc.manifest && manifest.length()==32 && previous!=manifest,E_VERSION);
    doc.version=doc.version+1;
    doc.manifest=manifest;
    doc.context_digest=context_digest;
    sui::event::emit(ManifestRecorded{document:object::id(doc),agreement:doc.agreement,version:doc.version,previous,manifest,signer:ctx.sender()});
}
public fun grant(doc:&mut Document,agreement:&Agreement,owner:&Authority,nonce:u64,recipient:&Authority,wallet:address,
    expires_ms:u64,clock:&Clock,ctx:&TxContext){
    editor(doc,owner,nonce,clock,ctx);
    assert!(doc.agreement==object::id(agreement) && doc.version>0 && expires_ms>clock.timestamp_ms(),E_SCOPE);
    party(agreement,recipient);
    doc.access.add(AccessKey{organization:object::id(recipient),wallet,version:doc.version},expires_ms);
}
public fun revoke(doc:&mut Document,owner:&Authority,nonce:u64,recipient:ID,wallet:address,clock:&Clock,ctx:&TxContext){
    editor(doc,owner,nonce,clock,ctx);
    doc.access.remove(AccessKey{organization:recipient,wallet,version:doc.version});
}
// A wallet may approve access while a replacement is pending. Pin both the
// document version and commitment at execution so a delayed signature cannot
// change permissions on the replacement.
public fun grant_version(doc:&mut Document,agreement:&Agreement,owner:&Authority,nonce:u64,
    recipient:&Authority,wallet:address,expires_ms:u64,version:u64,manifest:vector<u8>,
    clock:&Clock,ctx:&TxContext){
    assert!(doc.version==version && doc.manifest==manifest,E_VERSION);
    grant(doc,agreement,owner,nonce,recipient,wallet,expires_ms,clock,ctx);
}
public fun revoke_version(doc:&mut Document,owner:&Authority,nonce:u64,recipient:ID,
    wallet:address,version:u64,manifest:vector<u8>,clock:&Clock,ctx:&TxContext){
    assert!(doc.version==version && doc.manifest==manifest,E_VERSION);
    revoke(doc,owner,nonce,recipient,wallet,clock,ctx);
}
// Seal identity is document ID || BCS u64 version || pre-manifest context hash.
entry fun seal_approve(id:vector<u8>,doc:&Document,agreement:&Agreement,org:&Authority,nonce:u64,clock:&Clock,ctx:&TxContext){
    assert!(doc.agreement==object::id(agreement) && doc.version>0 && id.length()==72,E_SCOPE);
    let mut prefix=object::id_to_bytes(&object::id(doc));
    prefix.append(std::bcs::to_bytes(&doc.version));
    prefix.append(doc.context_digest);
    assert!(id==prefix,E_SCOPE);
    let role=party(agreement,org);
    organization::assert_authorized(org,nonce,role,object::id(org),1,clock,ctx);
    let key=AccessKey{organization:object::id(org),wallet:ctx.sender(),version:doc.version};
    assert!(doc.access.contains(key) && doc.access[key]>clock.timestamp_ms(),E_SCOPE);
}

#[test_only]
fun verify_access(mode:u8) {
    let mut scenario=sui::test_scenario::begin(@0xa);
    let mut owner=organization::fixture_authority(@0xa,2,scenario.ctx());
    let recipient=organization::fixture_authority(@0xb,3,scenario.ctx());
    let agreement=terms::evidence_fixture(object::id(&owner),object::id(&recipient),scenario.ctx());
    let other=terms::evidence_fixture(object::id(&owner),object::id(&recipient),scenario.ctx());
    let mut clock=sui::clock::create_for_testing(scenario.ctx());
    create(&agreement,&owner,0,&clock,scenario.ctx());
    scenario.next_tx(@0xa);
    let mut doc=scenario.take_shared<Document>();
    let hash=vector::tabulate!(32, |_| 1u8);
    record(&mut doc,&owner,0,vector[],hash,hash,&clock,scenario.ctx());
    let mut identity=object::id_to_bytes(&object::id(&doc));
    identity.append(std::bcs::to_bytes(&1u64));
    identity.append(if(mode==1) vector::tabulate!(32, |_| 2u8) else hash);
    if(mode!=2)grant(&mut doc,&agreement,&owner,0,&owner,if(mode==3) @0xb else @0xa,10,&clock,scenario.ctx());
    if(mode==4)clock.set_for_testing(10);
    if(mode==5)revoke(&mut doc,&owner,0,object::id(&owner),@0xa,&clock,scenario.ctx());
    if(mode==6)organization::revoke(&mut owner,0,scenario.ctx());
    if(mode==7)record(&mut doc,&owner,0,hash,vector::tabulate!(32, |_| 3u8),hash,&clock,scenario.ctx());
    seal_approve(identity,&doc,if(mode==8) &other else &agreement,&owner,0,&clock,scenario.ctx());
    sui::test_scenario::return_shared(doc);
    terms::store_evidence_fixture(agreement);
    terms::store_evidence_fixture(other);
    organization::store_fixture(owner);
    organization::store_fixture(recipient);
    clock.destroy_for_testing();
    scenario.end();
}
#[test] fun authorized(){verify_access(0)}
#[test]
#[expected_failure(abort_code=E_SCOPE)]
fun substituted_context(){verify_access(1)}
#[test]
#[expected_failure(abort_code=E_SCOPE)]
fun missing_grant(){verify_access(2)}
#[test]
#[expected_failure(abort_code=E_SCOPE)]
fun wrong_recipient(){verify_access(3)}
#[test]
#[expected_failure(abort_code=E_SCOPE)]
fun expired(){verify_access(4)}
#[test]
#[expected_failure(abort_code=E_SCOPE)]
fun revoked(){verify_access(5)}
#[test]
#[expected_failure]
fun revoked_membership(){verify_access(6)}
#[test]
#[expected_failure(abort_code=E_SCOPE)]
fun superseded(){verify_access(7)}
#[test]
#[expected_failure(abort_code=E_SCOPE)]
fun wrong_agreement(){verify_access(8)}

public(package) fun verify_delivery_evidence(doc:&Document,agreement:&Agreement,version:u64,digest:vector<u8>){
    assert!(doc.agreement==object::id(agreement) && version>0 && doc.version==version && doc.manifest==digest,E_SCOPE);
}

public(package) fun authorize_case_disclosure(doc:&Document,a:&Agreement,org:&Authority,nonce:u64,
    version:u64,manifest:vector<u8>,clock:&Clock,ctx:&TxContext){
    editor(doc,org,nonce,clock,ctx);
    verify_delivery_evidence(doc,a,version,manifest);
}
public(package) fun check_case_identity(doc:&Document,a:&Agreement,version:u64,manifest:vector<u8>,id:vector<u8>){
    verify_delivery_evidence(doc,a,version,manifest);
    let mut identity=object::id_to_bytes(&object::id(doc));
    identity.append(std::bcs::to_bytes(&version));identity.append(doc.context_digest);
    assert!(id==identity,E_SCOPE);
}
