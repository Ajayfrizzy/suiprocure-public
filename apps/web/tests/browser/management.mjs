const tab=await fetch('http://127.0.0.1:9327/json/new?about:blank',{method:'PUT'}).then(r=>r.json());
const ws=new WebSocket(tab.webSocketDebuggerUrl);
await new Promise(r=>ws.onopen=r);
let seq=0;const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data);pending.get(m.id)?.(m.result)};
const call=(method,params={})=>new Promise(r=>{pending.set(++seq,r);ws.send(JSON.stringify({id:seq,method,params}))});
await call('Page.enable');
await call('Page.addScriptToEvaluateOnNewDocument',{source:`
window.mode='pending';
const account={address:'fictional',chains:['sui:testnet']};
const wallet={version:'1.0.0',name:'Test wallet',chains:account.chains,accounts:[account],features:{
'sui:signAndExecuteTransaction':{version:'2.0.0',signAndExecuteTransaction:async()=>{
if(mode==='cancel')throw Object.assign(new Error('Canceled'),{code:4001});return {digest:'synthetic'};
}}}};
window.connectCalls=0;window.challengeCalls=0;
const loginWallet=name=>({...wallet,name,features:{
  'standard:connect':{connect:async()=>{window.connectCalls++;return {accounts:[account]};}},
  'sui:signPersonalMessage':{signPersonalMessage:async()=>{
    if(mode==='cancel')throw Object.assign(new Error('Rejected'),{code:4001});
    return {signature:'synthetic'};
  }}
}});
window.addEventListener('wallet-standard:app-ready',e=>e.detail.register(wallet,loginWallet('Slush'),loginWallet('Bitget')));
const orig=window.fetch;
window.fetch=async(url,opts)=>{
if(!String(url).startsWith('/v1/auth/'))return orig(url,opts);
const body=JSON.parse(opts.body||'{}');
if(String(url).endsWith('/challenge')){
  window.challengeCalls++;
  return mode==='invalid'?Response.json({code:'FST_ERR_VALIDATION',message:'body/organization must match pattern'},{status:400}):
    mode==='limited'?new Response(null,{status:429}):Response.json({message:'synthetic',nonce:'fixture'});
}
if(String(url).endsWith('/verify'))return new Response(null,{status:204});
if(String(url).endsWith('/operations'))return Response.json({wallet:account.address,next:null,
operations:[{id:'test',organization:'fictional',action:'accept_rotation',createdAt:'2026-11-24T09:00:00Z',state:mode==='unresolved'?'UNRESOLVED':'PENDING'}]});
if(String(url).endsWith('/registration/prepare'))return Response.json({operationId:'synthetic-request',wallet:account.address,review:{stage:body.action}});
if(String(url).endsWith('/prepare')) return mode==='revoked'?new Response(null,{status:403}):Response.json({operationId:'test',wallet:account.address});
if(String(url).includes('/operations/')){
if(body.release){if(mode==='switch')wallet.accounts=[];return Response.json({transaction:'synthetic'});}
if(body.digest && mode==='lost')throw Error('Callback lost');
return Response.json({state:mode==='failed'?'FAILED':mode==='confirmed'?'CONFIRMED_AND_PROJECTED':'PENDING'});
}
return Response.json({state:'ACTION_AVAILABLE',generation:'1',invitations:[{nonce:'7',role:'AUDITOR'}],rotation:false});
};`});
await call('Page.navigate',{url:'http://127.0.0.1:3268/organizations'});
const evalJS=async expression=>(await call('Runtime.evaluate',{expression,returnByValue:true})).result?.value;
for(let i=0;i<30;i++){await new Promise(r=>setTimeout(r,200));if(await evalJS("document.querySelector('input') && document.readyState==='complete'"))break;}
await new Promise(r=>setTimeout(r,500));
await evalJS(`let input=document.querySelector('input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'00000000-0000-7000-8000-000000000001');input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('form').requestSubmit();`);
await new Promise(r=>setTimeout(r,500));
if(!await evalJS("document.body.innerText.includes('Invitation 7') && document.body.innerText.includes('Review in wallet') && !document.querySelector('ul')"))throw Error('Invitee view failed');

const click=async text=>evalJS("Array.from(document.querySelectorAll('button')).find(b=>b.textContent==="+JSON.stringify(text)+").click()");
async function assertState(text) {
 for(let i=0;i<20;i++){if(await evalJS('document.body.innerText.includes('+JSON.stringify(text)+')'))return;
 await new Promise(r=>setTimeout(r,100));}throw Error('Missing state: '+text);
}
await evalJS("document.querySelector('select').value='accept_rotation';document.querySelector('select').dispatchEvent(new Event('change',{bubbles:true}))");
for(const [mode,message] of [['cancel','Signature canceled'],['pending','Awaiting verified finality'],['lost','Outcome unknown'],['revoked','Request rejected'],['switch','Wallet account changed']]){
 await evalJS('window.mode='+JSON.stringify(mode));await click('Review in wallet');await assertState(message);
}
for(const [mode,message] of [['failed','FAILED'],['confirmed','CONFIRMED AND PROJECTED']]){
 await evalJS('window.mode='+JSON.stringify(mode));await click('Check operation status');await assertState(message);
}
await evalJS("sessionStorage.clear()");
await call('Page.reload',{ignoreCache:true});
await assertState('Submitted · awaiting verified confirmation');
await evalJS("window.mode='unresolved'");await click('Refresh history');await assertState('Verify existing transaction');
await call('Page.navigate',{url:'http://127.0.0.1:3268/registration'});
await assertState('Synthetic Testnet registration');
await new Promise(r=>setTimeout(r,500));
for(const step of ['request','registrar','verifier','complete']){
 await evalJS("var sel=document.querySelector('select');sel.value="+JSON.stringify(step)+";sel.dispatchEvent(new Event('change',{bubbles:true}))");
 await new Promise(r=>setTimeout(r,100));
 await evalJS("document.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))");
 await assertState('Review the verified roster');
 await click('Approve in wallet');await assertState('Awaiting verified effects');
}
await call('Page.navigate',{url:'http://127.0.0.1:3268/login'});
await assertState('Continue with Slush');
await evalJS(`var input=document.querySelector('input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Ajayfrizzy');input.dispatchEvent(new Event('input',{bubbles:true}));`);
await click('Continue with Slush');await assertState('Enter a valid Organization ID');
if(!await evalJS("document.activeElement===input && input.getAttribute('aria-invalid')==='true' && window.connectCalls===0 && window.challengeCalls===0"))throw Error('Invalid ID contacted wallet or API');
await click('Generate a new organization ID');
const generated=await evalJS('input.value');
if(!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(generated))throw Error('Invalid generated UUIDv7');
for(const [mode,expected] of [['invalid','Enter a valid Organization ID'],['limited','Too many attempts'],['cancel','Wallet sign-in canceled'],['success','Wallet signature verified']]){
 await evalJS('window.mode='+JSON.stringify(mode));await click('Continue with Slush');await assertState(expected);
}
await click('Continue with Bitget');await assertState('Wallet signature verified');
await evalJS("document.querySelector('a[href^=\"/registration?organization=\"]').click()");
await assertState('Synthetic Testnet registration');
await new Promise(r=>setTimeout(r,200));
if(await evalJS("document.querySelector('input[name=organization]').value")!==generated)throw Error('Registration lost controller ID');
console.log('Login validation, Slush and Bitget, API errors, cancellation and registration handoff passed');
for(const width of [360,1280]){
 await call('Emulation.setDeviceMetricsOverride',{width,height:800,deviceScaleFactor:1,mobile:false});
 for(const route of ['login','organizations','registration']){
   await call('Page.navigate',{url:'http://127.0.0.1:3268/'+route});
   await assertState('Sui Testnet');
   if(!await evalJS("document.documentElement.scrollWidth <= innerWidth && parseFloat(getComputedStyle(document.querySelector('h1')).fontSize)<=36 && [...document.querySelectorAll('input,select,textarea,button')].every(el=>el.getBoundingClientRect().height>=44)"))throw Error('Layout failed: '+width+' '+route);
   await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
   await call('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
   if(!await evalJS("document.activeElement.matches(':focus-visible') && getComputedStyle(document.activeElement).outlineStyle==='solid'"))throw Error('Focus failed: '+route);
 }
}
console.log('Nine management, four registration and six responsive layout/focus checks passed');ws.close();
