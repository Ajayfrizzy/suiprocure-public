module suiprocure::escrow;

// D0 §4 uses cumulative line entitlement so shipment splits preserve every MIST.
public(package) fun incremental_entitlement(line_total:u64,ordered:u64,previous:u64,current:u64):u64 {
    assert!(ordered>0 && current>=previous && current<=ordered,1);
    let total=line_total as u128;
    let denominator=ordered as u128;
    ((total*(current as u128)/denominator - total*(previous as u128)/denominator) as u64)
}

#[test]
fun last_unit_collects_residual(){
    assert!(incremental_entitlement(100,3,0,1)==33);
    assert!(incremental_entitlement(100,3,1,2)==33);
    assert!(incremental_entitlement(100,3,2,3)==34);
}
#[test]
fun full_width_product(){
    assert!(incremental_entitlement(18446744073709551615,18446744073709551615,0,18446744073709551615)==18446744073709551615);
}
#[test]
#[expected_failure(abort_code=1)]
fun excess_quantity(){incremental_entitlement(10,4,0,5);}

use sui::balance::{Self,Balance};
use sui::coin::{Self,Coin};
use sui::sui::SUI;
use sui::clock::Clock;
use suiprocure::terms::{Self,Agreement};
use suiprocure::organization::{Self,Authority};
use suiprocure::delivery;

const E_TERMS:u64=2;
const E_PARTY:u64=3;
const E_CLOSED:u64=4;

public struct Schedule has copy,drop,store {
    agreement:ID, fulfillment:vector<u8>,buyer_recipient:address,supplier_recipient:address,
    line_totals:vector<u64>,
}
public struct Offer has key {id:UID,schedule:Schedule,signer:address,nonce:u64,expires:u64}
public struct Escrow has key {
    id:UID,schedule:Schedule,principal:u64,limits:vector<u64>,settled:vector<u64>,
    funds:Balance<SUI>,paid:u64,refunded:u64,closed:bool,
}
public struct FundingKey has copy,drop,store {}
public struct PaidLot has copy,drop,store {lot:vector<u8>}
public struct Cancellation has key {id:UID,escrow:ID,signer:address,nonce:u64,expires:u64}
public struct FinancialEvent has copy,drop {
    escrow:ID,agreement:ID,action:u8,actor:address,recipient:address,amount:u64,
    principal:u64,paid:u64,refunded:u64,locked:u64,
}

fun commitment(s:&Schedule):vector<u8>{
    let mut bytes=b"suiprocure.settlement.v1\n";
    bytes.append(std::bcs::to_bytes(s));
    std::hash::sha2_256(bytes)
}
public fun propose(a:&Agreement,supplier:&Authority,nonce:u64,buyer_recipient:address,supplier_recipient:address,
    line_totals:vector<u64>,expires:u64,clock:&Clock,ctx:&mut TxContext){
    let (_,party)=terms::evidence_parties(a);
    let (award,amount,fulfillment,limits)=terms::settlement_basis(a);
    assert!(object::id(supplier)==party && buyer_recipient!=@0x0 && supplier_recipient!=@0x0,E_PARTY);
    organization::check_commercial_limit(supplier,nonce,ctx.sender(),3,award,amount,clock);
    assert!(line_totals.length()==limits.length() && expires>clock.timestamp_ms(),E_TERMS);
    let mut total=0;let mut i=0;
    while(i < line_totals.length()){total=total+line_totals[i];i=i+1};
    assert!(total==amount,E_TERMS);
    let schedule=Schedule{agreement:object::id(a),fulfillment,buyer_recipient,supplier_recipient,line_totals};
    transfer::share_object(Offer{id:object::new(ctx),schedule,signer:ctx.sender(),nonce,expires});
}
fun observe(e:&Escrow,action:u8,recipient:address,amount:u64,ctx:&TxContext){
    let locked=e.funds.value();
    assert!(e.principal==e.paid+e.refunded+locked,E_TERMS);
    sui::event::emit(FinancialEvent{escrow:object::id(e),agreement:e.schedule.agreement,action,
        actor:ctx.sender(),recipient,amount,principal:e.principal,paid:e.paid,refunded:e.refunded,locked});
}
public fun fund(a:&mut Agreement,offer:Offer,buyer:&mut Authority,supplier:&Authority,commercial_nonce:u64,
    funding_nonce:u64,expected:vector<u8>,payment:Coin<SUI>,clock:&Clock,ctx:&mut TxContext){
    let Offer{id,schedule,signer,nonce,expires}=offer;
    let (buyer_id,supplier_id)=terms::evidence_parties(a);
    let (award,principal,fulfillment,limits)=terms::settlement_basis(a);
    assert!(object::id(buyer)==buyer_id && object::id(supplier)==supplier_id && signer!=ctx.sender(),E_PARTY);
    assert!(schedule.agreement==object::id(a) && schedule.fulfillment==fulfillment &&
        commitment(&schedule)==expected && expires>clock.timestamp_ms() && payment.value()==principal,E_TERMS);
    organization::check_commercial_limit(supplier,nonce,signer,3,award,principal,clock);
    organization::check_commercial_limit(buyer,commercial_nonce,ctx.sender(),2,award,principal,clock);
    organization::consume_funding_limit(buyer,funding_nonce,object::id(a),principal,clock,ctx);
    let settled=vector::tabulate!(limits.length(), |_| 0u64);
    let escrow=Escrow{id:object::new(ctx),schedule,principal,limits,settled,funds:payment.into_balance(),
        paid:0,refunded:0,closed:false};
    sui::dynamic_field::add(terms::delivery_uid(a),FundingKey{},object::id(&escrow));
    terms::activate_funded(a,object::id(&escrow),principal);
    observe(&escrow,1,object::id_address(&escrow),principal,ctx);
    transfer::share_object(escrow);id.delete();
}
public fun payout(e:&mut Escrow,a:&mut Agreement,supplier:&Authority,nonce:u64,lot:vector<u8>,clock:&Clock,ctx:&mut TxContext){
    let (_,party)=terms::evidence_parties(a);
    assert!(!e.closed && e.schedule.agreement==object::id(a) && party==object::id(supplier),E_PARTY);
    let (award,principal,_,_)=terms::settlement_basis(a);
    organization::check_commercial_limit(supplier,nonce,ctx.sender(),3,award,principal,clock);
    let accepted=delivery::accepted_for_settlement(a,lot);
    sui::dynamic_field::add(&mut e.id,PaidLot{lot},true);
    let positions=disputed_positions(e);
    let mut amount=0;let mut i=0;
    let version=terms::lot_version(a,lot);
    if(version>1)amount=version_entitlement(e,version,&accepted) else while(i < accepted.length()){
        let prev=e.settled[i];let current=prev+accepted[i];
        amount=amount+incremental_entitlement(e.schedule.line_totals[i],e.limits[i],prev+positions[i],current+positions[i]);
        *e.settled.borrow_mut(i)=current;i=i+1;
    };
    e.paid=e.paid+amount;
    if(amount>0)transfer::public_transfer(coin::from_balance(e.funds.split(amount),ctx),e.schedule.supplier_recipient);
    observe(e,2,e.schedule.supplier_recipient,amount,ctx);
}
public fun consent_unused_refund(e:&Escrow,a:&Agreement,supplier:&Authority,nonce:u64,expires:u64,clock:&Clock,ctx:&mut TxContext){
    let (_,party)=terms::evidence_parties(a);
    assert!(!e.closed && object::id(supplier)==party && object::id(a)==e.schedule.agreement && expires>clock.timestamp_ms(),E_PARTY);
    assert!(terms::never_dispatched(a),E_TERMS);
    let (award,principal,_,_)=terms::settlement_basis(a);
    organization::check_commercial_limit(supplier,nonce,ctx.sender(),3,award,principal,clock);
    let (version,_,_)=terms::amendment_basis(a);
    let mut c=Cancellation{id:object::new(ctx),escrow:object::id(e),signer:ctx.sender(),nonce,expires};
    sui::dynamic_field::add(&mut c.id,ScheduleVersion{version},true);
    transfer::share_object(c);
}
public fun refund_unused(e:&mut Escrow,a:&mut Agreement,c:Cancellation,buyer:&Authority,supplier:&Authority,nonce:u64,clock:&Clock,ctx:&mut TxContext){
    let Cancellation{id:mut id,escrow,signer,nonce:supplier_nonce,expires}=c;
    let (b,s)=terms::evidence_parties(a);
    assert!(object::id(buyer)==b && object::id(supplier)==s && signer!=ctx.sender(),E_PARTY);
    assert!(!e.closed && escrow==object::id(e) && e.schedule.agreement==object::id(a) && terms::never_dispatched(a) && expires>clock.timestamp_ms(),E_TERMS);
    let (award,principal,_,_)=terms::settlement_basis(a);
    organization::check_commercial_limit(buyer,nonce,ctx.sender(),2,award,principal,clock);
    organization::check_commercial_limit(supplier,supplier_nonce,signer,3,award,principal,clock);
    let (version,_,_)=terms::amendment_basis(a);
    if(version>1 || sui::dynamic_field::exists_(&id,ScheduleVersion{version}))assert!(sui::dynamic_field::remove<ScheduleVersion,bool>(&mut id,ScheduleVersion{version}),E_TERMS);
    let refund=e.funds.value();e.refunded=e.refunded+refund;e.closed=true;
    transfer::public_transfer(coin::from_balance(e.funds.withdraw_all(),ctx),e.schedule.buyer_recipient);
    terms::deactivate_settled(a,escrow);observe(e,3,e.schedule.buyer_recipient,refund,ctx);id.delete();
}
public fun close(e:&mut Escrow,a:&mut Agreement,org:&Authority,nonce:u64,clock:&Clock,ctx:&mut TxContext){
    let (b,s)=terms::evidence_parties(a);
    assert!(object::id(org)==b || object::id(org)==s,E_PARTY);
    let (award,principal,_,_)=terms::settlement_basis(a);
    organization::check_commercial_limit(org,nonce,ctx.sender(),if(object::id(org)==b) 2 else 3,award,principal,clock);
    let positions=disputed_positions(e);
    let (head,_,_)=terms::amendment_basis(a);
    let mut v=1;
    while(v<=head){
        let (base,limits,consumed)=if(v==1)(vector::tabulate!(e.limits.length(), |_| 0u64),e.limits,
            vector::tabulate!(e.limits.length(), |j| positions[j]+e.settled[j])) else {
            let state:&VersionState=sui::dynamic_field::borrow(&e.id,ScheduleVersion{version:v});
            (state.terms.allocated,state.terms.remaining,state.positions)};
        let mut i=0;
        while(i < limits.length()){
            let target=if(v==head)limits[i] else {
                let next:&VersionState=sui::dynamic_field::borrow(&e.id,ScheduleVersion{version:v+1});next.terms.allocated[i]-base[i]};
            assert!(consumed[i]==target,E_CLOSED);i=i+1;
        };v=v+1;
    };
    assert!(!e.closed && e.schedule.agreement==object::id(a) && e.funds.value()==0,E_CLOSED);
    e.closed=true;terms::deactivate_settled(a,object::id(e));observe(e,4,@0x0,0,ctx);
}

#[test_only]
fun exercise(mode:u8){
    let mut scenario=sui::test_scenario::begin(@0xa);
    let mut buyer=organization::fixture_authority(@0xa,2,scenario.ctx());
    let mut supplier=organization::fixture_authority(@0xb,3,scenario.ctx());
    let mut a=terms::financial_fixture(object::id(&buyer),object::id(&supplier),scenario.ctx());
    let clock=sui::clock::create_for_testing(scenario.ctx());
    let (award,_,_,_)=terms::settlement_basis(&a);
    organization::authorize_ratification(&mut buyer,0,award,200,999,&clock,scenario.ctx());
    let nonce=organization::invite_bounded(&mut buyer,@0xa,2,object::id(&a),4,200,999,&clock,scenario.ctx());
    organization::accept(&mut buyer,nonce,&clock,scenario.ctx());
    scenario.next_tx(@0xb);
    organization::authorize_ratification(&mut supplier,0,award,200,999,&clock,scenario.ctx());
    propose(&a,&supplier,0,@0xc,@0xd,vector[100],900,&clock,scenario.ctx());
    if(mode==2)propose(&a,&supplier,0,@0xc,@0xd,vector[100],900,&clock,scenario.ctx());
    scenario.next_tx(@0xa);
    let offer=scenario.take_shared<Offer>();
    let digest=commitment(&offer.schedule);
    fund(&mut a,offer,&mut buyer,&supplier,0,nonce,digest,
        coin::mint_for_testing<SUI>(if(mode==1) 99 else 100,scenario.ctx()),&clock,scenario.ctx());
    if(mode==2){
        let other=scenario.take_shared<Offer>();
        fund(&mut a,other,&mut buyer,&supplier,0,nonce,digest,coin::mint_for_testing<SUI>(100,scenario.ctx()),&clock,scenario.ctx());
    };
    scenario.next_tx(if(mode==3) @0xe else @0xb);
    let mut e=scenario.take_shared<Escrow>();
    if(mode==5 || mode==6){
        consent_unused_refund(&e,&a,&supplier,0,999,&clock,scenario.ctx());
        scenario.next_tx(if(mode==6) @0xe else @0xa);
        let c=scenario.take_shared<Cancellation>();
        refund_unused(&mut e,&mut a,c,&buyer,&supplier,0,&clock,scenario.ctx());
        scenario.next_tx(@0xc);
        let refund=scenario.take_from_sender<Coin<SUI>>();
        assert!(refund.value()==100 && e.closed && e.refunded==100);
        coin::burn_for_testing(refund);
    }else if(mode>=7){
        let (_,old,_)=terms::amendment_basis(&a);
        let lot=vector::tabulate!(16, |_| 1u8);
        terms::dispatch(&mut a,&supplier,0,lot,old,vector[1],&clock,scenario.ctx());
        delivery::fixture_final_part(&mut a,lot,1);
        payout(&mut e,&mut a,&supplier,0,lot,&clock,scenario.ctx());
        if(mode==11){
            let other=vector::tabulate!(16, |_| 4u8);
            terms::dispatch(&mut a,&supplier,0,other,old,vector[1],&clock,scenario.ctx());
            delivery::fixture_contested(&mut a,other,vector[1]);
            assert!(reserve_dispute(&mut e,&mut a,other)==33);
        };
        let refund=if(mode==9)17 else 0;
        let deposit=if(mode==9)0 else 13;
        let cost=if(mode==9)50 else if(mode==11)47 else 80;
        propose_amendment(&e,&a,&supplier,0,2,old,if(mode==11)vector[2] else vector[1],vector[4],vector[cost],vector[],deposit,refund,900,&clock,scenario.ctx());
        if(mode==10)terms::dispatch(&mut a,&supplier,0,vector::tabulate!(16, |_| 3u8),old,vector[1],&clock,scenario.ctx());
        scenario.next_tx(@0xa);
        let amendment=scenario.take_shared<AmendmentOffer>();let digest=amendment_hash(&amendment.terms);
        activate_amendment(&mut e,&mut a,amendment,&mut buyer,&supplier,0,nonce,digest,
            coin::mint_for_testing<SUI>(if(mode==8)12 else deposit,scenario.ctx()),&clock,scenario.ctx());
        assert!(e.paid==33 && e.funds.value()==cost+(if(mode==11)33 else 0) && e.refunded==refund);
        if(mode==11)settle_dispute(&mut e,object::id(&a),vector::tabulate!(16, |_| 4u8),0,33,scenario.ctx());
        scenario.next_tx(@0xb);
        let next=vector::tabulate!(16, |_| 2u8);
        terms::dispatch(&mut a,&supplier,0,next,digest,vector[4],&clock,scenario.ctx());
        delivery::fixture_final_part(&mut a,next,4);
        payout(&mut e,&mut a,&supplier,0,next,&clock,scenario.ctx());
        close(&mut e,&mut a,&supplier,0,&clock,scenario.ctx());
        assert!(e.closed && e.principal==e.paid+e.refunded && e.paid==33+cost);
    }else{
        delivery::fixture_final_part(&mut a,b"lot1",1);
        payout(&mut e,&mut a,&supplier,0,b"lot1",&clock,scenario.ctx());
        assert!(e.paid==33 && e.funds.value()==67);
        if(mode==4)payout(&mut e,&mut a,&supplier,0,b"lot1",&clock,scenario.ctx());
        delivery::fixture_final_part(&mut a,b"lot2",2);
        payout(&mut e,&mut a,&supplier,0,b"lot2",&clock,scenario.ctx());
        close(&mut e,&mut a,&supplier,0,&clock,scenario.ctx());
        scenario.next_tx(@0xd);
        let first=scenario.take_from_sender<Coin<SUI>>();
        let second=scenario.take_from_sender<Coin<SUI>>();
        assert!(first.value()+second.value()==100 && e.closed && e.funds.value()==0);
        coin::burn_for_testing(first);coin::burn_for_testing(second);
    };
    sui::test_scenario::return_shared(e);terms::store_evidence_fixture(a);
    organization::store_fixture(buyer);organization::store_fixture(supplier);clock.destroy_for_testing();scenario.end();
}
#[test] fun exact_funding_partial_payout_and_close(){exercise(0)}
#[test]
#[expected_failure(abort_code=E_TERMS)]
fun wrong_funding(){exercise(1)}
#[test]
#[expected_failure(abort_code=sui::dynamic_field::EFieldAlreadyExists)]
fun duplicate_funding(){exercise(2)}
#[test]
#[expected_failure(abort_code=suiprocure::organization::E_SCOPE)]
fun unauthorized_payout(){exercise(3)}
#[test]
#[expected_failure(abort_code=sui::dynamic_field::EFieldAlreadyExists)]
fun duplicate_payout(){exercise(4)}
#[test] fun bilateral_unused_refund(){exercise(5)}
#[test]
#[expected_failure(abort_code=suiprocure::organization::E_SCOPE)]
fun unauthorized_refund(){exercise(6)}

// Additional quantity positions consumed by scoped dispute reserves. Accepted
// quantities remain separate for delivery reporting and paid-lot replay checks.
public struct DisputeBasis has copy,drop,store {}
public struct DisputeLot has copy,drop,store {lot:vector<u8>}
public struct Hold has store {amount:u64,settled:bool}
fun disputed_positions(e:&Escrow):vector<u64>{
    if(sui::dynamic_field::exists_(&e.id,DisputeBasis{})){
        *sui::dynamic_field::borrow<DisputeBasis,vector<u64>>(&e.id,DisputeBasis{})
    }else vector::tabulate!(e.limits.length(), |_| 0u64)
}
public(package) fun reserve_dispute(e:&mut Escrow,a:&mut Agreement,lot:vector<u8>):u64{
    assert!(!e.closed && object::id(a)==e.schedule.agreement,E_CLOSED);
    let q=delivery::final_contested(a,lot);
    let mut positions=disputed_positions(e);
    let mut i=0;let mut amount=0;
    let version=terms::lot_version(a,lot);
    if(version>1)amount=version_entitlement(e,version,&q) else while(i < q.length()){
        let start=e.settled[i]+positions[i];
        amount=amount+incremental_entitlement(e.schedule.line_totals[i],e.limits[i],start,start+q[i]);
        let next=positions[i]+q[i];*positions.borrow_mut(i)=next;
        i=i+1;
    };
    assert!(amount>0 && amount<=e.funds.value(),E_TERMS);
    if(sui::dynamic_field::exists_(&e.id,DisputeBasis{})){
        *sui::dynamic_field::borrow_mut(&mut e.id,DisputeBasis{})=positions;
    }else sui::dynamic_field::add(&mut e.id,DisputeBasis{},positions);
    sui::dynamic_field::add(&mut e.id,DisputeLot{lot},Hold{amount,settled:false});
    amount
}
public(package) fun settle_dispute(e:&mut Escrow,agreement:ID,lot:vector<u8>,supplier:u64,buyer:u64,ctx:&mut TxContext){
    assert!(!e.closed && e.schedule.agreement==agreement,E_CLOSED);
    let hold:&mut Hold=sui::dynamic_field::borrow_mut(&mut e.id,DisputeLot{lot});
    assert!(!hold.settled && supplier<=hold.amount && buyer==hold.amount-supplier,E_TERMS);
    hold.settled=true;
    e.paid=e.paid+supplier;e.refunded=e.refunded+buyer;
    if(supplier>0)transfer::public_transfer(coin::from_balance(e.funds.split(supplier),ctx),e.schedule.supplier_recipient);
    if(buyer>0)transfer::public_transfer(coin::from_balance(e.funds.split(buyer),ctx),e.schedule.buyer_recipient);
    observe(e,5,e.schedule.supplier_recipient,supplier,ctx);
    observe(e,6,e.schedule.buyer_recipient,buyer,ctx);
}

#[test_only]
public(package) fun fixture_offer_digest(o:&Offer):vector<u8>{commitment(&o.schedule)}

public struct Amendment has copy,drop,store {
    agreement:ID,escrow:ID,version:u64,previous:vector<u8>,allocated:vector<u64>,
    remaining:vector<u64>,totals:vector<u64>,specification:vector<u8>,deposit:u64,refund:u64,expires:u64,
}
public struct AmendmentOffer has key {id:UID,terms:Amendment,signer:address,nonce:u64}
public struct InspectorConsent has copy,drop,store {}
public struct Consent has store {wallet:address,nonce:u64}
public struct ScheduleVersion has copy,drop,store {version:u64}
public struct VersionState has store {terms:Amendment,positions:vector<u64>}
public struct AmendmentObserved has copy,drop {
    terms:Amendment,commitment:vector<u8>,proposal:ID,stage:u8,signer:address,principal:u64,paid:u64,refunded:u64,locked:u64,
}

fun amendment_hash(t:&Amendment):vector<u8>{
    let mut bytes=b"suiprocure.amendment.v1\n";
    bytes.append(std::bcs::to_bytes(t));
    std::hash::sha2_256(bytes)
}

fun amendment_amounts(e:&Escrow,a:&Agreement,t:&Amendment,clock:&Clock):u64{
    let (head,previous,allocated)=terms::amendment_basis(a);
    assert!(!e.closed && e.schedule.agreement==object::id(a) && t.escrow==object::id(e) &&
        t.agreement==object::id(a) && t.version==head+1 && t.previous==previous && t.allocated==allocated &&
        t.expires>clock.timestamp_ms() && (t.specification.is_empty() || t.specification.length()==32),E_TERMS);
    let (base,limits,totals)=if(head==1)(vector::tabulate!(allocated.length(), |_| 0u64),e.limits,e.schedule.line_totals)
        else {let state:&VersionState=sui::dynamic_field::borrow(&e.id,ScheduleVersion{version:head});
            (state.terms.allocated,state.terms.remaining,state.terms.totals)};
    assert!(t.remaining.length()==limits.length() && t.totals.length()==limits.length(),E_TERMS);
    let mut freed=0;let mut cost=0;let mut i=0;
    while(i < limits.length()){
        let assigned=allocated[i]-base[i];
        assert!(assigned<=limits[i] && (t.remaining[i]>0 || t.totals[i]==0),E_TERMS);
        let protected=if(limits[i]==0)0 else incremental_entitlement(totals[i],limits[i],0,assigned);
        freed=freed+(totals[i]-protected);cost=cost+t.totals[i];i=i+1;
    };
    assert!(t.deposit==(if(cost>freed)cost-freed else 0) && t.refund==(if(freed>cost)freed-cost else 0),E_TERMS);
    // Commercial limits cover the full protected and prospective contractual value.
    let mut original=0; let mut j=0;
    while(j < e.schedule.line_totals.length()){original=original+e.schedule.line_totals[j];j=j+1};
    let mut v=2;
    while(v<=head){let h:&VersionState=sui::dynamic_field::borrow(&e.id,ScheduleVersion{version:v});
        original=original+h.terms.deposit-h.terms.refund;v=v+1};
    original+t.deposit-t.refund
}

fun amendment_event(e:&Escrow,t:Amendment,proposal:ID,stage:u8,ctx:&TxContext){
    assert!(e.principal==e.paid+e.refunded+e.funds.value(),E_TERMS);
    sui::event::emit(AmendmentObserved{terms:t,commitment:amendment_hash(&t),proposal,stage,signer:ctx.sender(),
        principal:e.principal,paid:e.paid,refunded:e.refunded,locked:e.funds.value()});
}

public fun propose_amendment(e:&Escrow,a:&Agreement,supplier:&Authority,nonce:u64,version:u64,previous:vector<u8>,allocated:vector<u64>,
    remaining:vector<u64>,totals:vector<u64>,specification:vector<u8>,deposit:u64,refund:u64,expires:u64,clock:&Clock,ctx:&mut TxContext){
    let (_,s)=terms::evidence_parties(a);assert!(object::id(supplier)==s,E_PARTY);
    let t=Amendment{agreement:object::id(a),escrow:object::id(e),version,previous,allocated,remaining,totals,specification,deposit,refund,expires};
    let value=amendment_amounts(e,a,&t,clock);
    let (award,_,_,_)=terms::settlement_basis(a);
    organization::check_commercial_limit(supplier,nonce,ctx.sender(),3,award,if(value==0)1 else value,clock);
    let offer=AmendmentOffer{id:object::new(ctx),terms:t,signer:ctx.sender(),nonce};
    amendment_event(e,t,object::id(&offer),1,ctx);
    transfer::share_object(offer);
}
public fun consent_amendment(e:&Escrow,a:&Agreement,o:&mut AmendmentOffer,buyer:&Authority,nonce:u64,expected:vector<u8>,clock:&Clock,ctx:&TxContext){
    let (b,_)=terms::evidence_parties(a);
    assert!(object::id(buyer)==b && !o.terms.specification.is_empty() && expected==amendment_hash(&o.terms),E_PARTY);
    amendment_amounts(e,a,&o.terms,clock);
    organization::check_inspector_signature(buyer,nonce,ctx.sender(),object::id(a),clock);
    sui::dynamic_field::add(&mut o.id,InspectorConsent{},Consent{wallet:ctx.sender(),nonce});
    amendment_event(e,o.terms,object::id(o),2,ctx);
}
public fun activate_amendment(e:&mut Escrow,a:&mut Agreement,offer:AmendmentOffer,buyer:&mut Authority,supplier:&Authority,
    nonce:u64,funding_nonce:u64,expected:vector<u8>,payment:Coin<SUI>,clock:&Clock,ctx:&mut TxContext){
    let proposal=object::id(&offer);
    let AmendmentOffer{id:mut id,terms:t,signer,nonce:supplier_nonce}=offer;
    let (b,s)=terms::evidence_parties(a);
    assert!(object::id(buyer)==b && object::id(supplier)==s && signer!=ctx.sender() && expected==amendment_hash(&t),E_PARTY);
    let value=amendment_amounts(e,a,&t,clock);
    let (award,_,_,_)=terms::settlement_basis(a);
    organization::check_commercial_limit(supplier,supplier_nonce,signer,3,award,if(value==0)1 else value,clock);
    organization::check_commercial_limit(buyer,nonce,ctx.sender(),2,award,if(value==0)1 else value,clock);
    if(!t.specification.is_empty()){
        let Consent{wallet,nonce:grant}=sui::dynamic_field::remove(&mut id,InspectorConsent{});
        organization::check_inspector_signature(buyer,grant,wallet,object::id(a),clock);
    };
    assert!(payment.value()==t.deposit,E_TERMS);
    if(t.deposit>0)organization::consume_funding_limit(buyer,funding_nonce,object::id(a),t.deposit,clock,ctx);
    e.funds.join(payment.into_balance());e.principal=e.principal+t.deposit;
    if(t.refund>0){transfer::public_transfer(coin::from_balance(e.funds.split(t.refund),ctx),e.schedule.buyer_recipient);
        e.refunded=e.refunded+t.refund};
    terms::advance_amendment(a,t.version,expected,t.remaining);
    sui::dynamic_field::add(&mut e.id,ScheduleVersion{version:t.version},VersionState{terms:t,positions:vector::tabulate!(t.remaining.length(), |_| 0u64)});
    amendment_event(e,t,proposal,3,ctx);id.delete();
}

fun version_entitlement(e:&mut Escrow,version:u64,q:&vector<u64>):u64{
    let state:&mut VersionState=sui::dynamic_field::borrow_mut(&mut e.id,ScheduleVersion{version});
    let mut amount=0;let mut i=0;
    while(i < q.length()){
        let previous=state.positions[i];let current=previous+q[i];
        if(q[i]>0)amount=amount+incremental_entitlement(state.terms.totals[i],state.terms.remaining[i],previous,current);
        *state.positions.borrow_mut(i)=current;i=i+1;
    };
    amount
}

#[test] fun amendment_funded_partial_payout(){exercise(7)}
#[test, expected_failure(abort_code=E_TERMS)] fun amendment_insufficient_funding(){exercise(8)}
#[test] fun amendment_bilateral_surplus(){exercise(9)}
#[test, expected_failure(abort_code=E_TERMS)] fun amendment_concurrent_dispatch(){exercise(10)}

#[test] fun amendment_preserves_open_dispute_hold(){exercise(11)}
