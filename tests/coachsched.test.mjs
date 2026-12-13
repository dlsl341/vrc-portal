import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { occurrences, availOf, scheduleIssues, needsReminder, slotKey, weekStart, coachFor, coachesFor, isDefaultCoach, awayRemovals, subHandOver, safetyRule, staffNeeds, coverCheck, boatsOut, coverIssues, safetyFor, staffLog } from '../functions/coachsched.js';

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

test('safety rules per program, with admin changes on top', () => {
  assert.equal(safetyRule({ name: 'Novice' }).safetyBoat, true);
  assert.equal(safetyRule({ name: 'Masters' }).boatsPerLaunch, 5);
  assert.deepEqual(safetyRule({ name: 'Masters', safetyRules: { boatsPerLaunch: '4', safetyBoat: true } }), { minCoaches: 1, boatsPerCoach: 8, boatsPerLaunch: 4, safetyBoat: true });
  assert.deepEqual(staffNeeds(safetyRule({ name: 'Novice' }), 7), { coaches: 2, launches: 3, safetyBoat: true });
  assert.deepEqual(staffNeeds(safetyRule({ name: 'Masters' }), 0), { coaches: 1, launches: 0, safetyBoat: false });
});

test('cover check: launches need PCOC drivers, safety boat when required', () => {
  const rule = safetyRule({ name: 'Novice' });
  const c = coverCheck({ rule, boats: 7, coaches: ['k1', 'k2'], safety: ['s1'], pcoc: { k1: true, s1: true } });
  assert.deepEqual(c.problems.map(p => p.kind), ['cover', 'pcoc']);     // 2 drivers with PCOC, needs 3; k2 has no PCOC
  assert.equal(c.launches, 2);
  const d = coverCheck({ rule, boats: 2, coaches: ['k1'], safety: [], pcoc: { k1: true } });
  assert.deepEqual(d.problems.map(p => p.kind), ['safetyboat']);
  assert.equal(boatsOut({ a: { sessionId: 'n', date: '2026-12-19', boatId: 'b1', crew: ['x'] }, b: { sessionId: 'n', date: '2026-12-19', crew: ['p'] },
    c: { sessionId: 'n', date: '2026-12-19', crew: ['q'] }, d: { sessionId: 'n', date: '2026-12-19', crew: [] } }, 'n', '2026-12-19'), 2);   // 1 boat + 2 people waiting ≈ 1 more
});

test('cover issues only for on-water sessions coming up soon', () => {
  const sessions = { w: { programId: 'novice', weekday: 5, type: 'water', start: '10:00', active: true, coachIds: ['k1'], safetyIds: ['s1'] },
    e: { programId: 'novice', weekday: 5, type: 'erg', start: '08:00', active: true } };
  const bookings = Object.fromEntries([...Array(4)].map((_, i) => ['b' + i, { sessionId: 'w', date: '2026-12-19', boatId: 'x' + i, crew: ['r' + i] }]));
  const iss = coverIssues({ sessions, occ: {}, slots: {}, programs: { novice: { name: 'Novice' } }, bookings, pcoc: { k1: true, s1: true }, nowMs: Date.parse('2026-12-17T09:00:00-07:00') });
  assert.deepEqual(iss.map(i => i.kind), [], 'k1 + s1 cover 4 boats (needs 2 launches, 1 coach, a safety boat)');
  const iss2 = coverIssues({ sessions, occ: {}, slots: { w_20261219: { safety: [] } }, programs: { novice: { name: 'Novice' } }, bookings, pcoc: { k1: true, s1: true }, nowMs: Date.parse('2026-12-17T09:00:00-07:00') });
  assert.deepEqual(iss2.map(i => i.kind), ['cover', 'safetyboat']);
  assert.deepEqual(safetyFor(sessions, { w_20261219: { coaches: ['k9'] } }, { sid: 'w', key: 'w_20261219' }), ['s1']);   // only coaches changed that date
  assert.equal(coverIssues({ sessions, occ: {}, slots: {}, programs: {}, bookings, pcoc: {}, nowMs: Date.parse('2026-12-13T09:00:00-07:00') }).length, 0);   // six days away
});

test('staff attendance for pay: coaches, safety drivers, coxes; cancelled classes and no-shows left out', () => {
  const sessions = { w: { programId: 'novice', weekday: 5, type: 'water', start: '10:00', end: '12:00', active: true, coachIds: ['k1'], safetyIds: ['s1'] },
    e: { programId: 'masters', weekday: 1, type: 'erg', start: '18:00', end: '19:00', active: true, coach: 'Jorgen' } };
  const occ = { w_20261212: { cancelled: true } };
  const slots = { w_20261205: { coaches: ['k1', 'k2'] } };
  const bookings = { a: { sessionId: 'w', date: '2026-12-05', boatId: 'b', crew: ['r'], cox: 'c1' }, b: { sessionId: 'w', date: '2026-12-05', boatId: 'b2', crew: ['r2'], cox: 'c2' },
    c: { sessionId: 'w', date: '2026-12-12', boatId: 'b', crew: ['r'], cox: 'c1' } };
  const attendance = { w_20261205: { marks: { c1: 'present', c2: 'absent' } } };
  const rows = staffLog({ sessions, occ, slots, bookings, attendance, from: '2026-12-01', to: '2026-12-31', today: '2026-12-13' });
  assert.deepEqual(rows.map(r => [r.date, r.role, r.memberId || r.name, r.hours]), [
    ['2026-12-01', 'coach', 'Jorgen', 1], ['2026-12-05', 'coach', 'k1', 2], ['2026-12-05', 'coach', 'k2', 2], ['2026-12-05', 'cox', 'c1', 2], ['2026-12-05', 'safety', 's1', 2],
    ['2026-12-08', 'coach', 'Jorgen', 1]]);       // the 12th was cancelled, c2 was a no-show, nothing after today
});
