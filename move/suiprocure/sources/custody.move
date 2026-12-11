module suiprocure::custody;

use sui::clock::Clock;
use sui::dynamic_field as field;
use suiprocure::terms::{Self,Agreement};
use suiprocure::organization::{Self,Authority};
use suiprocure::evidence::{Self,Document};

const E_AUTH:u64=1;
const E_TRANSITION:u64=2;
public struct LotKey has copy,drop,store {lot:vector<u8>}
public struct EventKey has copy,drop,store {event:vector<u8>}
public struct Assignment has store {carrier:ID,wallet:address,phase:u8,sequence:u64}
public struct Observation has copy,drop,store {
    agreement:ID,lot:vector<u8>,event:vector<u8>,sequence:u64,stage:u8,actor:address,
    organization:ID,carrier:ID,wallet:address,quantities:vector<u64>,document:ID,
    version:u64,manifest:vector<u8>,time_ms:u64,
}

fun record(a:&mut Agreement,lot:vector<u8>,event:vector<u8>,sequence:u64,stage:u8,
    org:&Authority,carrier:ID,wallet:address,doc:&Document,version:u64,manifest:vector<u8>,clock:&Clock,ctx:&TxContext){
    assert!(event.length()==16,E_TRANSITION);
    evidence::verify_delivery_evidence(doc,a,version,manifest);
    let (quantities,_,_)=terms::shipment_bounds(a,lot);
    let observation=Observation{agreement:object::id(a),lot,event,sequence,stage,actor:ctx.sender(),
        organization:object::id(org),carrier,wallet,quantities,document:object::id(doc),version,manifest,time_ms:clock.timestamp_ms()};
    field::add(terms::delivery_uid(a),EventKey{event},observation);
    sui::event::emit(observation);
}
fun independent(a:&Agreement,carrier:&Authority){
    let (buyer,supplier)=terms::evidence_parties(a);
    assert!(object::id(carrier)!=buyer && object::id(carrier)!=supplier,E_AUTH);
}
public fun assign(a:&mut Agreement,lot:vector<u8>,event:vector<u8>,supplier:&Authority,nonce:u64,
    carrier:&Authority,wallet:address,carrier_nonce:u64,doc:&Document,version:u64,manifest:vector<u8>,clock:&Clock,ctx:&TxContext){
    let (_,seller)=terms::evidence_parties(a);
    assert!(seller==object::id(supplier) && wallet!=ctx.sender() && organization::registry_of(carrier)==organization::registry_of(supplier),E_AUTH);
    independent(a,carrier);
    organization::assert_authorized(supplier,nonce,3,seller,1,clock,ctx);
    organization::check_dispute_signer(carrier,carrier_nonce,wallet,4,object::id(a),clock);
    field::add(terms::delivery_uid(a),LotKey{lot},Assignment{carrier:object::id(carrier),wallet,phase:0,sequence:0});
    record(a,lot,event,0,0,supplier,object::id(carrier),wallet,doc,version,manifest,clock,ctx);
}

// An outgoing handover offer (2) needs a pickup (1) by the incoming custodian.
// A delivered shipment (3) is terminal for custody.
fun advance(s:&mut Assignment,actor:address,org:ID,expected:u64,stage:u8,next:ID,wallet:address){
    assert!(s.wallet==actor && s.carrier==org,E_AUTH);
    assert!(s.sequence==expected,E_TRANSITION);
    if(stage==2){
        assert!(s.phase==1 && wallet!=actor,E_TRANSITION);
        s.carrier=next;s.wallet=wallet;
    }else{
        assert!(next==org && wallet==actor && ((stage==1 && (s.phase==0 || s.phase==2)) || (stage==3 && s.phase==1)),E_TRANSITION);
    };
    s.phase=stage;s.sequence=expected+1;
}
public fun attest(a:&mut Agreement,lot:vector<u8>,event:vector<u8>,expected:u64,stage:u8,
    carrier:&Authority,nonce:u64,next:&Authority,wallet:address,next_nonce:u64,
    doc:&Document,version:u64,manifest:vector<u8>,clock:&Clock,ctx:&TxContext){
    organization::assert_authorized(carrier,nonce,4,object::id(a),1,clock,ctx);
    independent(a,next);
    assert!(organization::registry_of(next)==organization::registry_of(carrier),E_AUTH);
    organization::check_dispute_signer(next,next_nonce,wallet,4,object::id(a),clock);
    let s:&mut Assignment=field::borrow_mut(terms::delivery_uid(a),LotKey{lot});
    advance(s,ctx.sender(),object::id(carrier),expected,stage,object::id(next),wallet);
    record(a,lot,event,expected+1,stage,carrier,object::id(next),wallet,doc,version,manifest,clock,ctx);
}

#[test_only]
fun exercise(mode:u8){
    let org=object::id_from_address(@0x1);let next=object::id_from_address(@0x2);
    let mut s=Assignment{carrier:org,wallet:@0xa,phase:0,sequence:0};
    advance(&mut s,@0xa,org,0,1,org,@0xa);
    if(mode==1)advance(&mut s,@0xa,org,0,1,org,@0xa);
    advance(&mut s,@0xa,org,1,2,next,@0xb);
    if(mode==2)advance(&mut s,@0xa,org,2,3,org,@0xa);
    advance(&mut s,@0xb,next,2,1,next,@0xb);
    advance(&mut s,@0xb,next,3,3,next,@0xb);
    if(mode==3)advance(&mut s,@0xb,next,4,3,next,@0xb);
    let Assignment{carrier:_,wallet:_,phase,sequence}=s;
    assert!(phase==3 && sequence==4);
}
#[test] fun transferred_delivery(){exercise(0)}
#[test,expected_failure(abort_code=E_TRANSITION)] fun replay(){exercise(1)}
#[test,expected_failure(abort_code=E_AUTH)] fun former_holder(){exercise(2)}
#[test,expected_failure(abort_code=E_TRANSITION)] fun duplicate_delivery(){exercise(3)}
