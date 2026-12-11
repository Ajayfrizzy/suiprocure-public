module suiprocure::organization;

use sui::clock::Clock;
use sui::table::{Self, Table};

const E_CONTROLLER: u64 = 1;
const E_SCOPE: u64 = 2;
const E_INACTIVE: u64 = 3;
const E_INVITE: u64 = 4;

// Roles 1..8 correspond to admin, buyer, supplier, carrier, receiver,
// inspector, arbitrator and auditor. Owner rotation requires recovery governance.
public struct Grant has store, drop {
    wallet: address,
    role: u8,
    scope: ID,
    permissions: u64,
    remaining_mist: u64,
    expires_ms: u64,
    generation: u64,
    accepted: bool,
}

public struct Authority has key {
    id: UID,
    registry_id: ID,
    owner: address,
    rotation: Option<address>,
    commitment: vector<u8>,
    generation: u64,
    active: bool,
    guardians: vector<address>,
    guardian_policy_digest: vector<u8>,
    cancellation_controller: address,
    recovery: Option<Recovery>,
    next_nonce: u64,
    grants: Table<u64, Grant>,
}

public struct Recovery has store, drop {
    replacement: address,
    proposer: address,
    approval_deadline: u64,
    execute_after: Option<u64>,
}

public struct RecoveryNotice has copy, drop {
    organization: ID, replacement: address, generation: u64, stage: u8,
}

// Testnet synthetic registrar and verifier permissions apply only to registration.
public struct Registry has key { id: UID }

fun init(ctx: &mut TxContext) {
    let registry = Registry { id: object::new(ctx) };
    transfer::transfer(IssuerAdmin {id:object::new(ctx), registry:object::id(&registry)},ctx.sender());
    transfer::share_object(registry);
}

public struct IssuerAdmin has key { id: UID, registry: ID }
public struct DevelopmentPolicyKey has copy, drop, store {}
public struct Issuers has copy, store, drop {
    registrar: address, verifier: address, expires_ms: u64, version: u64,
}
public struct Serial has copy, drop, store { nonce: vector<u8> }
public struct DevelopmentRequest has key {
    id: UID, registry: ID, network: vector<u8>, version: u64, nonce: vector<u8>, expires_ms: u64,
    organization: vector<u8>, controller: address, commitment: vector<u8>, guardians: vector<address>,
    people: vector<vector<u8>>, guardian_policy_digest: vector<u8>, registrar_signed: bool, verifier_signed: bool,
}

public fun configure_development_issuers(registry: &mut Registry, admin: &IssuerAdmin,
    registrar: address, verifier: address, expires_ms: u64) {
    assert!(admin.registry == object::id(registry), E_CONTROLLER);
    assert!(registrar != verifier && registrar != @0x0 && verifier != @0x0, E_SCOPE);
    let key = DevelopmentPolicyKey {};
    let version = if (sui::dynamic_field::exists_(&registry.id,key)) {
        let old: Issuers = sui::dynamic_field::remove(&mut registry.id,key);
        old.version + 1
    } else 1;
    sui::dynamic_field::add(&mut registry.id,key,Issuers {registrar,verifier,expires_ms,version});
}

public fun request_development_registration(registry: &mut Registry, organization: vector<u8>,
    commitment: vector<u8>, guardians: vector<address>, people: vector<vector<u8>>,
    guardian_policy_digest: vector<u8>, nonce: vector<u8>, expires_ms: u64, clock: &Clock, ctx: &mut TxContext) {
    let policy: &Issuers = sui::dynamic_field::borrow(&registry.id,DevelopmentPolicyKey {});
    assert!(expires_ms > clock.timestamp_ms() && expires_ms <= policy.expires_ms && nonce.length() == 32, E_SCOPE);
    let version = policy.version;
    sui::dynamic_field::add(&mut registry.id, Serial {nonce}, true);
    transfer::share_object(DevelopmentRequest {id:object::new(ctx),registry:object::id(registry),
        network:b"sui:testnet:4c78adac:synthetic",version,nonce,expires_ms,organization,controller:ctx.sender(),
        commitment,guardians,people,guardian_policy_digest,registrar_signed:false,verifier_signed:false});
}

fun policy_for(registry: &Registry, request: &DevelopmentRequest, clock: &Clock): Issuers {
    let policy: &Issuers = sui::dynamic_field::borrow(&registry.id,DevelopmentPolicyKey {});
    assert!(request.registry == object::id(registry) && policy.version == request.version &&
        clock.timestamp_ms() < request.expires_ms && clock.timestamp_ms() < policy.expires_ms, E_SCOPE);
    *policy
}

public fun attest_registrar(registry: &Registry, request: &mut DevelopmentRequest, clock: &Clock, ctx: &TxContext) {
    let policy = policy_for(registry, request, clock);
    assert!(ctx.sender() == policy.registrar && !request.registrar_signed, E_CONTROLLER);
    request.registrar_signed = true;
}

public fun attest_verifier(registry: &Registry, request: &mut DevelopmentRequest, clock: &Clock, ctx: &TxContext) {
    let policy = policy_for(registry, request, clock);
    assert!(ctx.sender() == policy.verifier && request.registrar_signed && !request.verifier_signed, E_CONTROLLER);
    request.verifier_signed = true;
}

public fun complete_development_registration(registry: &mut Registry, request: DevelopmentRequest, clock: &Clock, ctx: &mut TxContext) {
    policy_for(registry, &request, clock);
    let DevelopmentRequest {id,registry:registry_id,network:_,version:_,nonce:_,expires_ms:_,organization,
      controller,commitment,guardians,people,guardian_policy_digest,registrar_signed,verifier_signed} = request;
    assert!(registrar_signed && verifier_signed, E_CONTROLLER);
    id.delete();
    onboard(registry, Registration {organization,registry_id,controller,commitment,guardians,people,guardian_policy_digest},ctx);
}

public struct Registration {
    organization: vector<u8>,
    registry_id: ID,
    controller: address,
    commitment: vector<u8>,
    guardians: vector<address>,
    people: vector<vector<u8>>,
    guardian_policy_digest: vector<u8>,
}

public fun onboard(registry: &mut Registry, registration: Registration, ctx: &mut TxContext) {
    let Registration {organization, registry_id, controller, commitment, guardians, people, guardian_policy_digest} = registration;
    assert!(registry_id == object::id(registry) && organization.length() == 16 &&
        (organization[6] >> 4) == 7 && (organization[8] >> 6) == 2, E_SCOPE);
    assert!(ctx.sender() == controller, E_CONTROLLER);
    assert!(people.length() == 3 && people[0].length() == 32 &&
        people[1].length() == 32 && people[2].length() == 32 &&
        people[0] != people[1] && people[1] != people[2] && people[0] != people[2], E_SCOPE);
    let cancellation_controller = controller;
    assert!(commitment.length() == 32, E_SCOPE);
    assert!(guardians.length() == 3 && guardian_policy_digest.length() == 32 &&
        cancellation_controller == ctx.sender(), E_SCOPE);
    assert!(!guardians.contains(&@0x0) && guardians[0] != guardians[1] &&
        guardians[1] != guardians[2] && guardians[0] != guardians[2], E_SCOPE);
    let id = object::new(ctx);
    sui::dynamic_field::add(&mut registry.id, organization, id.to_inner());
    transfer::share_object(Authority {
        id, registry_id, rotation: option::none(), owner: ctx.sender(), commitment,
        guardians, guardian_policy_digest, cancellation_controller, recovery: option::none(),
        generation: 1, active: true, next_nonce: 0, grants: table::new(ctx),
    });
}

fun controller(org: &Authority, ctx: &TxContext) {
    assert!(org.recovery.is_none() && ctx.sender() == org.owner, E_CONTROLLER);
}

public fun deactivate(org: &mut Authority, ctx: &TxContext) {
    controller(org, ctx);
    org.active = false;
    org.generation = org.generation + 1;
}

public fun invite(org: &mut Authority, wallet: address, role: u8, scope: ID,
    permissions: u64, expires_ms: u64, clock: &Clock, ctx: &TxContext): u64 {
    invite_bounded(org, wallet, role, scope, permissions, 0, expires_ms, clock, ctx)
}

// Permission bits are role-relative. Bit 1 is the primary scoped operation:
// administration, RFQ, quote, shipment, receipt, inspection, vote or audit.
// Buyer bit 2 ratifies buyer terms, supplier bit 2 ratifies supplier terms.
// Buyer bit 4 authorizes bounded agreement funding.
public fun invite_bounded(org: &mut Authority, wallet: address, role: u8, scope: ID,
    permissions: u64, limit_mist: u64, expires_ms: u64, clock: &Clock, ctx: &TxContext): u64 {
    controller(org, ctx);
    assert!(org.active && org.recovery.is_none(), E_INACTIVE);
    assert!(wallet != @0x0 && role > 0 && role <= 8 && permissions > 0 &&
        expires_ms > clock.timestamp_ms(), E_SCOPE);
    let ceiling = if (role == 2) 7 else if (role == 3) 3 else 1;
    assert!((permissions & ceiling) == permissions, E_SCOPE);
    assert!(((permissions & 4) != 0) == (limit_mist > 0), E_SCOPE);
    let nonce = org.next_nonce;
    org.next_nonce = nonce + 1;
    org.grants.add(nonce, Grant {wallet, role, scope, permissions, remaining_mist: limit_mist, expires_ms,
        generation: org.generation, accepted: false});
    nonce
}

public fun accept(org: &mut Authority, nonce: u64, clock: &Clock, ctx: &TxContext) {
    assert!(org.active && org.recovery.is_none(), E_INACTIVE);
    let grant = &mut org.grants[nonce];
    assert!(!grant.accepted && grant.wallet == ctx.sender() &&
        grant.generation == org.generation && grant.expires_ms > clock.timestamp_ms(), E_INVITE);
    grant.accepted = true;
}

public fun revoke(org: &mut Authority, nonce: u64, ctx: &TxContext) {
    controller(org, ctx);
    org.grants.remove(nonce);
}

// Callers supply their required role, object scope and operation bits.
public fun assert_authorized(org: &Authority, nonce: u64, role: u8, scope: ID,
    permission: u64, clock: &Clock, ctx: &TxContext) {
    assert!((permission & 4) == 0, E_SCOPE);
    check_grant(org, nonce, role, scope, permission, clock, ctx)
}

// A consuming financial entry point must call this in the same transaction.
public fun consume_funding_limit(org: &mut Authority, nonce: u64, agreement: ID,
    amount_mist: u64, clock: &Clock, ctx: &TxContext) {
    check_grant(org, nonce, 2, agreement, 4, clock, ctx);
    let grant = &mut org.grants[nonce];
    assert!(amount_mist > 0 && grant.remaining_mist >= amount_mist, E_SCOPE);
    grant.remaining_mist = grant.remaining_mist - amount_mist;
}

fun check_grant(org: &Authority, nonce: u64, role: u8, scope: ID,
    permission: u64, clock: &Clock, ctx: &TxContext) {
    assert!(org.active && org.recovery.is_none(), E_INACTIVE);
    let grant = &org.grants[nonce];
    assert!(grant.accepted && grant.wallet == ctx.sender() && grant.role == role &&
        grant.scope == scope && permission > 0 && (grant.permissions & permission) == permission &&
        grant.generation == org.generation && grant.expires_ms > clock.timestamp_ms(), E_SCOPE);
}

public fun propose_recovery(org: &mut Authority, replacement: address, approval_deadline: u64,
    clock: &Clock, ctx: &TxContext) {
    assert!(org.active && org.guardians.contains(&ctx.sender()), E_CONTROLLER);
    assert!(replacement != @0x0 && replacement != org.owner &&
        approval_deadline > clock.timestamp_ms(), E_SCOPE);
    if (org.recovery.is_some()) {
        let prior = org.recovery.borrow();
        assert!(prior.execute_after.is_none() && prior.approval_deadline <= clock.timestamp_ms(), E_SCOPE);
        org.recovery.extract();
    };
    org.rotation = option::none();
    org.recovery.fill(Recovery { replacement, proposer: ctx.sender(), approval_deadline,
        execute_after: option::none() });
    notice(org, replacement, 1);
}

public fun approve_recovery(org: &mut Authority, replacement: address, clock: &Clock, ctx: &TxContext) {
    assert!(org.guardians.contains(&ctx.sender()), E_CONTROLLER);
    let proposal = org.recovery.borrow_mut();
    assert!(proposal.proposer != ctx.sender() && proposal.replacement == replacement &&
        proposal.approval_deadline > clock.timestamp_ms() && proposal.execute_after.is_none(), E_SCOPE);
    proposal.execute_after.fill(clock.timestamp_ms() + 172800000);
    notice(org, replacement, 2);
}

public fun cancel_recovery(org: &mut Authority, clock: &Clock, ctx: &TxContext) {
    assert!(org.cancellation_controller == ctx.sender(), E_CONTROLLER);
    let proposal = org.recovery.extract();
    assert!(proposal.execute_after.is_none() ||
        clock.timestamp_ms() < *proposal.execute_after.borrow(), E_SCOPE);
    notice(org, proposal.replacement, 3);
}

public fun finish_recovery(org: &mut Authority, clock: &Clock) {
    let proposal = org.recovery.extract();
    assert!(proposal.execute_after.is_some() &&
        clock.timestamp_ms() >= *proposal.execute_after.borrow(), E_SCOPE);
    org.owner = proposal.replacement;
    org.cancellation_controller = proposal.replacement;
    org.generation = org.generation + 1;
    notice(org, proposal.replacement, 4);
}

fun notice(org: &Authority, replacement: address, stage: u8) {
    sui::event::emit(RecoveryNotice {organization: object::id(org), replacement,
        generation: org.generation, stage});
}

#[test_only]
fun setup(): sui::test_scenario::Scenario {
    let mut scenario = sui::test_scenario::begin(@0xa);
    let digest = vector::tabulate!(32, |_| 0u8);
    let mut registry = Registry {id: object::new(scenario.ctx())};
    let registry_id = object::id(&registry);
    let organization = x"00000000000070008000000000000001";
    onboard(&mut registry, Registration { organization, registry_id, controller: @0xa,
        commitment: digest, guardians: vector[@0xb,@0xc,@0xd],
        people: vector[digest, vector::tabulate!(32, |_| 1u8), vector::tabulate!(32, |_| 2u8)],
        guardian_policy_digest: digest }, scenario.ctx());
    transfer::share_object(registry);
    scenario.next_tx(@0xb);
    scenario
}

#[test]
fun recovery_with_one_guardian_offline() {
    let mut scenario = setup();
    let mut org = scenario.take_shared<Authority>();
    let mut clock = sui::clock::create_for_testing(scenario.ctx());
    propose_recovery(&mut org, @0xe, 1000, &clock, scenario.ctx());
    scenario.next_tx(@0xc);
    approve_recovery(&mut org, @0xe, &clock, scenario.ctx());
    let execution_time = clock.timestamp_ms() + 172800000;
    clock.set_for_testing(execution_time);
    finish_recovery(&mut org, &clock);
    assert!(org.owner == @0xe && org.generation == 2);
    sui::test_scenario::return_shared(org);
    clock.destroy_for_testing();
    scenario.end();
}

#[test]
#[expected_failure(abort_code = E_SCOPE)]
fun duplicate_guardian_vote_aborts() {
    let mut scenario = setup();
    let mut org = scenario.take_shared<Authority>();
    let clock = sui::clock::create_for_testing(scenario.ctx());
    propose_recovery(&mut org, @0xe, 1000, &clock, scenario.ctx());
    approve_recovery(&mut org, @0xe, &clock, scenario.ctx());
    abort 99
}

public fun clear_expired_proposal(org: &mut Authority, clock: &Clock) {
    let proposal = org.recovery.extract();
    assert!(proposal.execute_after.is_none() && clock.timestamp_ms() >= proposal.approval_deadline, E_SCOPE);
    notice(org, proposal.replacement, 5);
}

#[test]
#[expected_failure(abort_code = E_INVITE)]
fun wrong_invitee_cannot_accept() {
    let mut scenario = setup();
    scenario.next_tx(@0xa);
    let mut org = scenario.take_shared<Authority>();
    let clock = sui::clock::create_for_testing(scenario.ctx());
    let scope = object::id(&org);
    let nonce = invite(&mut org, @0xe, 3, scope, 1, 1000, &clock, scenario.ctx());
    accept(&mut org, nonce, &clock, scenario.ctx());
    abort 99
}

#[test]
#[expected_failure(abort_code = E_CONTROLLER)]
fun guardian_cannot_grant_roles() {
    let mut scenario = setup();
    let mut org = scenario.take_shared<Authority>();
    let clock = sui::clock::create_for_testing(scenario.ctx());
    let scope = object::id(&org);
    invite(&mut org, @0xe, 3, scope, 1, 1000, &clock, scenario.ctx());
    abort 99
}

#[test]
#[expected_failure(abort_code = E_SCOPE)]
fun unconfirmed_recovery_cannot_execute() {
    let mut scenario = setup();
    let mut org = scenario.take_shared<Authority>();
    let clock = sui::clock::create_for_testing(scenario.ctx());
    propose_recovery(&mut org, @0xe, 1000, &clock, scenario.ctx());
    finish_recovery(&mut org, &clock);
    abort 99
}

public fun propose_rotation(org: &mut Authority, replacement: address, ctx: &TxContext) {
    controller(org, ctx);
    assert!(org.active && replacement != @0x0 && replacement != org.owner, E_SCOPE);
    org.rotation = option::some(replacement);
}

public fun accept_rotation(org: &mut Authority, ctx: &TxContext) {
    assert!(org.active && org.recovery.is_none() && org.rotation.is_some(), E_SCOPE);
    assert!(org.rotation.extract() == ctx.sender(), E_CONTROLLER);
    org.owner = ctx.sender();
    org.cancellation_controller = ctx.sender();
    org.generation = org.generation + 1;
    notice(org, ctx.sender(), 6);
}

#[test]
#[expected_failure(abort_code = E_SCOPE)]
fun early_quorum_execution_aborts() {
    let mut scenario = setup();
    let mut org = scenario.take_shared<Authority>();
    let mut clock = sui::clock::create_for_testing(scenario.ctx());
    propose_recovery(&mut org,@0xe,1000,&clock,scenario.ctx());
    scenario.next_tx(@0xc);
    approve_recovery(&mut org,@0xe,&clock,scenario.ctx());
    let execution_time = clock.timestamp_ms() + 172799999;
    clock.set_for_testing(execution_time);
    finish_recovery(&mut org,&clock);
    abort 99
}

#[test]
#[expected_failure(abort_code = E_SCOPE)]
fun expired_vote_aborts() {
    let mut scenario = setup();
    let mut org = scenario.take_shared<Authority>();
    let mut clock = sui::clock::create_for_testing(scenario.ctx());
    propose_recovery(&mut org,@0xe,1000,&clock,scenario.ctx());
    scenario.next_tx(@0xc);
    clock.increment_for_testing(1000);
    approve_recovery(&mut org,@0xe,&clock,scenario.ctx());
    abort 99
}

#[test]
fun cancellation_clears_proposal() {
    let mut scenario = setup();
    let mut org = scenario.take_shared<Authority>();
    let mut clock = sui::clock::create_for_testing(scenario.ctx());
    propose_recovery(&mut org,@0xe,1000,&clock,scenario.ctx());
    scenario.next_tx(@0xa);
    cancel_recovery(&mut org,&clock,scenario.ctx());
    assert!(org.recovery.is_none() && org.owner == @0xa);
    sui::test_scenario::return_shared(org);
    clock.destroy_for_testing();
    scenario.end();
}

#[test]
fun expired_proposal_clears() {
    let mut scenario = setup();
    let mut org = scenario.take_shared<Authority>();
    let mut clock = sui::clock::create_for_testing(scenario.ctx());
    propose_recovery(&mut org,@0xe,1000,&clock,scenario.ctx());
    clock.increment_for_testing(1000);
    clear_expired_proposal(&mut org,&clock);
    assert!(org.recovery.is_none());
    sui::test_scenario::return_shared(org);
    clock.destroy_for_testing();
    scenario.end();
}

#[test]
#[expected_failure(abort_code = E_CONTROLLER)]
fun grant_during_recovery_aborts() {
    let mut scenario = setup();
    let mut org = scenario.take_shared<Authority>();
    let mut clock = sui::clock::create_for_testing(scenario.ctx());
    propose_recovery(&mut org,@0xe,1000,&clock,scenario.ctx());
    scenario.next_tx(@0xa);
    let scope = object::id(&org);
    invite(&mut org,@0xe,3,scope,1,1000,&clock,scenario.ctx());
    abort 99
}

#[test]
#[expected_failure(abort_code = E_SCOPE)]
fun rotation_invalidates_existing_grants() {
    let mut scenario = setup();
    let mut org = scenario.take_shared<Authority>();
    let mut clock = sui::clock::create_for_testing(scenario.ctx());
    scenario.next_tx(@0xa);
    let scope = object::id(&org);
    let grant = invite(&mut org,@0xe,3,scope,1,1000,&clock,scenario.ctx());
    scenario.next_tx(@0xe);
    accept(&mut org,grant,&clock,scenario.ctx());
    scenario.next_tx(@0xa);
    propose_rotation(&mut org,@0xf,scenario.ctx());
    scenario.next_tx(@0xf);
    accept_rotation(&mut org,scenario.ctx());
    scenario.next_tx(@0xe);
    assert_authorized(&org,grant,3,scope,1,&clock,scenario.ctx());
    abort 99
}

#[test]
#[expected_failure(abort_code = E_SCOPE)]
fun duplicate_people_abort_registration() {
    let mut scenario = sui::test_scenario::begin(@0xa);
    let digest = vector::tabulate!(32, |_| 0u8);
    let mut registry = Registry {id: object::new(scenario.ctx())};
    let registry_id = object::id(&registry);
    let organization = x"00000000000070008000000000000001";
    onboard(&mut registry, Registration { organization, registry_id, controller: @0xa,
        commitment: digest, guardians: vector[@0xb,@0xc,@0xd], people: vector[digest,digest,digest],
        guardian_policy_digest: digest }, scenario.ctx());
    abort 99
}

#[test]
#[expected_failure(abort_code = E_SCOPE)]
fun administrator_cannot_grant_funding_to_admin_role() {
    let mut scenario = setup();
    scenario.next_tx(@0xa);
    let mut org = scenario.take_shared<Authority>();
    let clock = sui::clock::create_for_testing(scenario.ctx());
    let scope = object::id(&org);
    invite_bounded(&mut org,@0xe,1,scope,4,500,1000,&clock,scenario.ctx());
    abort 99
}

#[test]
#[expected_failure(abort_code = E_SCOPE)]
fun cumulative_funding_cannot_exceed_grant() {
    let mut scenario = setup();
    scenario.next_tx(@0xa);
    let mut org = scenario.take_shared<Authority>();
    let clock = sui::clock::create_for_testing(scenario.ctx());
    let scope = object::id(&org);
    let nonce = invite_bounded(&mut org,@0xe,2,scope,4,500,1000,&clock,scenario.ctx());
    scenario.next_tx(@0xe);
    accept(&mut org,nonce,&clock,scenario.ctx());
    consume_funding_limit(&mut org,nonce,scope,499,&clock,scenario.ctx());
    consume_funding_limit(&mut org,nonce,scope,2,&clock,scenario.ctx());
    abort 99
}

// Wallet-signed management transactions bind the reviewed authority generation.
public fun assert_generation(org: &Authority, expected: u64) {
    assert!(org.active && org.recovery.is_none() && org.generation == expected, E_SCOPE);
}

public struct IntentKey has copy, drop, store { sender: address, intent: vector<u8> }

public fun check_management_intent(org: &mut Authority, generation: u64, intent: vector<u8>, ctx: &TxContext) {
    assert!(intent.length() == 16, E_SCOPE);
    assert_generation(org, generation);
    sui::dynamic_field::add(&mut org.id, IntentKey {sender: ctx.sender(), intent}, true);
}

#[test]
#[expected_failure(abort_code = sui::dynamic_field::EFieldAlreadyExists)]
fun successful_intent_cannot_be_consumed_twice() {
    let mut scenario = setup();
    let mut org = scenario.take_shared<Authority>();
    let intent = vector::tabulate!(16, |_| 1u8);
    check_management_intent(&mut org, 1, intent, scenario.ctx());
    check_management_intent(&mut org, 1, intent, scenario.ctx());
    abort 99
}

#[test]
fun dual_approval_creates_authority() {
    let mut scenario = sui::test_scenario::begin(@0xa);
    let (mut registry, admin, mut clock, mut request) = development_fixture(&mut scenario);
    scenario.next_tx(@0xb); attest_registrar(&registry,&mut request,&clock,scenario.ctx());
    scenario.next_tx(@0xc); attest_verifier(&registry,&mut request,&clock,scenario.ctx());
    scenario.next_tx(@0xa); complete_development_registration(&mut registry,request,&clock,scenario.ctx());
    scenario.next_tx(@0xa);
    let org = scenario.take_shared<Authority>();
    assert!(org.owner == @0xa && org.guardians.length() == 3);
    sui::test_scenario::return_shared(org);
    transfer::transfer(registry,@0xa);
    transfer::transfer(admin,@0xa);
    clock.destroy_for_testing();
    scenario.end();
}

#[test]
#[expected_failure(abort_code = E_CONTROLLER)]
fun registrar_alone_denied() {
    let mut scenario = sui::test_scenario::begin(@0xa);
    let (mut registry, admin, mut clock, mut request) = development_fixture(&mut scenario);
    scenario.next_tx(@0xb); attest_registrar(&registry,&mut request,&clock,scenario.ctx());
    scenario.next_tx(@0xa); complete_development_registration(&mut registry,request,&clock,scenario.ctx());
    abort 99
}

#[test]
#[expected_failure(abort_code = E_CONTROLLER)]
fun verifier_alone_denied() {
    let mut scenario = sui::test_scenario::begin(@0xa);
    let (mut registry, admin, mut clock, mut request) = development_fixture(&mut scenario);
    scenario.next_tx(@0xc); attest_verifier(&registry,&mut request,&clock,scenario.ctx());
    abort 99
}

#[test]
#[expected_failure(abort_code = E_CONTROLLER)]
fun registrar_cannot_countersign() {
    let mut scenario = sui::test_scenario::begin(@0xa);
    let (mut registry, admin, mut clock, mut request) = development_fixture(&mut scenario);
    scenario.next_tx(@0xb); attest_registrar(&registry,&mut request,&clock,scenario.ctx());
    attest_verifier(&registry,&mut request,&clock,scenario.ctx());
    abort 99
}

#[test]
#[expected_failure(abort_code = E_SCOPE)]
fun expired_request_denied() {
    let mut scenario = sui::test_scenario::begin(@0xa);
    let (mut registry, admin, mut clock, mut request) = development_fixture(&mut scenario);
    clock.set_for_testing(10000);
    scenario.next_tx(@0xb); attest_registrar(&registry,&mut request,&clock,scenario.ctx());
    abort 99
}

#[test]
#[expected_failure(abort_code = E_SCOPE)]
fun revoked_policy_denied() {
    let mut scenario = sui::test_scenario::begin(@0xa);
    let (mut registry, admin, mut clock, mut request) = development_fixture(&mut scenario);
    scenario.next_tx(@0xb); attest_registrar(&registry,&mut request,&clock,scenario.ctx());
    configure_development_issuers(&mut registry,&admin,@0xb,@0xd,10000);
    scenario.next_tx(@0xc); attest_verifier(&registry,&mut request,&clock,scenario.ctx());
    abort 99
}

#[test_only]
fun development_fixture(scenario: &mut sui::test_scenario::Scenario): (Registry, IssuerAdmin, Clock, DevelopmentRequest) {
    let mut registry = Registry {id:object::new(scenario.ctx())};
    let admin = IssuerAdmin {id:object::new(scenario.ctx()),registry:object::id(&registry)};
    configure_development_issuers(&mut registry,&admin,@0xb,@0xc,10000);
    let clock = sui::clock::create_for_testing(scenario.ctx());
    let zero = vector::tabulate!(32, |_| 0u8);
    request_development_registration(&mut registry,x"00000000000070008000000000000001",zero,vector[@0xd,@0xe,@0xf],
        vector[zero,vector::tabulate!(32, |_| 1u8),vector::tabulate!(32, |_| 2u8)],zero,zero,9000,&clock,scenario.ctx());
    scenario.next_tx(@0xa);
    let request = scenario.take_shared<DevelopmentRequest>();
    (registry,admin,clock,request)
}

// The award identifies a single commercial obligation. Separate award identifiers
// allow split awards. SUI MIST is the only supported commercial denomination.
public struct RatificationKey has copy, drop, store { nonce: u64, award: vector<u8> }
public struct RatificationLimit has drop, store { ceiling_mist: u64, expires_ms: u64, generation: u64 }
public struct FinalAward has copy, drop, store { award: vector<u8> }

public fun authorize_ratification(org: &mut Authority, nonce: u64, award: vector<u8>,
    ceiling_mist: u64, expires_ms: u64, clock: &Clock, ctx: &TxContext) {
    controller(org, ctx);
    let grant = &org.grants[nonce];
    assert!(org.active && grant.accepted && grant.generation == org.generation &&
        (grant.role == 2 || grant.role == 3) && (grant.permissions & 2) == 2 &&
        grant.scope == object::id(org) && expires_ms <= grant.expires_ms &&
        expires_ms > clock.timestamp_ms() && ceiling_mist > 0 && award.length() == 16, E_SCOPE);
    let limit = RatificationLimit { ceiling_mist, expires_ms, generation: org.generation };
    sui::dynamic_field::add(&mut org.id, RatificationKey { nonce, award }, limit);
}

public fun revoke_ratification(org: &mut Authority, nonce: u64, award: vector<u8>, ctx: &TxContext) {
    controller(org, ctx);
    sui::dynamic_field::remove<RatificationKey,RatificationLimit>(&mut org.id, RatificationKey {nonce,award});
}

public(package) fun check_commercial_limit(org: &Authority, nonce: u64, signer: address,
    role: u8, award: vector<u8>, amount_mist: u64, clock: &Clock) {
    assert_ratification_grant(org, nonce, signer, role, clock);
    let limit = sui::dynamic_field::borrow<RatificationKey,RatificationLimit>(&org.id, RatificationKey {nonce,award});
    assert!(limit.generation == org.generation && limit.expires_ms > clock.timestamp_ms() &&
        amount_mist > 0 && amount_mist <= limit.ceiling_mist, E_SCOPE);
}

public(package) fun finalize_award(buyer: &mut Authority, award: vector<u8>, agreement: ID) {
    sui::dynamic_field::add(&mut buyer.id, FinalAward {award}, agreement);
}

// Revalidate the earlier signer's grant when the counterparty ratifies.
public(package) fun assert_ratification_grant(org: &Authority,nonce: u64,signer: address,role: u8,clock: &Clock) {
    assert!(org.active && org.recovery.is_none(), E_INACTIVE);
    let grant = &org.grants[nonce];
    assert!(grant.accepted && grant.wallet == signer && grant.role == role && grant.scope == object::id(org) &&
        (grant.permissions & 2) == 2 && grant.generation == org.generation && grant.expires_ms > clock.timestamp_ms(), E_SCOPE);
}

#[test_only]
public(package) fun fixture_authority(wallet:address,role:u8,ctx:&mut TxContext): Authority {
    let mut grants=table::new(ctx);
    let id=object::new(ctx);
    let scope=id.to_inner();
    grants.add(0u64,Grant {wallet,role,scope,permissions:3,remaining_mist:0,expires_ms:1000,generation:1,accepted:true});
    Authority {id,registry_id:object::id_from_address(@0x42),owner:wallet,rotation:option::none(),
        commitment:vector[],generation:1,active:true,guardians:vector[],guardian_policy_digest:vector[],
        cancellation_controller:wallet,recovery:option::none(),next_nonce:1,grants}
}

#[test_only]
public(package) fun store_fixture(org:Authority){transfer::transfer(org,@0xa)}

public(package) fun assert_registry_admin(registry:&Registry,admin:&IssuerAdmin){
    assert!(admin.registry==object::id(registry),E_CONTROLLER);
}
public(package) fun registry_of(org:&Authority):ID {org.registry_id}
public(package) fun is_affiliated(org:&Authority,wallet:address,clock:&Clock):bool {
    if(wallet==org.owner)return true;
    let mut n=0;
    while(n < org.next_nonce){
        if(org.grants.contains(n)){
            let g=&org.grants[n];
            if(g.wallet==wallet && g.generation==org.generation && g.accepted && g.expires_ms>clock.timestamp_ms())return true;
        };
        n=n+1;
    };
    false
}

public(package) fun check_dispute_signer(org:&Authority,nonce:u64,signer:address,role:u8,agreement:ID,clock:&Clock){
    let grant=&org.grants[nonce];
    assert!(org.active && org.recovery.is_none() && grant.accepted && grant.generation==org.generation &&
      grant.wallet==signer && grant.role==role && grant.scope==agreement && (grant.permissions & 1)==1 && grant.expires_ms>clock.timestamp_ms(),E_SCOPE);
}

public(package) fun check_inspector_signature(org:&Authority,nonce:u64,signer:address,agreement:ID,clock:&Clock){
    let g=&org.grants[nonce];
    assert!(org.active && org.recovery.is_none() && g.wallet==signer && g.role==6 && g.scope==agreement &&
        g.accepted && g.generation==org.generation && g.expires_ms>clock.timestamp_ms() && (g.permissions & 1)==1,E_SCOPE);
}
