import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

const app = buildApp();
afterAll(async () => app.close());

describe('API capability honesty and health', () => {
  it('returns a liveness signal without claiming external readiness', async () => {
    const response = await app.inject({ method: 'GET', url: '/health/live' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok', service: 'suiprocure-api' });
  });

  it('does not claim testnet services have been verified', async () => {
    const response = await app.inject({ method: 'GET', url: '/v1/system/capabilities' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      network: 'testnet',
      blockchain: 'NOT_VERIFIED',
      walrus: 'NOT_VERIFIED',
      seal: 'NOT_VERIFIED',
      implementationPhase: 'TESTNET_INTEGRATION',
      escrow: 'IMPLEMENTED_NOT_CHECKED_BY_THIS_ENDPOINT',
    });
  });

  it('does not expose a placeholder financial route', async () => {
    const response = await app.inject({ method: 'POST', url: '/v1/escrow/release' });
    expect(response.statusCode).toBe(404);
  });
});
