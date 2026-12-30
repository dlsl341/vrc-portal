import test from 'node:test';
import assert from 'node:assert/strict';
import { describeChange, dayLabel } from '../functions/changelog.js';

const ctx = { name: id => ({ m_a: 'Ann A', m_b: 'Ben B', m_c: 'Cat C', u_x: 'Xena X' })[id] || id,
  session: id => ({ 'masters-tue-erg': { title: 'Masters · Tue erg' } })[id], boat: id => ({ b1: 'Athens 2004', b2: 'Inspire' })[id], program: id => ({ novice: 'Novice' })[id] };

test('day labels', () => { assert.equal(dayLabel('2026-12-19'), 'Sat Dec 19'); });

test('class time change, cancel and reinstate', () => {
  const s = describeChange('sessions', { title: 'Masters · Tue erg', start: '18:00', end: '19:00', capacity: 18 }, { title: 'Masters · Tue erg', start: '18:15', end: '19:15', capacity: 16, updatedAt: 'x' }, ctx, 'masters-tue-erg');
  assert.equal(s.text, 'Changed Masters · Tue erg: time 18:00–19:00 → 18:15–19:15; places 18 → 16');
  assert.equal(s.area, 'sessions');
  assert.equal(describeChange('sessions', { title: 'T', start: '1' }, { title: 'T', start: '1', updatedAt: 'y' }, ctx, 't'), null);   // only a timestamp
  const c = describeChange('occurrences', { sessionId: 'masters-tue-erg', date: '2026-12-15' }, { sessionId: 'masters-tue-erg', date: '2026-12-15', cancelled: true, reason: 'Wind' }, ctx);
  assert.equal(c.text, 'Cancelled Masters · Tue erg on Tue Dec 15 – Wind'); assert.equal(c.date, '2026-12-15');
  assert.equal(describeChange('occurrences', { sessionId: 'masters-tue-erg', date: '2026-12-15', cancelled: true }, { sessionId: 'masters-tue-erg', date: '2026-12-15', cancelled: false }, ctx).action, 'reinstated');
  assert.equal(describeChange('occurrences', { cancelled: true, notified: false }, { cancelled: true, notified: true }, ctx), null);    // server bookkeeping
});

test('boat lineups', () => {
  const base = { sessionId: 'masters-tue-erg', date: '2026-12-19', boatId: 'b1', rig: '4x', crew: ['m_a', 'm_b', null, null] };
  assert.equal(describeChange('bookings', null, base, ctx).text, 'Masters · Tue erg Sat Dec 19: booked Athens 2004 (4x) – Ann A, Ben B');
  assert.equal(describeChange('bookings', base, { ...base, crew: ['m_a', 'm_b', 'm_c', null] }, ctx).text, 'Masters · Tue erg Sat Dec 19 (Athens 2004 (4x)): +Cat C');
  assert.equal(describeChange('bookings', base, { ...base, boatId: 'b2', crew: ['m_a', null, null, null], editNote: 'Boat DNR' }, ctx).text,
    'Masters · Tue erg Sat Dec 19 (Inspire (4x)): Athens 2004 (4x) → Inspire (4x); −Ben B – “Boat DNR”');
  assert.equal(describeChange('bookings', base, { ...base, crew: ['m_b', 'm_a', null, null] }, ctx).text, 'Masters · Tue erg Sat Dec 19 (Athens 2004 (4x)): seats swapped');
  assert.equal(describeChange('bookings', base, null, ctx).text, 'Masters · Tue erg Sat Dec 19: cancelled Athens 2004 (4x) – Ann A, Ben B');
  assert.equal(describeChange('bookings', base, { ...base, updatedAt: 'z' }, ctx), null);
});

test('members, roles, admins, coaches', () => {
  assert.equal(describeChange('members', null, { displayName: 'Ann A' }, ctx, 'm_a').text, 'Added member Ann A');
  assert.equal(describeChange('members', { displayName: 'Ann A', roles: ['rower'] }, { displayName: 'Ann A', roles: ['rower', 'coach'], coachPrograms: ['novice'] }, ctx, 'm_a').text,
    'Changed Ann A: roles +coach; coaches Novice');
  assert.equal(describeChange('members', { displayName: 'Ann A', programs: ['Masters'] }, { displayName: 'Ann A', programs: [], regs: [] }, ctx, 'm_a'), null);   // nightly sync
  assert.equal(describeChange('admins', null, { at: 'x' }, ctx, 'u_x').text, 'Made Xena X an admin');
  assert.equal(describeChange('coachSlots', null, { sessionId: 'masters-tue-erg', date: '2026-12-15', coaches: ['m_a'] }, ctx).text, 'Masters · Tue erg on Tue Dec 15: coaches +Ann A');
});

test('erg reports, fixes, added and retired ergs', () => {
  assert.equal(describeChange('issues', null, { kind: 'erg', erg: 7, severity: 'unsafe', location: 'Chain or handle', status: 'open' }, ctx).text, 'Reported erg 7 – out of order: Chain or handle');
  assert.equal(describeChange('issues', { kind: 'erg', erg: 7, severity: 'unsafe', status: 'open' }, { kind: 'erg', erg: 7, severity: 'unsafe', status: 'resolved', resolution: 'New chain' }, ctx).text, 'Fixed erg 7 – New chain');
  assert.equal(describeChange('ergs', null, { number: 19, model: 'RowErg', status: 'active' }, ctx, '19').text, 'Added erg 19 (RowErg)');
  assert.equal(describeChange('ergs', { number: 5, status: 'active' }, { number: 5, status: 'retired', retiredWhy: 'Sold' }, ctx, '5').text, 'Retired erg 5 – Sold');
  assert.equal(describeChange('issues', null, { boatId: 'b1', severity: 'unsafe', status: 'open' }, ctx).text, 'Reported Athens 2004 – unsafe');
});
