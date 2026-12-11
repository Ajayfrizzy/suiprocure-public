import {expect,it} from 'vitest';
import {canonical,commercialDigest} from '../src/commercial.js';

it('matches an independently generated UTF-8 canonical byte and digest vector',()=>{
  const value={salt:'00'.repeat(32),quote:{version:2,id:'supplier/espresso',label:'café',digest:'11'.repeat(32)},
    lineTotals:['9007199254740993','7']};
  const expected="{\"lineTotals\":[\"9007199254740993\",\"7\"],\"quote\":{\"digest\":\"1111111111111111111111111111111111111111111111111111111111111111\",\"id\":\"supplier/espresso\",\"label\":\"café\",\"version\":2},\"salt\":\"0000000000000000000000000000000000000000000000000000000000000000\"}";
  expect(canonical(value)).toBe(expected);
  expect(commercialDigest(expected)).toBe('94218a784c37c92a808ed25a8f85293c7119027d42359269ee6660740e4927a8');
  expect(commercialDigest(canonical({...value,salt:'01'.repeat(32)}))).not.toBe(commercialDigest(expected));
});
it('rejects lone surrogate code units and unsafe integer inputs',()=>{
  expect(()=>canonical(String.fromCharCode(0xd800))).toThrow();
  expect(()=>canonical(Number.MAX_SAFE_INTEGER+1)).toThrow();
});
