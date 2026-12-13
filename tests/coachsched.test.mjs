import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { occurrences, availOf, scheduleIssues, needsReminder, slotKey, weekStart, coachFor, coachesFor, isDefaultCoach, awayRemovals, subHandOver } from '../functions/coachsched.js';

test('portal and server copies of the coach schedule logic are identical', () => {
  assert.equal(readFileSync(new URL('../functions/coachsched.js', import.meta.url), 'utf8'),
    readFileSync(new URL('../public/js/coachsched.js', import.meta.url), 'utf8'));
});

const S = {
  'm-tue-erg': { programId: 'masters', weekday: 1, type: 'erg', start: '18:00', end: '19:00', active: true },
  'm-tue-erg-2': { programId: 'masters', weekday: 1, type: 'erg', start: '18:30', end: '19:30', active: true },
  'n-tue': { programId: 'novice', weekday: 1, type: 'water', start: '06:00', end: '07:30', active: true },
  'm-sat': { programId: 'masters', weekday: 5, type: 'water', start: '07:00', end: '09:00', active: true },
  'old': { programId: 'masters', weekday: 1, start: '05:00', end: '06:00', active: false },
};
const at = (d, hm) => Date.parse(`${d}T${hm}:00-07:00`);   // a Vancouver wall-clock time

test('occurrences skip inactive and cancelled sessions', () => {
  const o = occurrences(S, { [slotKey('n-tue', '2026-12-08')]: { cancelled: true } }, '2026-12-07', 7);
  assert.deepEqual(o.map(x => x.key), ['m-tue-erg_20261208', 'm-tue-erg-2_20261208', 'm-sat_20261212']);
  assert.equal(weekStart('2026-12-10'), '2026-12-07');
});

test('away time counts as not available', () => {
  const avail = { c1: { dates: { 'm-sat_20261212': 'yes' }, away: [{ from: '2026-12-11', to: '2026-12-13' }] } };
  assert.equal(availOf(avail, 'c1', 'm-sat', '2026-12-12'), 'no');
  assert.equal(availOf(avail, 'c1', 'm-tue-erg', '2026-12-08'), null);
});

test('issues: no coach within 48 h, clashes, away-but-assigned, unanswered subs', () => {
  const now = at('2026-12-07', '09:00');   // Monday morning
  const slots = {
    'm-tue-erg_20261208': { coach: 'c1' }, 'm-tue-erg-2_20261208': { coach: 'c1' },   // overlapping 18:00–19:00 / 18:30–19:30
    'm-sat_20261212': { coach: 'c2' },
  };
  const avail = { c2: { away: [{ from: '2026-12-12', to: '2026-12-12' }] } };
  const subs = { r1: { sessionId: 'm-tue-erg', date: '2026-12-08', from: 'c1', status: 'open' }, r2: { sessionId: 'm-sat', date: '2026-12-12', from: 'c2', status: 'open' } };
  const iss = scheduleIssues({ sessions: S, occ: {}, slots, avail, subs, nowMs: now, days: 7 });
  const k = iss.map(i => i.kind + ':' + i.key).sort();
  assert.deepEqual(k, ['away:m-sat_20261212|c2', 'clash:m-tue-erg_20261208|m-tue-erg-2_20261208|c1', 'nocoach:n-tue_20261208']);
  // 20 h before the Tuesday erg, the open sub request becomes an issue too
  const later = scheduleIssues({ sessions: S, occ: {}, slots, avail, subs, nowMs: at('2026-12-07', '22:00'), days: 7 });
  assert.ok(later.some(i => i.kind === 'sub' && i.key === 'r1'));
  assert.ok(!later.some(i => i.kind === 'sub' && i.key === 'r2'));                      // Saturday is still days away
});

test('weekly reminder only for coaches who did nothing about next week', () => {
  const coaches = [{ mid: 'c1', programs: ['masters'] }, { mid: 'c2', programs: ['masters'] }, { mid: 'c3', programs: ['novice'] },
    { mid: 'c4', programs: ['masters'] }, { mid: 'c5', programs: ['juniors'] }];
  const slots = { 'm-sat_20261212': { coach: 'c1' } };                                  // c1 is coaching
  const avail = { c2: { dates: { 'm-tue-erg_20261208': 'no' } }, c4: { away: [{ from: '2026-12-01', to: '2026-12-08' }] } };
  assert.deepEqual(needsReminder({ coaches, sessions: S, occ: {}, slots, avail, ws: '2026-12-07' }), ['c3']);   // c5 has no sessions
});

test('a coach typed on the session or the date counts – no "no coach" warning', () => {
  const now = at('2026-12-09', '08:20');   // Wednesday morning, like the daily check
  const sessions = { ...S, 'm-wed': { programId: 'masters', weekday: 2, type: 'erg', start: '18:00', end: '19:00', active: true, coach: 'Amandine' },
    'm-thu': { programId: 'masters', weekday: 3, type: 'erg', start: '17:30', end: '18:15', active: true },
    'n-thu': { programId: 'novice', weekday: 3, type: 'erg', start: '19:00', end: '20:00', active: true } };
  const occ = { 'm-thu_20261210': { coach: 'Jorgen' } };
  const iss = scheduleIssues({ sessions, occ, slots: {}, avail: {}, subs: {}, nowMs: now, days: 3 });
  assert.deepEqual(iss.filter(i => i.kind === 'nocoach').map(i => i.key), ['n-thu_20261210']);
});

test('default coach fills every week unless that date was changed', () => {
  const sessions = { ...S, 'n-tue': { ...S['n-tue'], coachId: 'kim' } };
  const o = { sid: 'n-tue', key: 'n-tue_20261208' };
  assert.equal(coachFor(sessions, {}, o), 'kim');
  assert.equal(isDefaultCoach(sessions, {}, o), true);
  assert.equal(coachFor(sessions, { 'n-tue_20261208': { coach: 'sub1' } }, o), 'sub1');       // changed for that date
  assert.equal(coachFor(sessions, { 'n-tue_20261208': { coach: null } }, o), null);           // cleared for that date
  assert.equal(isDefaultCoach(sessions, { 'n-tue_20261208': { coach: 'sub1' } }, o), false);
  const now = at('2026-12-07', '09:00');
  // no "no coach" issue thanks to the default; the default coach marking themselves away is flagged
  assert.ok(!scheduleIssues({ sessions, occ: {}, slots: {}, avail: {}, subs: {}, nowMs: now, days: 2 }).some(i => i.key === 'n-tue_20261208'));
  const iss = scheduleIssues({ sessions, occ: {}, slots: {}, avail: { kim: { away: [{ from: '2026-12-08' }] } }, subs: {}, nowMs: now, days: 2 });
  assert.ok(iss.some(i => i.kind === 'away' && i.key === 'n-tue_20261208|kim' && i.coach === 'kim'));
  // the default coach doesn't get the "set next week" reminder
  assert.deepEqual(needsReminder({ coaches: [{ mid: 'kim', programs: ['novice'] }], sessions, occ: {}, slots: {}, avail: {}, ws: '2026-12-07' }), []);
});

test('several coaches, defaults with an end date, older single-coach data', () => {
  const sessions = { r: { programId: 'rec', weekday: 6, start: '13:00', end: '15:00', active: true, coachIds: ['annette', 'arthur'], coachUntil: { arthur: '2026-12-20' } },
    old: { programId: 'rec', weekday: 6, start: '09:00', active: true, coachId: 'kim' } };
  assert.deepEqual(coachesFor(sessions, {}, { sid: 'r', key: 'r_20261213' }), ['annette', 'arthur']);
  assert.deepEqual(coachesFor(sessions, {}, { sid: 'r', key: 'r_20261227' }), ['annette']);            // Arthur's "every week" ended
  assert.deepEqual(coachesFor(sessions, {}, { sid: 'old', key: 'old_20261213' }), ['kim']);
  assert.deepEqual(coachesFor(sessions, { r_20261213: { coaches: ['sub1'] } }, { sid: 'r', key: 'r_20261213' }), ['sub1']);
  assert.deepEqual(coachesFor(sessions, { r_20261213: { coach: 'x' } }, { sid: 'r', key: 'r_20261213' }), ['x']);   // older slot doc
  assert.equal(isDefaultCoach(sessions, {}, { sid: 'r', key: 'r_20261213' }), true);
});

test('going away takes the coach off; a sub is asked for only when nobody is left', () => {
  const sessions = { a: { programId: 'masters', weekday: 1, start: '18:00', active: true, coachIds: ['c1', 'c2'] },
    b: { programId: 'novice', weekday: 3, start: '19:00', active: true, coachIds: ['c1'] } };
  const r = awayRemovals({ sessions, occ: {}, slots: {}, before: {}, after: { away: [{ from: '2026-12-14', to: '2026-12-20' }] }, mid: 'c1', today: '2026-12-13', days: 14 });
  assert.deepEqual(r.map(x => [x.key, x.coaches, x.needSub]), [['a_20261215', ['c2'], false], ['b_20261217', [], true]]);
  // already away before → nothing new; a single "not available" mark works too
  assert.equal(awayRemovals({ sessions, occ: {}, slots: {}, before: { away: [{ from: '2026-12-14', to: '2026-12-20' }] }, after: { away: [{ from: '2026-12-14', to: '2026-12-20' }] }, mid: 'c1', today: '2026-12-13', days: 14 }).length, 0);
  assert.deepEqual(awayRemovals({ sessions, occ: {}, slots: {}, before: {}, after: { dates: { b_20261224: 'no' } }, mid: 'c1', today: '2026-12-13', days: 14 }).map(x => x.key), ['b_20261224']);
});

test('sub hand-over', () => {
  assert.deepEqual(subHandOver(['c1', 'c2'], { from: 'c1', takenBy: 'c3' }), ['c3', 'c2']);
  assert.equal(subHandOver(['c2'], { from: 'c1', takenBy: 'c3' }), null);                       // asker no longer on it
  assert.deepEqual(subHandOver([], { from: 'c1', takenBy: 'c3', auto: true }), ['c3']);           // asker went away
  assert.equal(subHandOver(['c4'], { from: 'c1', takenBy: 'c3', auto: true }), null);             // someone already stepped in
});
