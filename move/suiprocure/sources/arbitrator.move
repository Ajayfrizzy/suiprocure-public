module suiprocure::arbitrator;

use sui::table::{Self,Table};
use sui::clock::Clock;
use suiprocure::organization::{Self,Authority,Registry,IssuerAdmin};

const E_AUTH:u64=1;
const E_BIND:u64=2;
const E_CONFLICT:u64=3;
public struct Trust has key {
    id:UID,registry:ID,registrar:address,verifier:address,expires:u64,
    people:Table<vector<u8>,address>,members:Table<address,Admission>,declarations:Table<Declaration,bool>,
}
public struct Admission has store {person:vector<u8>,expires:u64,status:u8}
public struct Request has key {id:UID,trust:ID,wallet:address,person:vector<u8>,expires:u64,reviewed:bool}
public struct Declaration has copy,drop,store {wallet:address,buyer:ID,supplier:ID,award:vector<u8>}

public fun configure_development(registry:&Registry,admin:&IssuerAdmin,registrar:address,verifier:address,expires:u64,clock:&Clock,ctx:&mut TxContext){
    organization::assert_registry_admin(registry,admin);
    assert!(registrar!=verifier && registrar!=@0x0 && verifier!=@0x0 && expires>clock.timestamp_ms(),E_BIND);
    transfer::share_object(Trust{id:object::new(ctx),registry:object::id(registry),registrar,verifier,expires,
        people:table::new(ctx),members:table::new(ctx),declarations:table::new(ctx)});
}
public fun request(t:&Trust,person:vector<u8>,expires:u64,clock:&Clock,ctx:&mut TxContext){
    assert!(person.length()==32 && clock.timestamp_ms() < expires && expires<=t.expires,E_BIND);
    assert!(ctx.sender()!=t.registrar && ctx.sender()!=t.verifier,E_AUTH);
    transfer::share_object(Request{id:object::new(ctx),trust:object::id(t),wallet:ctx.sender(),person,expires,reviewed:false});
}
public fun attest(t:&Trust,r:&mut Request,clock:&Clock,ctx:&TxContext){
    assert!(r.trust==object::id(t) && ctx.sender()==t.registrar && !r.reviewed && r.expires>clock.timestamp_ms(),E_AUTH);
    r.reviewed=true;
}
public fun countersign(t:&mut Trust,r:Request,clock:&Clock,ctx:&TxContext){
    let Request{id,trust,wallet,person,expires,reviewed}=r;
    assert!(trust==object::id(t) && ctx.sender()==t.verifier && reviewed && expires>clock.timestamp_ms(),E_AUTH);
    t.people.add(person,wallet);
    t.members.add(wallet,Admission{person,expires,status:0});
    id.delete();
}
public fun restrict(t:&mut Trust,wallet:address,revoke:bool,ctx:&TxContext){
    assert!(ctx.sender()==t.registrar || ctx.sender()==t.verifier,E_AUTH);
    let member=&mut t.members[wallet];
    assert!(member.status!=2,E_AUTH);
    member.status=if(revoke)2 else 1;
}
public fun declare(t:&mut Trust,buyer:&Authority,supplier:&Authority,award:vector<u8>,conflicted:bool,ctx:&TxContext){
    assert!(award.length()==16 && t.members.contains(ctx.sender()),E_AUTH);
    let key=Declaration{wallet:ctx.sender(),buyer:object::id(buyer),supplier:object::id(supplier),award};
    if(t.declarations.contains(key)){assert!(conflicted,E_CONFLICT);t.declarations.remove(key);};
    t.declarations.add(key,conflicted);
}
public fun record_conflict(t:&mut Trust,wallet:address,buyer:&Authority,supplier:&Authority,award:vector<u8>,ctx:&TxContext){
    assert!(ctx.sender()==t.registrar || ctx.sender()==t.verifier,E_AUTH);
    let key=Declaration{wallet,buyer:object::id(buyer),supplier:object::id(supplier),award};
    if(t.declarations.contains(key)){t.declarations.remove(key);};
    t.declarations.add(key,true);
}
public(package) fun eligible(t:&Trust,wallet:address,buyer:&Authority,supplier:&Authority,award:vector<u8>,clock:&Clock){
    assert!(t.registry==organization::registry_of(buyer) && t.registry==organization::registry_of(supplier),E_BIND);
    assert!(currently_admitted(t,wallet,clock),E_AUTH);
    assert!(independent(t,wallet,buyer,supplier,award,clock),E_CONFLICT);
}

fun currently_admitted(t:&Trust,wallet:address,clock:&Clock):bool{
    if(!t.members.contains(wallet))return false;
    let member=&t.members[wallet];
    member.status==0 && member.expires>clock.timestamp_ms() && t.expires>clock.timestamp_ms()
}

fun independent(t:&Trust,wallet:address,buyer:&Authority,supplier:&Authority,award:vector<u8>,clock:&Clock):bool{
    let key=Declaration{wallet,buyer:object::id(buyer),supplier:object::id(supplier),award};
    t.declarations.contains(key) && !t.declarations[key] &&
        !organization::is_affiliated(buyer,wallet,clock) && !organization::is_affiliated(supplier,wallet,clock)
}

public(package) fun vote_counts(t:&Trust,wallet:address,buyer:&Authority,supplier:&Authority,award:vector<u8>,clock:&Clock):bool{
    t.registry==organization::registry_of(buyer) && t.registry==organization::registry_of(supplier) &&
        currently_admitted(t,wallet,clock) && independent(t,wallet,buyer,supplier,award,clock)
}

public(package) fun roster(t:&Trust,wallets:vector<address>,buyer:&Authority,supplier:&Authority,award:vector<u8>,clock:&Clock){
    assert!(wallets.length()==6,E_BIND);
    let mut i=0;
    while(i < 6){
        eligible(t,wallets[i],buyer,supplier,award,clock);
        let mut j=0;
        while(j < i){assert!(t.members[wallets[j]].person!=t.members[wallets[i]].person,E_BIND);j=j+1};
        i=i+1;
    };
}

public(package) fun recorded_conflict(t:&Trust,wallet:address,buyer:ID,supplier:ID,award:vector<u8>):bool{
    let key=Declaration{wallet,buyer,supplier,award};
    t.declarations.contains(key) && t.declarations[key]
}

#[test_only]
public(package) fun fixture_trust(ctx:&mut TxContext):Trust{
    Trust{id:object::new(ctx),registry:sui::object::id_from_address(@0x42),registrar:@0xf1,verifier:@0xf2,expires:9999999999,
        people:table::new(ctx),members:table::new(ctx),declarations:table::new(ctx)}
}
#[test_only]
public(package) fun store_fixture(t:Trust){transfer::transfer(t,@0xa)}
