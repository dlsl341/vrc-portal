import test from 'node:test';
import assert from 'node:assert/strict';
import { slotNumber, sessionTypeOf, eventTitle, eventDescription, calTargets } from '../functions/calsync.js';

const S = {
  'masters-tue-erg': { programId: 'masters', weekday: 1, type: 'erg', start: '18:00', active: true },
  'masters-tue-erg-2': { programId: 'masters', weekday: 1, type: 'erg', start: '19:10', active: true },
  'masters-tue-pm': { programId: 'masters', weekday: 1, type: 'water', start: '06:00', active: true },
  'novice-tue-erg': { programId: 'novice', weekday: 1, type: 'erg', start: '17:00', active: true },
  'masters-thu-erg': { programId: 'masters', weekday: 3, type: 'erg', start: '17:30', active: true },
  'masters-thu-erg-2': { programId: 'masters', weekday: 3, type: 'erg', start: '18:30', active: true },
};

test('slots count by start time within program, weekday and type', () => {
  assert.equal(slotNumber('masters-tue-erg', S['masters-tue-erg'], S), 1);
  assert.equal(slotNumber('masters-tue-erg-2', S['masters-tue-erg-2'], S), 2);
  assert.equal(slotNumber('novice-tue-erg', S['novice-tue-erg'], S), 1);   // other program, own numbering
  const third = { ...S, 'masters-tue-erg-3': { programId: 'masters', weekday: 1, type: 'erg', start: '20:15', active: true } };
  assert.equal(slotNumber('masters-tue-erg-3', third['masters-tue-erg-3'], third), 3);
  const inactive = { ...S, 'masters-tue-early': { programId: 'masters', weekday: 1, type: 'erg', start: '06:00', active: false } };
  assert.equal(slotNumber('masters-tue-erg', S['masters-tue-erg'], inactive), 1);    // inactive sessions don't count
});

test('event names', () => {
  const types = { days: { 0: 'Race Pieces', 1: 'Steady State', 2: 'Steady State', 3: 'Race Pieces' } };
  assert.equal(eventTitle({ session: S['masters-tue-erg'], slot: 1, type: sessionTypeOf(types, S['masters-tue-erg']) }), 'Erg Session 1: Steady State');
  assert.equal(eventTitle({ session: S['masters-thu-erg-2'], slot: 2, type: sessionTypeOf(types, S['masters-thu-erg-2']) }), 'Erg Session 2: Race Pieces');
  assert.equal(eventTitle({ session: S['masters-tue-erg'], slot: 1, type: '' }), 'Erg Session 1');
  assert.equal(eventTitle({ session: S['masters-tue-pm'], boatName: 'Betsy Segal' }), 'On Water: Betsy Segal');
  assert.equal(eventTitle({ session: S['masters-tue-pm'] }), 'On Water');
  assert.equal(eventTitle({ openErg: true }), 'Open Erg');
});

test('descriptions: erg number or boat + crew, coach, sign-out link', () => {
  const e = eventDescription({ session: S['masters-tue-erg'], erg: 13, coach: 'Jordan H', link: 'https://x/#s' });
  assert.equal(e, 'Erg: 13\nCoach: Jordan H\nSign-out sheet: https://x/#s');
  const w = eventDescription({ session: S['masters-tue-pm'], boatName: 'Spirit of 56', rig: '4+', crew: ['Ann A', 'Bo B'], cox: 'Cy C', coach: 'Jo', link: 'L' });
  assert.match(w, /^Boat: 4\+ Spirit of 56\nCrew: Ann A, Bo B \(cox Cy C\)\nCoach: Jo\nSign-out sheet: L$/);
});

test('who gets invites', () => {
  const b = { sessionId: 's', date: '2026-12-08', boatId: 'b1', rig: '2x', crew: ['m1', 'm2'] };
  assert.deepEqual(calTargets(null, b), { request: ['m1', 'm2'], cancel: [] });                       // new booking
  assert.deepEqual(calTargets(b, { ...b, crew: ['m1', 'm3'] }), { request: ['m1', 'm3'], cancel: ['m2'] }); // crew change updates everyone
  assert.deepEqual(calTargets(b, { ...b, date: '2026-12-09' }), { request: ['m1', 'm2'], cancel: [] }); // moved → updated
  assert.deepEqual(calTargets(b, null), { request: [], cancel: ['m1', 'm2'] });                       // deleted
  assert.deepEqual(calTargets(b, { ...b, crew: [null, null] }), { request: [], cancel: ['m1', 'm2'] }); // everyone left
  assert.deepEqual(calTargets(b, { ...b, updatedAt: 'x', editNote: 'y' }), { request: [], cancel: [] }); // nothing they'd see
  assert.deepEqual(calTargets(null, b, m => m === 'm2'), { request: ['m2'], cancel: [] });            // only people who turned it on
});

test('invite email: subject says what changed, sign-out link becomes the button', async () => {
  const { calInviteEmail } = await import('../functions/mail.js');
  const m = calInviteEmail({ firstName: 'Ann', title: 'Erg Session 1: Steady State', date: '2026-12-08', start: '18:00', end: '19:00', details: 'Erg: 13\nCoach: Jo\nSign-out sheet: L', link: 'L' });
  assert.match(m.subject, /^Erg Session 1: Steady State – Tuesday, December 8/);
  assert.doesNotMatch(m.html, /Sign-out sheet:/);
  assert.match(calInviteEmail({ title: 'On Water: Kraken', date: '2026-12-12', method: 'CANCEL', link: 'L' }).subject, /^Cancelled: On Water: Kraken/);
});
