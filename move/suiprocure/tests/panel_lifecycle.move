#[test_only]
module suiprocure::panel_lifecycle;

use sui::test_scenario as scenario;
use sui::clock;
use sui::coin::{Self,Coin};
use sui::sui::SUI;
use suiprocure::arbitrator::{Self,Request};
use suiprocure::organization;
use suiprocure::terms::{Self,Proposal,Agreement};
use suiprocure::evidence::{Self,Document};
use suiprocure::delivery;
use suiprocure::dispute::{Self,Case};
use suiprocure::escrow::{Self,Offer,Escrow};

fun run(mode:u8){
    let mut s=scenario::begin(@0xa);
    let mut t=arbitrator::fixture_trust(s.ctx());
    let mut buyer=organization::fixture_authority(@0xa,2,s.ctx());
    let mut supplier=organization::fixture_authority(@0xb,3,s.ctx());
    let mut clock=clock::create_for_testing(s.ctx());
    let award=vector::tabulate!(16, |_| 1u8);
    let digest=vector::tabulate!(32, |_| 9u8);
    let roster=vector[@0x11,@0x12,@0x13,@0x14,@0x15,@0x16];
    let mut i=0;
    while(i < 6){
        s.next_tx(roster[i]);
        arbitrator::request(&t,vector::tabulate!(32, |_| (i as u8)),9999999998,&clock,s.ctx());
        s.next_tx(@0xf1);
        let mut req=s.take_shared<Request>();
        arbitrator::attest(&t,&mut req,&clock,s.ctx());
        scenario::return_shared(req);
        s.next_tx(@0xf2);
        arbitrator::countersign(&mut t,s.take_shared<Request>(),&clock,s.ctx());
        s.next_tx(roster[i]);
        arbitrator::declare(&mut t,&buyer,&supplier,award,false,s.ctx());
        i=i+1;
    };
    s.next_tx(@0xb);
    organization::authorize_ratification(&mut supplier,0,award,100,999,&clock,s.ctx());
    if(mode==6){s.next_tx(@0xf1);arbitrator::restrict(&mut t,roster[0],false,s.ctx());s.next_tx(@0xb);};
    terms::propose_with_panel(&buyer,&supplier,0,digest,award,100,900,&t,roster,50,&clock,s.ctx());
    s.next_tx(@0xa);
    organization::authorize_ratification(&mut buyer,0,award,100,999,&clock,s.ctx());
    terms::ratify_with_panel(s.take_shared<Proposal>(),&mut buyer,&supplier,0,digest,award,100,&t,roster,50,&clock,s.ctx());
    s.next_tx(@0xa);
    let mut a=s.take_shared<Agreement>();
    terms::fixture_schedule(&mut a);
    let scope=object::id(&a);
    let grant=organization::invite_bounded(&mut buyer,@0xa,2,scope,5,100,999,&clock,s.ctx());
    organization::accept(&mut buyer,grant,&clock,s.ctx());
    evidence::create(&a,&buyer,0,&clock,s.ctx());
    s.next_tx(@0xb);
    escrow::propose(&a,&supplier,0,@0xc,@0xd,vector[100],900,&clock,s.ctx());
    s.next_tx(@0xa);
    let offer=s.take_shared<Offer>();
    let expected=escrow::fixture_offer_digest(&offer);
    escrow::fund(&mut a,offer,&mut buyer,&supplier,0,grant,expected,coin::mint_for_testing<SUI>(100,s.ctx()),&clock,s.ctx());
    s.next_tx(@0xa);
    let mut e=s.take_shared<Escrow>();
    let mut doc=s.take_shared<Document>();
    evidence::record(&mut doc,&buyer,0,vector[],digest,digest,&clock,s.ctx());
    delivery::fixture_contested(&mut a,b"lot",vector[3]);
    dispute::open(&mut a,&mut e,b"lot",&buyer,grant,&doc,1,digest,&clock,s.ctx());
    s.next_tx(@0x11);
    let mut c=s.take_shared<Case>();
    if(mode>=9){
        s.next_tx(@0xa);
        dispute::disclose(&mut c,&a,&buyer,0,&doc,1,digest,50,&clock,s.ctx());
        if(mode==11)dispute::withdraw_disclosure(&mut c,&a,&buyer,grant,&doc,1,&clock,s.ctx());
        if(mode==12)clock.set_for_testing(50);
        s.next_tx(if(mode==10) @0x14 else @0x11);
        let mut identity=object::id_to_bytes(&object::id(&doc));
        identity.append(std::bcs::to_bytes(&1u64));
        identity.append(digest);
        dispute::verify_panel_release(identity,&c,&a,&t,&buyer,&supplier,&doc,1,&clock,s.ctx());
    };
    clock.set_for_testing(50);
    if(mode==5){
        clock.set_for_testing(50+7*86400000);
        dispute::escalate(&mut c,&clock,s.ctx());
        clock.set_for_testing(50+38*86400000);
        dispute::default_buyer(&mut c,&clock,s.ctx());
    }else{
        dispute::cast(&mut c,&t,&buyer,&supplier,12,18,digest,&clock,s.ctx());
        if(mode==7 || mode==8){
            s.next_tx(@0xf1);
            arbitrator::restrict(&mut t,@0x11,true,s.ctx());
        };
        s.next_tx(if(mode==1) @0xe else @0x12);
        dispute::cast(&mut c,&t,&buyer,&supplier,12,18,digest,&clock,s.ctx());
        if(mode==7){
            s.next_tx(@0x13);
            dispute::cast(&mut c,&t,&buyer,&supplier,12,18,digest,&clock,s.ctx());
        };
        if(mode==4){
            s.next_tx(@0xf1);
            arbitrator::record_conflict(&mut t,@0x11,&buyer,&supplier,award,s.ctx());
            s.next_tx(@0xa);
            dispute::appeal_conflict(&mut c,&a,&buyer,grant,&t,@0x11,&doc,1,digest,&clock,s.ctx());
            s.next_tx(@0x14);dispute::cast(&mut c,&t,&buyer,&supplier,10,20,digest,&clock,s.ctx());
            s.next_tx(@0x15);dispute::cast(&mut c,&t,&buyer,&supplier,10,20,digest,&clock,s.ctx());
        };
        if(mode!=2)clock.set_for_testing(259200050);
    };
    dispute::settle(&mut c,&mut e,&clock,s.ctx());
    if(mode==3)dispute::settle(&mut c,&mut e,&clock,s.ctx());
    s.next_tx(@0xc);
    let refund=s.take_from_sender<Coin<SUI>>();
    assert!(refund.value()==if(mode==5)30 else if(mode==4)20 else 18);coin::burn_for_testing(refund);
    s.next_tx(@0xd);
    if(mode!=5){
        let payout=s.take_from_sender<Coin<SUI>>();
        assert!(payout.value()==if(mode==4)10 else 12);coin::burn_for_testing(payout);
    };
    scenario::return_shared(c);scenario::return_shared(doc);scenario::return_shared(e);scenario::return_shared(a);
    arbitrator::store_fixture(t);organization::store_fixture(buyer);organization::store_fixture(supplier);
    clock.destroy_for_testing();s.end();
}
#[test] fun conserved_resolution(){run(0)}
#[test]
#[expected_failure] fun outsider_vote(){run(1)}
#[test]
#[expected_failure(abort_code=6,location=suiprocure::dispute)] fun premature_settlement(){run(2)}
#[test]
#[expected_failure(abort_code=6,location=suiprocure::dispute)] fun duplicate_settlement(){run(3)}

#[test] fun recorded_conflict_alternate_resolution(){run(4)}
#[test] fun alternate_deadlock_scoped_refund(){run(5)}
#[test]
#[expected_failure(abort_code=1,location=suiprocure::arbitrator)] fun suspended_appointment(){run(6)}

#[test] fun remaining_two_eligible_voters_can_decide(){run(7)}
#[test]
#[expected_failure(abort_code=6,location=suiprocure::dispute)]
fun revoked_vote_cannot_supply_quorum(){run(8)}

#[test] fun disclosed_version_available_to_primary(){run(9)}
#[test]
#[expected_failure(abort_code=2,location=suiprocure::dispute)]
fun alternate_cannot_read_primary_disclosure(){run(10)}
#[test]
#[expected_failure(abort_code=sui::dynamic_field::EFieldDoesNotExist,location=sui::dynamic_field)]
fun withdrawn_disclosure_denies_release(){run(11)}
#[test]
#[expected_failure(abort_code=6,location=suiprocure::dispute)]
fun disclosure_expires_at_deadline(){run(12)}
