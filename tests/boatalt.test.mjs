import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { altBoats, isOut } from '../functions/boatalt.js';

test('app and server copies of boatalt.js are identical', () => {
  assert.equal(readFileSync(new URL('../public/js/boatalt.js', import.meta.url), 'utf8'), readFileSync(new URL('../functions/boatalt.js', import.meta.url), 'utf8'));
});

test('replacement boats: same rig, free, available; rigged-that-way first', () => {
  const boats = {
    broken: { name: 'Broken', rigs: ['2x', '2-'], currentRig: '2x', status: 'dnr' },
    a: { name: 'Zed', rigs: ['2x'], currentRig: '2x', status: 'available' },
    b: { name: 'Alpha', rigs: ['2x', '2-'], currentRig: '2-', status: 'available' },
    c: { name: 'Booked', rigs: ['2x'], currentRig: '2x', status: 'available' },
    d: { name: 'Repair', rigs: ['2x'], currentRig: '2x', status: 'repair' },
    e: { name: 'Quad', rigs: ['4x'], currentRig: '4x', status: 'available' },
  };
  const r = altBoats({ boats, rig: '2x', unavailable: ['c'], exclude: 'broken' });
  assert.deepEqual(r.map(x => [x.name, x.rerig]), [['Zed', false], ['Alpha', true]]);
  assert.equal(isOut('dnr'), true); assert.equal(isOut('repair'), true); assert.equal(isOut('available'), false);
});
