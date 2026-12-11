import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const home = readFileSync(new URL('../src/app/page.tsx', import.meta.url), 'utf8');
test('Homepage links to independent verification without claiming a verified transaction', () => {
  for (const phrase of ['href="/verify"', 'supporting checkpoint', 'No transaction']) {
    assert.ok(home.includes(phrase), `missing safety text: ${phrase}`);
  }
});

test('Release landing page identifies synthetic Testnet and role-scoped workflows', () => {
  for (const phrase of ['Synthetic Testnet demonstration', 'No real-value transactions', 'Cryptographic verification does not establish physical-world truth', '/procurement', '/delivery', '/disputes', '/intelligence', '/organizations']) {
    assert.ok(home.includes(phrase), `missing release content: ${phrase}`);
  }
  assert.ok(!home.includes('Development milestone M0'));
  assert.ok(!home.includes('Planned for its assigned milestone'));
});
