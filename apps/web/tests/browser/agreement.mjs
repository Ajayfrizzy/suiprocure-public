const tab=await fetch('http://127.0.0.1:9327/json/new?about:blank',{method:'PUT'}).then(r=>r.json());
const ws=new WebSocket(tab.webSocketDebuggerUrl);
await new Promise(r=>ws.onopen=r);
let seq=0;const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data);pending.get(m.id)?.(m.result)};
const call=(method,params={})=>new Promise(r=>{pending.set(++seq,r);ws.send(JSON.stringify({id:seq,method,params}))});
await call('Page.enable');
await call('Page.bringToFront');
await call('Emulation.setFocusEmulationEnabled',{enabled:true});
await call('Page.addScriptToEvaluateOnNewDocument',{source:`
const originalFetch=window.fetch;
window.fetch=async(url,opts)=>{
 if(!String(url).startsWith('/v1/'))return originalFetch(url,opts);
 const awardId='00000000-0000-7000-8000-000000000002';
 const row={id:'fictional-rfq',specification:'Fictional coffee',state:'CLOSED',lines:[],comparison:[],closesAt:'2026-12-01'};
 if(String(url).endsWith('/rfqs'))return Response.json([row]);
 if(String(url).endsWith('/agreement-review'))return Response.json({awardId,awards:[{awardId,supplier:'Coffee growers'}],
 manifestDigest:'a'.repeat(64),qualification:'ELIGIBLE',quote:{version:2},terms:{lines:[{lineId:'Coffee',quantity:'50',unitCode:'KG',lineTotalMist:'1000'}],
 taxMist:'100',feesMist:'20',totalMist:'1120'},timeline:[{action:'agreement_ratify',state:'CONFIRMED_AND_PROJECTED',createdAt:'2026-11-28',digest:'fictional receipt'}]});
 if(String(url).endsWith('/operations'))return Response.json({operations:[]});
 return Response.json([]);
};`});
const evaluate=async expression=>(await call('Runtime.evaluate',{expression,returnByValue:true})).result?.value;
async function waitFor(expression){
 for(let i=0;i<60;i++){if(await evaluate(expression))return;await new Promise(r=>setTimeout(r,100));}
 throw Error(expression);
}
await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
await call('Page.navigate',{url:'http://127.0.0.1:3268/procurement'});
await waitFor("document.querySelector('h1')?.textContent==='Procurement'");
await new Promise(r=>setTimeout(r,500));
const click=label=>evaluate("Array.from(document.querySelectorAll('button')).find(b=>b.textContent==="+JSON.stringify(label)+")?.click()");
for(const side of ['buyer','supplier']){
 await evaluate("document.querySelector('select').value="+JSON.stringify(side)+";document.querySelector('select').dispatchEvent(new Event('change',{bubbles:true}))");
 await click('Load RFQs');
 await waitFor("document.body.innerText.includes('Review selected terms')");
 await click('Review selected terms');
 await waitFor("document.body.innerText.includes('1120 MIST')");
 await waitFor("document.querySelector('section[aria-label] select')?.labels.length===1");
 await waitFor("document.querySelector('section[aria-label] button')?.disabled===true");
 await waitFor("document.querySelector('section[aria-label]').innerText.includes('confirmed and projected')");
 await waitFor("!Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Load RFQs').disabled");
 await evaluate("document.querySelector('section[aria-label] summary').focus()");
 await waitFor("document.activeElement?.tagName==='SUMMARY'");
 await call('Input.dispatchKeyEvent',{type:'rawKeyDown',key:' ',code:'Space',windowsVirtualKeyCode:32});
 await call('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});
 await waitFor("document.querySelector('section[aria-label] details').open");
 await waitFor("document.documentElement.scrollWidth<=window.innerWidth");
 console.log(side+' agreement, labeled award selector, keyboard evidence, finalized action guard and mobile layout passed');
}
ws.close();
