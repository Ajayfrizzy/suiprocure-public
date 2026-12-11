// Verify an exported ciphertext against a digest obtained through a trusted channel.
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';

const [path, expected] = process.argv.slice(2);
if (!path || !/^sha256:[0-9a-f]{64}$/.test(expected ?? '')) {
  console.error('Usage: node scripts/verify-ciphertext.mjs FILE sha256:EXPECTED_HEX');
  process.exitCode = 2;
} else {
  const report = {scope:'provided ciphertext and supplied digest', integrity:'UNKNOWN',
    attribution:'UNKNOWN', availability:'UNKNOWN', authorization:'UNKNOWN',
    contract_status:'UNKNOWN', physical_truth:'NOT_PROVEN_BY_PROTOCOL'};
  try {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    report.integrity = 'sha256:' + hash.digest('hex') === expected ? 'PASS' : 'FAIL';
  } catch {
    process.exitCode = 2;
  }
  if (report.integrity === 'FAIL') process.exitCode = 1;
  console.log(JSON.stringify(report));
}
