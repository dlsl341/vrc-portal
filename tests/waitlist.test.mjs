import test from 'node:test';
import assert from 'node:assert/strict';
import { ergGroupsText, parseErgGroups, pickPromotion, bcTime } from '../functions/waitlist.js';

const groups = parseErgGroups(ergGroupsText('masters-tue-erg'));
const line = [
  { memberId: 'int1', group: 'Intermediate', t: 1 },
  { memberId: 'm1', group: 'Masters', t: 2 },
  { memberId: 'm2', group: 'Masters', t: 3 },
];

test('default erg blocks apply to masters erg sessions', () => {
  assert.deepEqual(groups.map(g => [g.name, g.from, g.to, g.only]), [['Masters', 1, 11, false], ['Intermediate', 12, 17, false], ['Para', 18, 18, true]]);
  assert.equal(ergGroupsText('rec-sun'), '');
});

test('a freed Masters erg goes to the first Masters member waiting', () => {
  assert.equal(pickPromotion({ groups, erg: 5, entries: line, booked: new Set(), overflow: false }).memberId, 'm1');
  assert.equal(pickPromotion({ groups, erg: 5, entries: line, booked: new Set(['m1']), overflow: false }).memberId, 'm2');
});

test('a freed Intermediate erg goes to Intermediate, never to Masters before noon', () => {
  assert.equal(pickPromotion({ groups, erg: 14, entries: line, booked: new Set(), overflow: false }).memberId, 'int1');
  assert.equal(pickPromotion({ groups, erg: 14, entries: line.slice(1), booked: new Set(), overflow: false }), null);
});

test('after noon anyone waiting can take it, except the Para-only erg', () => {
  assert.equal(pickPromotion({ groups, erg: 14, entries: line.slice(1), booked: new Set(), overflow: true }).memberId, 'm1');
  assert.equal(pickPromotion({ groups, erg: 18, entries: line, booked: new Set(), overflow: true }), null);
});

test('session times are read in BC time (UTC-7)', () => {
  assert.equal(bcTime('2026-11-24', '18:30').toISOString(), '2026-11-25T01:30:00.000Z');
});

import { brokenErgSet, movesOffBroken, openErgMoves } from '../functions/waitlist.js';
test('broken ergs: who is out of use, and moving people off them', () => {
  const broken = brokenErgSet({ a: { kind: 'erg', erg: 7, severity: 'unsafe', status: 'open' }, b: { kind: 'erg', erg: 9, severity: 'attention', status: 'open' },
    c: { kind: 'erg', erg: 3, severity: 'unsafe', status: 'resolved' }, d: { boatId: 'x', severity: 'unsafe', status: 'open' } });
  assert.deepEqual([...broken], [7]);
  const groups = parseErgGroups('Masters 1-11; Intermediate 12-17; Para 18 only');
  const progs = { m1: ['Masters'], i1: ['Intermediate'] };
  const bookings = [{ id: 'b1', erg: 7, memberId: 'm1' }, ...[1, 2, 3, 4, 5, 6, 8].map(n => ({ id: 'x' + n, erg: n, memberId: 'mx' }))];
  assert.deepEqual(movesOffBroken({ groups, cap: 18, bookings, broken, programsOf: m => progs[m] || [], overflow: false }), [{ id: 'b1', from: 7, to: 9 }]);
  // Masters block full and before noon → nothing suitable; after noon an Intermediate erg is fine, Para 18 never
  const full = [{ id: 'b1', erg: 7, memberId: 'm1' }, ...[1, 2, 3, 4, 5, 6, 8, 9, 10, 11].map(n => ({ id: 'x' + n, erg: n, memberId: 'mx' }))];
  assert.equal(movesOffBroken({ groups, cap: 18, bookings: full, broken, programsOf: m => progs[m] || [], overflow: false })[0].to, null);
  assert.equal(movesOffBroken({ groups, cap: 18, bookings: full, broken, programsOf: m => progs[m] || [], overflow: true })[0].to, 12);
  // open erg: free for the whole slot, never 18 for non-Para
  const list = [{ id: 'o1', erg: 7, start: '10:00', end: '11:00' }, { id: 'o2', erg: 1, start: '10:30', end: '11:30' }];
  assert.deepEqual(openErgMoves({ list, broken }), [{ id: 'o1', from: 7, to: 2 }]);
});
