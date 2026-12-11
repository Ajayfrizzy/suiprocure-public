import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';

// The API validates the opt-in hosted synthetic realm before it starts.
// Absence of the opt-in preserves the production governance denial.
const port = Number(process.env.PORT ?? '3000');
if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 4000) {
  throw Error('Invalid public PORT');
}
const origin = new URL(process.env.WEB_ORIGIN ?? 'invalid:');
if (origin.protocol !== 'https:' || origin.origin !== process.env.WEB_ORIGIN || origin.username || origin.password) {
  throw Error('WEB_ORIGIN must be the exact public HTTPS origin');
}
if (!process.env.DATABASE_URL) throw Error('DATABASE_URL required');
if (process.env.SUI_TESTNET_GENESIS_DIGEST !== '69WiPg3DAQiwdxfncX6wYQ2siKwAe6L9BZthQea3JNMD') {
  throw Error('Expected Sui Testnet genesis');
}
if (process.env.SUI_TESTNET_PACKAGE_ID !== '0x6d686696497ba48b2daca629fc21c6c57595dff48ee40849212e189eff35fcfd' ||
    process.env.SUI_TESTNET_APPROVED_V2_PACKAGE_ID !== '0xb7c2c0f1ee98b8d5fe464f7d6719cac6dc6d82242371fe2bedc770124e902c0c' ||
    process.env.SUI_TESTNET_REGISTRY_ID !== '0xc686fa32366258c18e082ab321decfc19b1c626383c027fe6f541d4c02d77121') {
  throw Error('Expected reviewed Testnet package lineage and registry');
}
const children = new Set();
let stopping = false;
let killTimer;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill('SIGTERM');
  killTimer = setTimeout(() => {
    for (const child of children) child.kill('SIGKILL');
  }, 10000);
  killTimer.unref();
}
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => stop(0));
function start(label, file, env) {
  const child = spawn(process.execPath, [file], {env, stdio:'inherit'});
  children.add(child);
  child.once('error', () => {console.error(`${label} failed to start`); stop(1);});
  child.once('close', () => {
    children.delete(child);
    if (!stopping) {console.error(`${label} exited unexpectedly`); stop(1);}
    if (!children.size && killTimer) clearTimeout(killTimer);
  });
}
const env = {...process.env, NODE_ENV:'production'};
start('API', 'apps/api/dist/main.js', {...env, API_HOST:'127.0.0.1', API_PORT:'4000'});
let ready = false;
for (let attempt = 0; attempt < 60 && !stopping; attempt++) {
  try {
    const response = await fetch('http://127.0.0.1:4000/health/ready', {signal:AbortSignal.timeout(1000)});
    ready = response.ok;
    await response.body?.cancel();
    if (ready) break;
  } catch { /* Retry a bounded local health observation, never a transaction. */ }
  await delay(500);
}
if (!stopping) {
  if (!ready) {console.error('API database readiness not established'); stop(1);}
  else start('Web', 'apps/web/.next/standalone/apps/web/server.js', {
    PATH:process.env.PATH, HOME:process.env.HOME, LANG:process.env.LANG,
    NODE_ENV:'production', NEXT_TELEMETRY_DISABLED:'1', PORT:String(port), HOSTNAME:'0.0.0.0'
  });
}
