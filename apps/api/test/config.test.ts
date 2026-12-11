import { describe, expect, it } from 'vitest';
import { readConfig } from '../src/config.js';

describe('API configuration', () => {
  it('rejects invalid ports', () => {
    expect(() => readConfig({ API_PORT: '0' })).toThrow();
    expect(() => readConfig({ API_PORT: '65536' })).toThrow();
    expect(() => readConfig({ API_PORT: 'not-a-number' })).toThrow();
  });
  it('defaults to loopback', () => {
    expect(readConfig({})).toEqual({
      host: '127.0.0.1',
      port: 4000,
      webOrigin: 'http://localhost:3000',
    });
  });
});
