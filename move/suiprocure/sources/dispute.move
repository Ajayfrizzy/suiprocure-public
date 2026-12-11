module suiprocure::dispute;

// Terminal M6 allocations are denominated in MIST and inherit the two
// beneficiaries already bound by escrow. No recipient parameter is accepted.
public struct Disposition has copy,drop,store {supplier_mist:u64,buyer_mist:u64}
public(package) fun terminal_split(held_mist:u64,supplier_mist:u64,buyer_mist:u64):Disposition {
    assert!(held_mist>0 && supplier_mist<=held_mist && buyer_mist==held_mist-supplier_mist,1);
    Disposition{supplier_mist,buyer_mist}
}

#[test]
fun split_preserves_scoped_hold(){
    let Disposition{supplier_mist,buyer_mist}=terminal_split(100,33,67);
    assert!(supplier_mist==33 && buyer_mist==67);
}
#[test]
#[expected_failure(abort_code=1)]
fun cannot_allocate_previously_settled_principal(){terminal_split(67,33,67);}

// Internal voting record. Creation requires an upstream appointment verifier.
public struct Ballot has store,drop {
    agreement:ID, lot:vector<u8>, held:u64, panel:vector<address>,
    opens:u64, deadline:u64, appeal_ms:u64, voters:vector<address>,
    choices:vector<vector<u8>>, provisional:vector<u8>, appeal_until:u64,
}
fun ballot(agreement:ID,lot:vector<u8>,held:u64,panel:vector<address>,opens:u64,deadline:u64,appeal_ms:u64):Ballot{
    assert!(panel.length()==3 && panel[0]!=panel[1] && panel[1]!=panel[2] && panel[0]!=panel[2],2);
    assert!(held>0 && opens < deadline && appeal_ms>0,3);
    Ballot{agreement,lot,held,panel,opens,deadline,appeal_ms,voters:vector[],choices:vector[],provisional:vector[],appeal_until:0}
}
fun decision(b:&Ballot,supplier:u64,buyer:u64,reason:vector<u8>):vector<u8>{
    terminal_split(b.held,supplier,buyer);
    assert!(reason.length()==32,4);
    let mut bytes=b"suiprocure.dispute.decision.v1\n";
    bytes.append(std::bcs::to_bytes(&b.agreement));bytes.append(std::bcs::to_bytes(&b.lot));
    bytes.append(std::bcs::to_bytes(&supplier));bytes.append(std::bcs::to_bytes(&buyer));bytes.append(reason);
    std::hash::sha2_256(bytes)
}
fun vote(b:&mut Ballot,signer:address,now:u64,supplier:u64,buyer:u64,reason:vector<u8>){
    assert!(b.panel.contains(&signer) && !b.voters.contains(&signer),5);
    assert!(now>=b.opens && now < b.deadline && b.provisional.is_empty(),6);
    let choice=decision(b,supplier,buyer,reason);
    if(b.choices.contains(&choice)){b.provisional=choice;b.appeal_until=now+b.appeal_ms};
    b.voters.push_back(signer);b.choices.push_back(choice);
}
#[test_only]
fun example():Ballot{ballot(sui::object::id_from_address(@0x1),b"lot",100,vector[@0xa,@0xb,@0xc],10,30,20)}
#[test]
fun quorum_requires_identical_reason_and_split(){
    let mut b=example();let reason=vector::tabulate!(32, |_| 1u8);
    vote(&mut b,@0xa,10,33,67,reason);
    vote(&mut b,@0xb,11,34,66,reason);
    assert!(b.provisional.is_empty());
    vote(&mut b,@0xc,12,33,67,reason);
    assert!(b.provisional==decision(&b,33,67,reason) && b.appeal_until==32);
}
#[test]
#[expected_failure(abort_code=5)]
fun duplicate_vote(){let mut b=example();let r=vector::tabulate!(32, |_| 1u8);vote(&mut b,@0xa,10,0,100,r);vote(&mut b,@0xa,12,0,100,r);}
#[test]
#[expected_failure(abort_code=5)]
fun outsider_vote(){let mut b=example();vote(&mut b,@0xd,10,0,100,vector[]);}
#[test]
#[expected_failure(abort_code=6)]
fun deadline_excludes_late_vote(){let mut b=example();vote(&mut b,@0xa,30,0,100,vector[]);}

use suiprocure::arbitrator::{Self,Trust};
use suiprocure::organization::{Self,Authority};
use suiprocure::terms::{Self,Agreement};
use suiprocure::escrow::{Self,Escrow};
use suiprocure::evidence::{Self,Document};
use sui::clock::Clock;

const DAY:u64=86400000;
public struct Case has key {
    id:UID,agreement:ID,buyer:ID,supplier:ID,escrow:ID,trust:ID,award:vector<u8>,lot:vector<u8>,held:u64,
    alternate:vector<address>,round:u8,ballot:Ballot,supplier_mist:u64,buyer_mist:u64,settled:bool,
}
public struct CaseEvent has copy,drop {case_id:ID,agreement:ID,lot:vector<u8>,action:u8,actor:address,at:u64,reason:vector<u8>}
fun emit(c:&Case,action:u8,reason:vector<u8>,clock:&Clock,ctx:&TxContext){
    sui::event::emit(CaseEvent{case_id:object::id(c),agreement:c.agreement,lot:c.lot,action,actor:ctx.sender(),at:clock.timestamp_ms(),reason});
}
fun party(a:&Agreement,org:&Authority,nonce:u64,clock:&Clock,ctx:&TxContext){
    let (buyer,supplier)=terms::evidence_parties(a);
    assert!(object::id(org)==buyer || object::id(org)==supplier,2);
    organization::assert_authorized(org,nonce,if(object::id(org)==buyer)2 else 3,object::id(a),1,clock,ctx);
}
public fun open(a:&mut Agreement,e:&mut Escrow,lot:vector<u8>,org:&Authority,nonce:u64,doc:&Document,version:u64,
    manifest:vector<u8>,clock:&Clock,ctx:&mut TxContext){
    party(a,org,nonce,clock,ctx);
    evidence::verify_delivery_evidence(doc,a,version,manifest);
    let (trust,wallets,exchange_ms)=terms::panel(a);
    let held=escrow::reserve_dispute(e,a,lot);
    let start=clock.timestamp_ms()+exchange_ms;
    let (buyer,supplier)=terms::evidence_parties(a);
    let (award,_,_,_)=terms::settlement_basis(a);
    let c=Case{id:object::new(ctx),agreement:object::id(a),buyer,supplier,escrow:object::id(e),trust,award,lot,held,
        alternate:vector[wallets[3],wallets[4],wallets[5]],round:0,
        ballot:ballot(object::id(a),lot,held,vector[wallets[0],wallets[1],wallets[2]],start,start+7*DAY,3*DAY),
        supplier_mist:0,buyer_mist:0,settled:false};
    emit(&c,1,manifest,clock,ctx);transfer::share_object(c);
}
public fun cast(c:&mut Case,t:&Trust,buyer:&Authority,supplier:&Authority,to_supplier:u64,to_buyer:u64,reason:vector<u8>,clock:&Clock,ctx:&TxContext){
    assert!(!c.settled && object::id(t)==c.trust && object::id(buyer)==c.buyer && object::id(supplier)==c.supplier,2);
    arbitrator::eligible(t,ctx.sender(),buyer,supplier,c.award,clock);
    // Keep the signer in the replay ledger, but invalidate an ineligible vote.
    let mut i=c.ballot.voters.length();
    while(i>0){
        i=i-1;
        if(!arbitrator::vote_counts(t,c.ballot.voters[i],buyer,supplier,c.award,clock)){
            *c.ballot.choices.borrow_mut(i)=vector[];
        };
    };
    vote(&mut c.ballot,ctx.sender(),clock.timestamp_ms(),to_supplier,to_buyer,reason);
    if(!c.ballot.provisional.is_empty()){c.supplier_mist=to_supplier;c.buyer_mist=to_buyer;};
    emit(c,2,reason,clock,ctx);
}
fun start_alternate(c:&mut Case,start:u64){
    assert!(c.round==0 && !c.settled,6);
    c.round=1;c.supplier_mist=0;c.buyer_mist=0;
    c.ballot=ballot(c.agreement,c.lot,c.held,c.alternate,start,start+14*DAY,3*DAY);
}
public fun escalate(c:&mut Case,clock:&Clock,ctx:&TxContext){
    assert!(c.ballot.provisional.is_empty() && clock.timestamp_ms()>=c.ballot.deadline,6);
    let deadline=c.ballot.deadline;start_alternate(c,deadline);emit(c,3,vector[],clock,ctx);
}
public fun settle(c:&mut Case,e:&mut Escrow,clock:&Clock,ctx:&mut TxContext){
    assert!(!c.settled && c.escrow==object::id(e) && !c.ballot.provisional.is_empty() && clock.timestamp_ms()>=c.ballot.appeal_until,6);
    escrow::settle_dispute(e,c.agreement,c.lot,c.supplier_mist,c.buyer_mist,ctx);
    c.settled=true;emit(c,5,c.ballot.provisional,clock,ctx);
}

public fun appeal_conflict(c:&mut Case,a:&Agreement,org:&Authority,nonce:u64,t:&Trust,voter:address,
    doc:&Document,version:u64,manifest:vector<u8>,clock:&Clock,ctx:&TxContext){
    assert!(object::id(a)==c.agreement && c.trust==object::id(t) && c.round==0 && !c.settled,2);
    party(a,org,nonce,clock,ctx);
    evidence::verify_delivery_evidence(doc,a,version,manifest);
    assert!(!c.ballot.provisional.is_empty() && clock.timestamp_ms() < c.ballot.appeal_until,6);
    assert!(c.ballot.voters.contains(&voter) && arbitrator::recorded_conflict(t,voter,c.buyer,c.supplier,c.award),3);
    start_alternate(c,clock.timestamp_ms());emit(c,4,manifest,clock,ctx);
}

public struct JointOffer has key {id:UID,case_id:ID,org:ID,nonce:u64,signer:address,supplier:u64,buyer:u64,reason:vector<u8>}
public fun propose_joint(c:&Case,a:&Agreement,org:&Authority,nonce:u64,supplier:u64,buyer:u64,reason:vector<u8>,clock:&Clock,ctx:&mut TxContext){
    let now=clock.timestamp_ms();
    assert!(!c.settled && c.round==1 && c.ballot.provisional.is_empty() && c.agreement==object::id(a) &&
        now>=c.ballot.deadline && now < c.ballot.deadline+14*DAY,6);
    party(a,org,nonce,clock,ctx);decision(&c.ballot,supplier,buyer,reason);
    transfer::share_object(JointOffer{id:object::new(ctx),case_id:object::id(c),org:object::id(org),nonce,signer:ctx.sender(),supplier,buyer,reason});
}
public fun countersign_joint(c:&mut Case,a:&Agreement,offer:JointOffer,first:&Authority,org:&Authority,nonce:u64,
    expected:vector<u8>,clock:&Clock,ctx:&TxContext){
    let JointOffer{id,case_id,org:first_id,nonce:first_nonce,signer,supplier,buyer,reason}=offer;
    assert!(case_id==object::id(c) && c.agreement==object::id(a) && c.round==1 && !c.settled && c.ballot.provisional.is_empty(),6);
    let now=clock.timestamp_ms();
    assert!(now>=c.ballot.deadline && now < c.ballot.deadline+14*DAY,6);
    party(a,org,nonce,clock,ctx);
    assert!(first_id==object::id(first) && (first_id==c.buyer || first_id==c.supplier) && first_id!=object::id(org) && signer!=ctx.sender(),2);
    organization::check_dispute_signer(first,first_nonce,signer,if(first_id==c.buyer)2 else 3,c.agreement,clock);
    let choice=decision(&c.ballot,supplier,buyer,reason);
    assert!(choice==expected,4);
    c.ballot.provisional=choice;c.ballot.appeal_until=now+3*DAY;c.supplier_mist=supplier;c.buyer_mist=buyer;
    id.delete();emit(c,6,reason,clock,ctx);
}
public fun default_buyer(c:&mut Case,clock:&Clock,ctx:&TxContext){
    assert!(!c.settled && c.round==1 && c.ballot.provisional.is_empty() && clock.timestamp_ms()>=c.ballot.deadline+14*DAY,6);
    let reason=std::hash::sha2_256(b"suiprocure.default.buyer.v1");
    c.ballot.provisional=decision(&c.ballot,0,c.held,reason);
    c.supplier_mist=0;c.buyer_mist=c.held;c.ballot.appeal_until=c.ballot.deadline+17*DAY;
    emit(c,7,reason,clock,ctx);
}

public struct DisclosedVersion has copy,drop,store {document:ID,version:u64}
public struct Disclosure has store {owner:ID,manifest:vector<u8>,expires:u64}
public fun disclose(c:&mut Case,a:&Agreement,org:&Authority,nonce:u64,doc:&Document,
    version:u64,manifest:vector<u8>,expires:u64,clock:&Clock,ctx:&TxContext){
    assert!(!c.settled && object::id(a)==c.agreement && expires>clock.timestamp_ms(),6);
    evidence::authorize_case_disclosure(doc,a,org,nonce,version,manifest,clock,ctx);
    sui::dynamic_field::add(&mut c.id,DisclosedVersion{document:object::id(doc),version},
        Disclosure{owner:object::id(org),manifest,expires});
    emit(c,8,manifest,clock,ctx);
}
public fun withdraw_disclosure(c:&mut Case,a:&Agreement,org:&Authority,nonce:u64,doc:&Document,
    version:u64,clock:&Clock,ctx:&TxContext){
    assert!(object::id(a)==c.agreement,2);
    party(a,org,nonce,clock,ctx);
    let Disclosure{owner,manifest,expires:_}=sui::dynamic_field::remove(&mut c.id,DisclosedVersion{document:object::id(doc),version});
    assert!(owner==object::id(org),2);emit(c,9,manifest,clock,ctx);
}
entry fun seal_approve_panel(id:vector<u8>,c:&Case,a:&Agreement,t:&Trust,buyer:&Authority,supplier:&Authority,
    doc:&Document,version:u64,clock:&Clock,ctx:&TxContext){
    assert!(!c.settled && c.agreement==object::id(a) && c.trust==object::id(t) &&
        c.buyer==object::id(buyer) && c.supplier==object::id(supplier) && c.ballot.panel.contains(&ctx.sender()),2);
    arbitrator::eligible(t,ctx.sender(),buyer,supplier,c.award,clock);
    let disclosure:&Disclosure=sui::dynamic_field::borrow(&c.id,DisclosedVersion{document:object::id(doc),version});
    assert!(disclosure.expires>clock.timestamp_ms(),6);
    evidence::check_case_identity(doc,a,version,disclosure.manifest,id);
}

#[test_only]
public(package) fun verify_panel_release(id:vector<u8>,c:&Case,a:&Agreement,t:&Trust,buyer:&Authority,
    supplier:&Authority,doc:&Document,version:u64,clock:&Clock,ctx:&TxContext){
    seal_approve_panel(id,c,a,t,buyer,supplier,doc,version,clock,ctx);
}
