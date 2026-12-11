module suiprocure::terms;

use sui::clock::Clock;
use suiprocure::arbitrator::{Self,Trust};
use suiprocure::organization::{Self, Authority};

const E_PARTY: u64 = 1;
const E_TERMS: u64 = 2;
const E_STATE: u64 = 3;

public struct Proposal has key {
    id: UID,
    award: vector<u8>,
    amount_mist: u64,
    commitment: vector<u8>,
    buyer: ID,
    supplier: ID,
    digest: vector<u8>,
    expires_ms: u64,
    supplier_signer: address,
    supplier_grant: u64,
}

public struct Agreement has key {
    id: UID,
    award: vector<u8>,
    amount_mist: u64,
    commitment: vector<u8>,
    buyer: ID,
    supplier: ID,
    digest: vector<u8>,
    supplier_signer: address,
    buyer_signer: address,
    ratified_ms: u64,
}

public struct AgreementRatified has copy, drop {
    agreement: ID, proposal: ID, buyer: ID, supplier: ID, digest: vector<u8>,
}

// Fixed-width public projection of the private commercial commitment (SUI, nine decimals).
fun commitment(buyer: ID, supplier: ID, award: vector<u8>, amount: u64, digest: vector<u8>): vector<u8> {
    assert!(award.length() == 16 && digest.length() == 32, E_TERMS);
    let mut bytes = b"suiprocure.ratification.v1:SUI:9\n";
    bytes.append(object::id_to_bytes(&buyer));
    bytes.append(object::id_to_bytes(&supplier));
    bytes.append(award);
    bytes.append(std::bcs::to_bytes(&amount));
    bytes.append(digest);
    std::hash::sha2_256(bytes)
}

public fun propose(buyer: &Authority, supplier: &Authority, nonce: u64, digest: vector<u8>,
    award: vector<u8>, amount_mist: u64, expires_ms: u64, clock: &Clock, ctx: &mut TxContext) {
    assert!(object::id(buyer) != object::id(supplier), E_PARTY);
    assert!(digest.length() == 32 && expires_ms > clock.timestamp_ms(), E_TERMS);
    organization::check_commercial_limit(supplier,nonce,ctx.sender(),3,award,amount_mist,clock);
    transfer::share_object(Proposal { id:object::new(ctx),award,amount_mist,commitment:commitment(object::id(buyer),object::id(supplier),award,amount_mist,digest),buyer:object::id(buyer),
        supplier:object::id(supplier),digest,expires_ms,supplier_signer:ctx.sender(),supplier_grant:nonce });
}

public fun ratify(p: Proposal,buyer: &mut Authority,supplier: &Authority,nonce: u64,
    digest: vector<u8>,award: vector<u8>,amount_mist: u64,clock: &Clock,ctx: &mut TxContext) {
    assert!(!sui::dynamic_field::exists_(&p.id,PanelKey{}),E_STATE);
    finish_ratification(p,buyer,supplier,nonce,digest,award,amount_mist,clock,ctx,option::none());
}

public struct PanelKey has copy,drop,store {}
public struct PanelPolicy has copy,drop,store {trust:ID,wallets:vector<address>,exchange_ms:u64}
public fun propose_with_panel(buyer:&Authority,supplier:&Authority,nonce:u64,digest:vector<u8>,award:vector<u8>,
    amount_mist:u64,expires_ms:u64,t:&Trust,wallets:vector<address>,exchange_ms:u64,clock:&Clock,ctx:&mut TxContext){
    assert!(object::id(buyer)!=object::id(supplier) && digest.length()==32 && expires_ms>clock.timestamp_ms() && exchange_ms>0,E_TERMS);
    arbitrator::roster(t,wallets,buyer,supplier,award,clock);
    organization::check_commercial_limit(supplier,nonce,ctx.sender(),3,award,amount_mist,clock);
    let mut p=Proposal{id:object::new(ctx),award,amount_mist,commitment:commitment(object::id(buyer),object::id(supplier),award,amount_mist,digest),
        buyer:object::id(buyer),supplier:object::id(supplier),digest,expires_ms,supplier_signer:ctx.sender(),supplier_grant:nonce};
    sui::dynamic_field::add(&mut p.id,PanelKey{},PanelPolicy{trust:object::id(t),wallets,exchange_ms});
    transfer::share_object(p);
}
public fun ratify_with_panel(mut p:Proposal,buyer:&mut Authority,supplier:&Authority,nonce:u64,digest:vector<u8>,award:vector<u8>,
    amount_mist:u64,t:&Trust,wallets:vector<address>,exchange_ms:u64,clock:&Clock,ctx:&mut TxContext){
    let policy:PanelPolicy=sui::dynamic_field::remove(&mut p.id,PanelKey{});
    assert!(policy.trust==object::id(t) && policy.wallets==wallets && policy.exchange_ms==exchange_ms,E_TERMS);
    arbitrator::roster(t,wallets,buyer,supplier,award,clock);
    finish_ratification(p,buyer,supplier,nonce,digest,award,amount_mist,clock,ctx,option::some(policy));
}
public(package) fun panel(a:&Agreement):(ID,vector<address>,u64){
    let policy:&PanelPolicy=sui::dynamic_field::borrow(&a.id,PanelKey{});
    (policy.trust,policy.wallets,policy.exchange_ms)
}
fun finish_ratification(p:Proposal,buyer:&mut Authority,supplier:&Authority,nonce:u64,digest:vector<u8>,award:vector<u8>,
    amount_mist:u64,clock:&Clock,ctx:&mut TxContext,policy:Option<PanelPolicy>){
    assert!(p.buyer == object::id(buyer) && p.supplier == object::id(supplier) &&
        p.supplier_signer != ctx.sender(), E_PARTY);
    assert!(award == p.award && amount_mist == p.amount_mist && digest == p.digest && p.expires_ms > clock.timestamp_ms(), E_STATE);
    organization::check_commercial_limit(buyer,nonce,ctx.sender(),2,award,amount_mist,clock);
    organization::check_commercial_limit(supplier,p.supplier_grant,p.supplier_signer,3,award,amount_mist,clock);
    assert!(p.commitment == commitment(p.buyer,p.supplier,award,amount_mist,digest),E_TERMS);
    let Proposal {id,commitment,buyer:buyer_id,supplier,award,amount_mist,digest,expires_ms:_,supplier_signer,supplier_grant:_} = p;
    let mut agreement = Agreement { id:object::new(ctx),commitment,buyer:buyer_id,supplier,award,amount_mist,digest,supplier_signer,
        buyer_signer:ctx.sender(),ratified_ms:clock.timestamp_ms() };
    if(policy.is_some())sui::dynamic_field::add(&mut agreement.id,PanelKey{},policy.destroy_some());
    organization::finalize_award(buyer,award,object::id(&agreement));
    sui::event::emit(AgreementRatified {agreement:object::id(&agreement),proposal:id.to_inner(),buyer:buyer_id,supplier,digest});
    id.delete();
    transfer::share_object(agreement);
}

#[test_only]
fun exercise(wrong_digest:bool, wrong_signer:bool, revoked:bool, mode:u8) {
    let mut scenario=sui::test_scenario::begin(@0xb);
    let mut buyer=organization::fixture_authority(@0xa,2,scenario.ctx());
    let mut supplier=organization::fixture_authority(@0xb,3,scenario.ctx());
    let clock=sui::clock::create_for_testing(scenario.ctx());
    let digest=vector::tabulate!(32, |_| 1u8);
    let award=vector::tabulate!(16, |_| 1u8);
    organization::authorize_ratification(&mut supplier,0,award,100,999,&clock,scenario.ctx());
    scenario.next_tx(@0xa);
    organization::authorize_ratification(&mut buyer,0,award,if(mode==1) 99 else 100,999,&clock,scenario.ctx());
    scenario.next_tx(@0xb);
    propose(&buyer,&supplier,0,digest,award,100,999,&clock,scenario.ctx());
    if(mode==3){propose(&buyer,&supplier,0,digest,award,100,999,&clock,scenario.ctx());};
    if(mode==4){organization::revoke_ratification(&mut supplier,0,award,scenario.ctx());};
    if(revoked){organization::revoke(&mut supplier,0,scenario.ctx());};
    scenario.next_tx(if(wrong_signer) @0xc else @0xa);
    let proposal=scenario.take_shared<Proposal>();
    let reviewed=if(wrong_digest) vector::tabulate!(32, |_| 2u8) else digest;
    ratify(proposal,&mut buyer,&supplier,0,reviewed,award,if(mode==2) 99 else 100,&clock,scenario.ctx());
    scenario.next_tx(@0xa);
    if(mode==3){
        let second=scenario.take_shared<Proposal>();
        ratify(second,&mut buyer,&supplier,0,reviewed,award,100,&clock,scenario.ctx());
    };
    let agreement=scenario.take_shared<Agreement>();
    assert!(agreement.digest==digest && agreement.buyer_signer==@0xa && agreement.supplier_signer==@0xb);
    sui::test_scenario::return_shared(agreement);
    organization::store_fixture(buyer);
    organization::store_fixture(supplier);
    clock.destroy_for_testing();
    scenario.end();
}
#[test]
fun matching_dual_approval(){exercise(false,false,false,0)}
#[test]
#[expected_failure(abort_code=E_STATE)]
fun changed_digest(){exercise(true,false,false,0)}
#[test]
#[expected_failure(abort_code=2, location=suiprocure::organization)]
fun unauthorized_buyer(){exercise(false,true,false,0)}
#[test]
#[expected_failure]
fun revoked_supplier(){exercise(false,false,true,0)}

#[test]
#[expected_failure(abort_code=2, location=suiprocure::organization)]
fun insufficient_buyer_ceiling(){exercise(false,false,false,1)}
#[test]
#[expected_failure(abort_code=E_STATE)]
fun substituted_amount(){exercise(false,false,false,2)}
#[test]
#[expected_failure(abort_code=0, location=sui::dynamic_field)]
fun duplicate_award_across_proposals(){exercise(false,false,false,3)}
#[test]
#[expected_failure(abort_code=1, location=sui::dynamic_field)]
fun revoked_supplier_ceiling(){exercise(false,false,false,4)}

public(package) fun evidence_parties(agreement: &Agreement): (ID, ID) {
    (agreement.buyer, agreement.supplier)
}

#[test_only]
public(package) fun evidence_fixture(buyer:ID,supplier:ID,ctx:&mut TxContext):Agreement {
    Agreement{id:object::new(ctx),award:vector[],amount_mist:1,commitment:vector[],buyer,supplier,digest:vector[],
        supplier_signer:@0xb,buyer_signer:@0xa,ratified_ms:0}
}
#[test_only]
public(package) fun store_evidence_fixture(a:Agreement){transfer::transfer(a,@0xa)}

// The agreement UID gives every agreement exactly one fulfillment namespace.
public struct FulfillmentKey has copy, drop, store {}
public struct FulfillmentTerms has copy, drop, store {
    agreement: ID, award: vector<u8>, commercial: vector<u8>,
    lines: vector<vector<u8>>, units: vector<vector<u8>>, limits: vector<u64>,
    partial: bool, delivery_start: u64, delivery_end: u64, inspection_ms: u64,
    challenge_ms: u64, location: vector<u8>, inspection: vector<u8>, acceptance: vector<u8>,
}
public struct FulfillmentProposal has key {
    id: UID, terms: FulfillmentTerms, digest: vector<u8>, signer: address, nonce: u64, expires: u64,
}
public struct FulfillmentLedger has store {
    terms: FulfillmentTerms, digest: vector<u8>, allocated: vector<u64>,
}

fun fulfillment_digest(t: &FulfillmentTerms):vector<u8>{
    let mut bytes=b"suiprocure.fulfillment.v1\n";
    bytes.append(std::bcs::to_bytes(t));
    std::hash::sha2_256(bytes)
}

public fun propose_fulfillment(a:&Agreement, supplier:&Authority, nonce:u64, lines:vector<vector<u8>>,
    units:vector<vector<u8>>, limits:vector<u64>, partial:bool, delivery_start:u64,delivery_end:u64,
    inspection_ms:u64,challenge_ms:u64,location:vector<u8>,inspection:vector<u8>,acceptance:vector<u8>,
    expires:u64,clock:&Clock,ctx:&mut TxContext){
    assert!(object::id(supplier)==a.supplier && expires>clock.timestamp_ms(),E_PARTY);
    organization::check_commercial_limit(supplier,nonce,ctx.sender(),3,a.award,a.amount_mist,clock);
    assert!(lines.length()>0 && lines.length()==units.length() && lines.length()==limits.length(),E_TERMS);
    assert!(delivery_start < delivery_end && inspection_ms>0 && challenge_ms>0,E_TERMS);
    assert!(location.length()==32 && inspection.length()==32 && acceptance.length()==32,E_TERMS);
    let mut i=0;
    while(i < lines.length()){
        assert!(!lines[i].is_empty() && !units[i].is_empty() && limits[i]>0,E_TERMS);
        let mut j=0;
        while(j < i){assert!(lines[j]!=lines[i],E_TERMS);j=j+1};
        i=i+1;
    };
    let terms=FulfillmentTerms{agreement:object::id(a),award:a.award,commercial:a.commitment,
        lines,units,limits,partial,delivery_start,delivery_end,inspection_ms,challenge_ms,location,inspection,acceptance};
    transfer::share_object(FulfillmentProposal{id:object::new(ctx),digest:fulfillment_digest(&terms),
        terms,signer:ctx.sender(),nonce,expires});
}

public fun ratify_fulfillment(a:&mut Agreement,p:FulfillmentProposal,buyer:&Authority,supplier:&Authority,
    nonce:u64,expected:vector<u8>,clock:&Clock,ctx:&mut TxContext){
    let FulfillmentProposal{id,terms,digest,signer,nonce:supplier_nonce,expires}=p;
    assert!(a.buyer==object::id(buyer) && a.supplier==object::id(supplier) && signer!=ctx.sender(),E_PARTY);
    assert!(terms.agreement==object::id(a) && terms.award==a.award && terms.commercial==a.commitment,E_TERMS);
    assert!(digest==expected && digest==fulfillment_digest(&terms) && expires>clock.timestamp_ms(),E_TERMS);
    organization::check_commercial_limit(supplier,supplier_nonce,signer,3,a.award,a.amount_mist,clock);
    organization::check_commercial_limit(buyer,nonce,ctx.sender(),2,a.award,a.amount_mist,clock);
    let allocated=vector::tabulate!(terms.limits.length(), |_| 0u64);
    sui::dynamic_field::add(&mut a.id,FulfillmentKey{},FulfillmentLedger{terms,digest,allocated});
    id.delete();
}

fun allocate_quantities(limits:&vector<u64>,allocated:&mut vector<u64>,shipment:&vector<u64>,partial:bool){
    assert!(shipment.length()==limits.length(),E_TERMS);
    let mut i=0;
    let mut nonempty=false;
    while(i < limits.length()){
        let q=shipment[i];
        assert!(q<=limits[i]-allocated[i],E_STATE);
        assert!(partial || q==limits[i]-allocated[i],E_TERMS);
        let next=allocated[i]+q;
        *allocated.borrow_mut(i)=next;
        if(q>0)nonempty=true;
        i=i+1;
    };
    assert!(nonempty,E_TERMS);
}

public struct ActiveAgreementKey has copy,drop,store {}

// The funding module must call this only after verifying exact funding for this agreement.
public(package) fun activate_funded(a:&mut Agreement,escrow:ID,amount_mist:u64){
    assert!(amount_mist==a.amount_mist,E_TERMS);
    sui::dynamic_field::add(&mut a.id,ActiveAgreementKey{},escrow);
}

fun require_active(a:&Agreement){
    assert!(sui::dynamic_field::exists_with_type<ActiveAgreementKey,ID>(&a.id,ActiveAgreementKey{}),E_STATE);
}

public struct ShipmentKey has copy, drop, store { lot:vector<u8> }
public struct DispatchedLot has store { quantities:vector<u64>, dispatched_ms:u64, signer:address }
public struct ShipmentDispatched has copy,drop {
    agreement:ID,lot:vector<u8>,commitment:vector<u8>,quantities:vector<u64>,signer:address,time_ms:u64,
}
public fun dispatch(a:&mut Agreement,supplier:&Authority,nonce:u64,lot:vector<u8>,
    expected:vector<u8>,quantities:vector<u64>,clock:&Clock,ctx:&mut TxContext){
    require_active(a);
    assert!(object::id(supplier)==a.supplier && lot.length()==16,E_PARTY);
    organization::assert_authorized(supplier,nonce,3,a.supplier,1,clock,ctx);
    let ledger:&mut FulfillmentLedger=sui::dynamic_field::borrow_mut(&mut a.id,FulfillmentKey{});
    assert!(expected==ledger.digest,E_TERMS);
    let now=clock.timestamp_ms();
    assert!(now>=ledger.terms.delivery_start && now<=ledger.terms.delivery_end,E_STATE);
    allocate_quantities(&ledger.terms.limits,&mut ledger.allocated,&quantities,ledger.terms.partial);
    let (version,_,_)=amendment_basis(a);
    if(version>1)sui::dynamic_field::add(&mut a.id,LotVersion{lot},version);
    sui::dynamic_field::add(&mut a.id,ShipmentKey{lot},DispatchedLot{quantities,dispatched_ms:now,signer:ctx.sender()});
    sui::event::emit(ShipmentDispatched{agreement:object::id(a),lot,commitment:expected,quantities,signer:ctx.sender(),time_ms:now});
}

#[test]
fun exact_whole_shipment(){
    let mut allocated=vector[0,0];
    allocate_quantities(&vector[5,8],&mut allocated,&vector[5,8],false);
    assert!(allocated==vector[5,8]);
}
#[test]
#[expected_failure(abort_code=E_STATE)]
fun overlapping_shipments(){
    let mut allocated=vector[4,0];
    allocate_quantities(&vector[5,8],&mut allocated,&vector[2,0],true);
}
#[test]
#[expected_failure(abort_code=E_TERMS)]
fun incomplete_whole_shipment(){
    let mut allocated=vector[0,0];
    allocate_quantities(&vector[5,8],&mut allocated,&vector[5,7],false);
}

public(package) fun shipment_bounds(a:&Agreement,lot:vector<u8>):(vector<u64>,u64,u64){
    let shipment:&DispatchedLot=sui::dynamic_field::borrow(&a.id,ShipmentKey{lot});
    let ledger:&FulfillmentLedger=sui::dynamic_field::borrow(&a.id,FulfillmentKey{});
    (shipment.quantities,ledger.terms.inspection_ms,ledger.terms.challenge_ms)
}
public(package) fun delivery_uid(a:&mut Agreement):&mut UID{&mut a.id}

#[test_only]
fun exercise_activation(active:bool){
    let mut scenario=sui::test_scenario::begin(@0xb);
    let supplier=organization::fixture_authority(@0xb,3,scenario.ctx());
    let buyer=organization::fixture_authority(@0xa,2,scenario.ctx());
    let mut agreement=evidence_fixture(object::id(&buyer),object::id(&supplier),scenario.ctx());
    if(active){
        // A synthetic reference supplies the future funding module's local fixture.
        activate_funded(&mut agreement,object::id(&buyer),1);
        require_active(&agreement);
    }else{
        let clock=sui::clock::create_for_testing(scenario.ctx());
        dispatch(&mut agreement,&supplier,0,vector[],vector[],vector[],&clock,scenario.ctx());
        clock.destroy_for_testing();
    };
    store_evidence_fixture(agreement);
    organization::store_fixture(buyer);
    organization::store_fixture(supplier);
    scenario.end();
}
#[test] fun explicit_activation_fixture(){exercise_activation(true)}
#[test]
#[expected_failure(abort_code=E_STATE)]
fun inactive_dispatch_aborts(){exercise_activation(false)}

public(package) fun settlement_basis(a:&Agreement):(vector<u8>,u64,vector<u8>,vector<u64>){
    let ledger:&FulfillmentLedger=sui::dynamic_field::borrow(&a.id,FulfillmentKey{});
    (a.award,a.amount_mist,ledger.digest,ledger.terms.limits)
}
public(package) fun never_dispatched(a:&Agreement):bool{
    let ledger:&FulfillmentLedger=sui::dynamic_field::borrow(&a.id,FulfillmentKey{});
    let mut i=0;
    while(i < ledger.allocated.length()){if(ledger.allocated[i]!=0)return false;i=i+1};
    true
}
public(package) fun deactivate_settled(a:&mut Agreement,escrow:ID){
    let active:ID=sui::dynamic_field::remove(&mut a.id,ActiveAgreementKey{});
    assert!(active==escrow,E_STATE);
}

#[test_only]
public(package) fun financial_fixture(buyer:ID,supplier:ID,ctx:&mut TxContext):Agreement{
    let mut a=evidence_fixture(buyer,supplier,ctx);
    a.amount_mist=100;a.award=vector::tabulate!(16, |_| 7u8);
    let digest=vector::tabulate!(32, |_| 1u8);
    let terms=FulfillmentTerms{agreement:object::id(&a),award:a.award,commercial:a.commitment,lines:vector[b"L1"],units:vector[b"EA"],
        limits:vector[3],partial:true,delivery_start:0,delivery_end:999,inspection_ms:10,challenge_ms:10,
        location:digest,inspection:digest,acceptance:digest};
    sui::dynamic_field::add(&mut a.id,FulfillmentKey{},FulfillmentLedger{terms,digest,allocated:vector[0]});
    a
}

#[test_only]
public(package) fun fixture_schedule(a:&mut Agreement){
    let digest=vector::tabulate!(32, |_| 9u8);
    let terms=FulfillmentTerms{agreement:object::id(a),award:a.award,commercial:a.commitment,lines:vector[b"L1"],units:vector[b"EA"],
        limits:vector[10],partial:true,delivery_start:0,delivery_end:999,inspection_ms:10,challenge_ms:10,location:digest,inspection:digest,acceptance:digest};
    sui::dynamic_field::add(&mut a.id,FulfillmentKey{},FulfillmentLedger{terms,digest,allocated:vector[10]});
}

public struct AmendmentHead has copy,drop,store {}
public struct LotVersion has copy,drop,store {lot:vector<u8>}
public(package) fun amendment_basis(a:&Agreement):(u64,vector<u8>,vector<u64>){
    let ledger:&FulfillmentLedger=sui::dynamic_field::borrow(&a.id,FulfillmentKey{});
    let version=if(sui::dynamic_field::exists_(&a.id,AmendmentHead{}))
        *sui::dynamic_field::borrow<AmendmentHead,u64>(&a.id,AmendmentHead{}) else 1;
    (version,ledger.digest,ledger.allocated)
}
public(package) fun lot_version(a:&Agreement,lot:vector<u8>):u64{
    if(sui::dynamic_field::exists_(&a.id,LotVersion{lot}))
        *sui::dynamic_field::borrow<LotVersion,u64>(&a.id,LotVersion{lot}) else 1
}
public(package) fun advance_amendment(a:&mut Agreement,version:u64,digest:vector<u8>,remaining:vector<u64>){
    let ledger:&mut FulfillmentLedger=sui::dynamic_field::borrow_mut(&mut a.id,FulfillmentKey{});
    let mut i=0;
    while(i < remaining.length()){
        let limit=ledger.allocated[i]+remaining[i];
        *ledger.terms.limits.borrow_mut(i)=limit;
        i=i+1;
    };
    ledger.digest=digest;
    if(version==2)sui::dynamic_field::add(&mut a.id,AmendmentHead{},version)
    else *sui::dynamic_field::borrow_mut(&mut a.id,AmendmentHead{})=version;
}
