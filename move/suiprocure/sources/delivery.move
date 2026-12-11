module suiprocure::delivery;

use sui::clock::Clock;
use sui::dynamic_field as field;
use suiprocure::terms::{Self, Agreement};
use suiprocure::organization::{Self, Authority};
use suiprocure::evidence::{Self, Document};

const E_AUTH:u64=1;
const E_QUANTITY:u64=2;
const E_STATE:u64=3;

public struct ReceiptKey has copy,drop,store {lot:vector<u8>}
public struct InspectionKey has copy,drop,store {lot:vector<u8>}
public struct UsedEvidence has copy,drop,store {manifest:vector<u8>}
public struct Receipt has store {received:vector<u64>,inspection_deadline:u64}
public struct Inspection has store {conforming:vector<u64>,rejected:vector<u64>,contested:vector<u64>,challenge_deadline:u64}
public struct DeliveryObserved has copy,drop {
    agreement:ID,lot:vector<u8>,stage:u8,signer:address,time_ms:u64,document:ID,version:u64,manifest:vector<u8>,
    quantities:vector<u64>,rejected:vector<u64>,contested:vector<u64>,
}

fun check_role(a:&Agreement,org:&Authority,nonce:u64,role:u8,clock:&Clock,ctx:&TxContext){
    let (buyer,_)=terms::evidence_parties(a);
    assert!(object::id(org)==buyer,E_AUTH);
    organization::assert_authorized(org,nonce,role,object::id(a),1,clock,ctx);
}

public fun receive(a:&mut Agreement,lot:vector<u8>,org:&Authority,nonce:u64,received:vector<u64>,
    doc:&Document,version:u64,digest:vector<u8>,clock:&Clock,ctx:&mut TxContext){
    check_role(a,org,nonce,5,clock,ctx);
    evidence::verify_delivery_evidence(doc,a,version,digest);
    let (shipped,inspection_ms,_)=terms::shipment_bounds(a,lot);
    assert!(received.length()==shipped.length(),E_QUANTITY);
    let mut i=0;
    while(i < shipped.length()){assert!(received[i]<=shipped[i],E_QUANTITY);i=i+1};
    let now=clock.timestamp_ms();
    field::add(terms::delivery_uid(a),UsedEvidence{manifest:digest},true);
    field::add(terms::delivery_uid(a),ReceiptKey{lot},Receipt{received,inspection_deadline:now+inspection_ms});
    sui::event::emit(DeliveryObserved{agreement:object::id(a),lot,stage:1,signer:ctx.sender(),time_ms:now,
        document:object::id(doc),version,manifest:digest,quantities:received,rejected:vector[],contested:vector[]});
}

fun partition(received:&vector<u64>,good:&vector<u64>,rejected:&vector<u64>,contested:&vector<u64>){
    let n=received.length();
    assert!(good.length()==n && rejected.length()==n && contested.length()==n,E_QUANTITY);
    let mut i=0;
    while(i < n){assert!(good[i]+rejected[i]+contested[i]==received[i],E_QUANTITY);i=i+1};
}

public fun inspect(a:&mut Agreement,lot:vector<u8>,org:&Authority,nonce:u64,good:vector<u64>,rejected:vector<u64>,
    contested:vector<u64>,doc:&Document,version:u64,digest:vector<u8>,clock:&Clock,ctx:&mut TxContext){
    check_role(a,org,nonce,6,clock,ctx);
    evidence::verify_delivery_evidence(doc,a,version,digest);
    let (_,_,challenge_ms)=terms::shipment_bounds(a,lot);
    let receipt:&Receipt=field::borrow(terms::delivery_uid(a),ReceiptKey{lot});
    let now=clock.timestamp_ms();
    assert!(now<=receipt.inspection_deadline,E_STATE);
    partition(&receipt.received,&good,&rejected,&contested);
    field::add(terms::delivery_uid(a),UsedEvidence{manifest:digest},true);
    field::add(terms::delivery_uid(a),InspectionKey{lot},Inspection{conforming:good,rejected,contested,challenge_deadline:now+challenge_ms});
    field::add(terms::delivery_uid(a), FindingKey{lot, revision:1}, Finding{inspector:ctx.sender(),document:object::id(doc),version,manifest:digest,good,rejected,contested});
    sui::event::emit(DeliveryObserved{agreement:object::id(a),lot,stage:2,signer:ctx.sender(),time_ms:now,
        document:object::id(doc),version,manifest:digest,quantities:good,rejected,contested});
}
#[test] fun partial_inspection(){partition(&vector[9],&vector[4],&vector[3],&vector[2])}
#[test]
#[expected_failure(abort_code=E_QUANTITY)]
fun double_counted_rejection(){partition(&vector[9],&vector[7],&vector[3],&vector[2])}

public struct AcceptanceKey has copy,drop,store { lot:vector<u8> }
public struct AcceptedPart has store { quantities:vector<u64>, time_ms:u64 }
public struct AcceptanceRecorded has copy,drop {
    agreement:ID,lot:vector<u8>,signer:address,time_ms:u64,accepted:vector<u64>,
    rejected:vector<u64>,contested:vector<u64>,
}

fun move_to_contested(source:&mut vector<u64>,contested:&mut vector<u64>,amounts:&vector<u64>):bool{
    assert!(amounts.length()==source.length(),E_QUANTITY);
    let mut i=0;
    let mut changed=false;
    while(i < source.length()){
        let q=amounts[i];
        assert!(q<=source[i],E_QUANTITY);
        let remaining=source[i]-q;
        let held=contested[i]+q;
        *source.borrow_mut(i)=remaining;
        *contested.borrow_mut(i)=held;
        if(q>0)changed=true;
        i=i+1;
    };
    changed
}

public fun challenge(a:&mut Agreement,lot:vector<u8>,org:&Authority,nonce:u64,
    from_conforming:vector<u64>,from_rejected:vector<u64>,doc:&Document,version:u64,
    digest:vector<u8>,clock:&Clock,ctx:&mut TxContext){
    let (buyer,supplier)=terms::evidence_parties(a);
    let party=object::id(org);
    assert!(party==buyer || party==supplier,E_AUTH);
    organization::assert_authorized(org,nonce,if(party==buyer) 2 else 3,object::id(a),1,clock,ctx);
    evidence::verify_delivery_evidence(doc,a,version,digest);
    let now=clock.timestamp_ms();
    let inspection:&mut Inspection=field::borrow_mut(terms::delivery_uid(a),InspectionKey{lot});
    assert!(now < inspection.challenge_deadline,E_STATE);
    let changed_good=move_to_contested(&mut inspection.conforming,&mut inspection.contested,&from_conforming);
    let changed_rejected=move_to_contested(&mut inspection.rejected,&mut inspection.contested,&from_rejected);
    assert!(changed_good || changed_rejected,E_QUANTITY);
    let held=inspection.contested;
    field::add(terms::delivery_uid(a),UsedEvidence{manifest:digest},true);
    sui::event::emit(DeliveryObserved{agreement:object::id(a),lot,stage:3,signer:ctx.sender(),time_ms:now,
        document:object::id(doc),version,manifest:digest,quantities:from_conforming,rejected:from_rejected,contested:held});
}

fun final_quantities(inspection:&Inspection,now:u64):vector<u64>{
    assert!(now>=inspection.challenge_deadline,E_STATE);
    inspection.conforming
}

public fun accept_undisputed(a:&mut Agreement,lot:vector<u8>,org:&Authority,nonce:u64,clock:&Clock,ctx:&mut TxContext){
    check_role(a,org,nonce,2,clock,ctx);
    let now=clock.timestamp_ms();
    let inspection:&Inspection=field::borrow(terms::delivery_uid(a),InspectionKey{lot});
    let accepted=final_quantities(inspection,now);
    let rejected=inspection.rejected;
    let contested=inspection.contested;
    field::add(terms::delivery_uid(a),AcceptanceKey{lot},AcceptedPart{quantities:accepted,time_ms:now});
    sui::event::emit(AcceptanceRecorded{agreement:object::id(a),lot,signer:ctx.sender(),time_ms:now,accepted,rejected,contested});
}

#[test]
fun challenged_quantities_remain_held(){
    let mut inspection=Inspection{conforming:vector[7],rejected:vector[2],contested:vector[1],challenge_deadline:100};
    move_to_contested(&mut inspection.conforming,&mut inspection.contested,&vector[3]);
    assert!(final_quantities(&inspection,100)==vector[4]);
    let Inspection{conforming,rejected,contested,challenge_deadline:_}=inspection;
    partition(&vector[10],&conforming,&rejected,&contested);
}
#[test]
#[expected_failure(abort_code=E_STATE)]
fun early_acceptance(){
    let inspection=Inspection{conforming:vector[1],rejected:vector[0],contested:vector[0],challenge_deadline:100};
    final_quantities(&inspection,99);
    let Inspection{conforming:_,rejected:_,contested:_,challenge_deadline:_}=inspection;
}

public(package) fun accepted_for_settlement(a:&mut Agreement,lot:vector<u8>):vector<u64>{
    let part:&AcceptedPart=field::borrow(terms::delivery_uid(a),AcceptanceKey{lot});
    part.quantities
}

#[test_only]
public(package) fun fixture_final_part(a:&mut Agreement,lot:vector<u8>,q:u64){
    field::add(terms::delivery_uid(a),AcceptanceKey{lot},AcceptedPart{quantities:vector[q],time_ms:99});
}

// Preserve evidence supplied by either commercial party while a lot has an
// unresolved inspection partition. Disclosure and panel admission are separate.
public fun submit_evidence(a:&mut Agreement,lot:vector<u8>,org:&Authority,nonce:u64,
    doc:&Document,version:u64,digest:vector<u8>,clock:&Clock,ctx:&mut TxContext){
    let (buyer,supplier)=terms::evidence_parties(a);
    let party=object::id(org);
    assert!(party==buyer || party==supplier,E_AUTH);
    organization::assert_authorized(org,nonce,if(party==buyer) 2 else 3,object::id(a),1,clock,ctx);
    let inspection:&Inspection=field::borrow(terms::delivery_uid(a),InspectionKey{lot});
    assert!(inspection.contested.any!(|q| *q>0),E_STATE);
    evidence::verify_delivery_evidence(doc,a,version,digest);
    field::add(terms::delivery_uid(a),UsedEvidence{manifest:digest},true);
    sui::event::emit(DeliveryObserved{agreement:object::id(a),lot,stage:4,signer:ctx.sender(),time_ms:clock.timestamp_ms(),
        document:object::id(doc),version,manifest:digest,quantities:vector[],rejected:vector[],contested:vector[]});
}

public(package) fun final_contested(a:&mut Agreement,lot:vector<u8>):vector<u64>{
    assert!(field::exists_<AcceptanceKey>(terms::delivery_uid(a),AcceptanceKey{lot}),E_STATE);
    let inspection:&Inspection=field::borrow(terms::delivery_uid(a),InspectionKey{lot});
    inspection.contested
}

#[test_only]
public(package) fun fixture_contested(a:&mut Agreement,lot:vector<u8>,held:vector<u64>){
    let zero=vector::tabulate!(held.length(), |_| 0u64);
    field::add(terms::delivery_uid(a),AcceptanceKey{lot},AcceptedPart{quantities:zero,time_ms:0});
    field::add(terms::delivery_uid(a),InspectionKey{lot},Inspection{conforming:zero,rejected:zero,contested:held,challenge_deadline:0});
}

public struct FindingKey has copy,drop,store {lot:vector<u8>, revision:u64}
public struct Finding has store {inspector:address, document:ID, version:u64, manifest:vector<u8>,
    good:vector<u64>, rejected:vector<u64>, contested:vector<u64>}
public struct RequestKey has copy,drop,store {lot:vector<u8>, sequence:u64}
public struct RevisionRequest has store {expires:u64, historical:bool, revision:u64, used:bool,
    document:ID, version:u64, manifest:vector<u8>, good:vector<u64>, rejected:vector<u64>, contested:vector<u64>}
public struct RevisionObserved has copy,drop {agreement:ID, lot:vector<u8>, signer:address, time_ms:u64,
    stage:u8, sequence:u64, revision:u64, expires:u64, historical:bool, document:ID, version:u64,
    manifest:vector<u8>, quantities:vector<u64>, rejected:vector<u64>, contested:vector<u64>}

fun revision_allowed(inspection:&Inspection,historical:bool,accepted:bool,now:u64,held:&vector<u64>){
    assert!(historical==accepted,E_STATE);
    if(!historical){
        assert!(now < inspection.challenge_deadline,E_STATE);
        assert!(inspection.contested==*held,E_QUANTITY);
    }
}

public fun request_reinspection(a:&mut Agreement,lot:vector<u8>,org:&Authority,nonce:u64,
    sequence:u64,revision:u64,expires:u64,historical:bool,good:vector<u64>,rejected:vector<u64>,contested:vector<u64>,
    doc:&Document,version:u64,digest:vector<u8>,clock:&Clock,ctx:&TxContext){
    let (buyer,supplier)=terms::evidence_parties(a);
    let party=object::id(org);
    assert!(party==buyer || party==supplier,E_AUTH);
    organization::assert_authorized(org,nonce,if(party==buyer) 2 else 3,object::id(a),1,clock,ctx);
    evidence::verify_delivery_evidence(doc,a,version,digest);
    let now=clock.timestamp_ms();
    let uid=terms::delivery_uid(a);
    assert!(sequence>0 && revision>1 && expires>now && expires-now<=86400000,E_STATE);
    if(sequence>1){
        let last:&RevisionRequest=field::borrow(uid,RequestKey{lot,sequence:sequence-1});
        assert!(last.used || now>=last.expires,E_STATE);
    };
    assert!(field::exists_(uid,FindingKey{lot,revision:revision-1}) && !field::exists_(uid,FindingKey{lot,revision}),E_STATE);
    let receipt:&Receipt=field::borrow(uid,ReceiptKey{lot});
    partition(&receipt.received,&good,&rejected,&contested);
    let inspection:&Inspection=field::borrow(uid,InspectionKey{lot});
    assert!(historical || expires<=inspection.challenge_deadline,E_STATE);
    revision_allowed(inspection,historical,field::exists_(uid,AcceptanceKey{lot}),now,&contested);
    field::add(uid,UsedEvidence{manifest:digest},true);
    field::add(uid,RequestKey{lot,sequence},RevisionRequest{expires,historical,revision,used:false,
        document:object::id(doc),version,manifest:digest,good,rejected,contested});
    sui::event::emit(RevisionObserved{agreement:object::id(a),lot,signer:ctx.sender(),time_ms:now,stage:5,
        sequence,revision,expires,historical,document:object::id(doc),version,manifest:digest,quantities:good,rejected,contested});
}

public fun consent_reinspection(a:&mut Agreement,lot:vector<u8>,org:&Authority,nonce:u64,sequence:u64,
    clock:&Clock,ctx:&TxContext){
    check_role(a,org,nonce,6,clock,ctx);
    let now=clock.timestamp_ms();
    let uid=terms::delivery_uid(a);
    let req:&mut RevisionRequest=field::borrow_mut(uid,RequestKey{lot,sequence});
    assert!(!req.used && now < req.expires,E_STATE);
    req.used=true;
    let (revision,expires,historical,document,version,manifest,good,rejected,contested)=
        (req.revision,req.expires,req.historical,req.document,req.version,req.manifest,req.good,req.rejected,req.contested);
    let previous:&Finding=field::borrow(uid,FindingKey{lot,revision:revision-1});
    assert!(previous.inspector==ctx.sender(),E_AUTH);
    let accepted=field::exists_(uid,AcceptanceKey{lot});
    let inspection:&mut Inspection=field::borrow_mut(uid,InspectionKey{lot});
    revision_allowed(inspection,historical,accepted,now,&contested);
    if(!historical){inspection.conforming=good;inspection.rejected=rejected};
    field::add(uid,FindingKey{lot,revision},Finding{inspector:ctx.sender(),document,version,manifest,good,rejected,contested});
    sui::event::emit(RevisionObserved{agreement:object::id(a),lot,signer:ctx.sender(),time_ms:now,stage:6,
        sequence,revision,expires,historical,document,version,manifest,quantities:good,rejected,contested});
}

// A prepared challenge and an inspector approval can race on the same agreement.
public fun assert_current_finding(a:&mut Agreement,lot:vector<u8>,revision:u64){
    let uid=terms::delivery_uid(a);
    assert!(revision>=1 && (revision==1 || field::exists_(uid,FindingKey{lot,revision})),E_STATE);
    assert!(!field::exists_(uid,FindingKey{lot,revision:revision+1}),E_STATE);
}

#[test_only]
fun exercise_revision(mode:u8){
    let mut scenario=sui::test_scenario::begin(@0xa);
    let mut buyer=organization::fixture_authority(@0xa,2,scenario.ctx());
    let supplier=organization::fixture_authority(@0xb,3,scenario.ctx());
    let mut a=terms::evidence_fixture(object::id(&buyer),object::id(&supplier),scenario.ctx());
    let mut clock=sui::clock::create_for_testing(scenario.ctx());
    let requester=organization::invite(&mut buyer,@0xa,2,object::id(&a),1,1000,&clock,scenario.ctx());
    organization::accept(&mut buyer,requester,&clock,scenario.ctx());
    let inspector=organization::invite(&mut buyer,@0xc,6,object::id(&a),1,1000,&clock,scenario.ctx());
    evidence::create(&a,&buyer,0,&clock,scenario.ctx());
    scenario.next_tx(@0xa);
    let mut doc=scenario.take_shared<Document>();
    let digest=vector::tabulate!(32, |_| 1u8);
    evidence::record(&mut doc,&buyer,0,vector[],digest,digest,&clock,scenario.ctx());
    let lot=b"lot";
    let uid=terms::delivery_uid(&mut a);
    field::add(uid,ReceiptKey{lot},Receipt{received:vector[10],inspection_deadline:10});
    field::add(uid,InspectionKey{lot},Inspection{conforming:vector[5],rejected:vector[3],contested:vector[2],challenge_deadline:100});
    field::add(uid,FindingKey{lot,revision:1},Finding{inspector:if(mode==3) @0xd else @0xc,document:object::id(&doc),version:1,
        manifest:b"original",good:vector[5],rejected:vector[3],contested:vector[2]});
    let historical=mode==5;
    if(historical)field::add(uid,AcceptanceKey{lot},AcceptedPart{quantities:vector[5],time_ms:100});
    request_reinspection(&mut a,lot,&buyer,requester,1,2,80,historical,
        vector[6],if(mode==4) vector[3] else vector[2],if(mode==4) vector[1] else vector[2],&doc,1,digest,&clock,scenario.ctx());
    scenario.next_tx(@0xc);
    organization::accept(&mut buyer,inspector,&clock,scenario.ctx());
    if(mode==2)clock.set_for_testing(80);
    consent_reinspection(&mut a,lot,&buyer,inspector,1,&clock,scenario.ctx());
    if(mode==1)consent_reinspection(&mut a,lot,&buyer,inspector,1,&clock,scenario.ctx());
    let uid=terms::delivery_uid(&mut a);
    let state:&Inspection=field::borrow(uid,InspectionKey{lot});
    let first:&Finding=field::borrow(uid,FindingKey{lot,revision:1});
    let second:&Finding=field::borrow(uid,FindingKey{lot,revision:2});
    assert!(first.good==vector[5] && second.good==vector[6] && state.challenge_deadline==100);
    assert!(state.contested==vector[2] && state.conforming==if(historical) vector[5] else vector[6]);
    sui::test_scenario::return_shared(doc);
    terms::store_evidence_fixture(a);
    organization::store_fixture(buyer);
    organization::store_fixture(supplier);
    clock.destroy_for_testing();
    scenario.end();
}
#[test] fun revision_supersedes(){exercise_revision(0)}
#[test, expected_failure(abort_code=E_STATE)] fun revision_replay(){exercise_revision(1)}
#[test, expected_failure(abort_code=E_STATE)] fun revision_expiry(){exercise_revision(2)}
#[test, expected_failure(abort_code=E_AUTH)] fun revision_wrong_inspector(){exercise_revision(3)}
#[test, expected_failure(abort_code=E_QUANTITY)] fun revision_protected_reserve(){exercise_revision(4)}
#[test] fun revision_historical(){exercise_revision(5)}
