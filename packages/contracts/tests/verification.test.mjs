import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';

// Dependency-free contract-policy source check until a TS runner is installed.
// Full exported-code test is an M0 dependency-install acceptance gate.
const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
test('verification policy never calls physical truth proven', () => {
  assert.match(source, /physicalTruth:\s*'NOT_PROVEN_BY_PROTOCOL'/);
  assert.match(source, /integrity/);
  assert.match(source, /availability/);
});
