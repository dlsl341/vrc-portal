// Security-rule tests for the VRC Rowing Portal. Run with `npm test` (needs Java + the
// Firebase emulator) – GitHub runs them automatically on every pull request and before each deploy.
import { readFileSync } from 'node:fs';
import { test, before, after, beforeEach } from 'node:test';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, collection, setDoc, updateDoc, deleteDoc, addDoc, query, where } from 'firebase/firestore';

let env;
before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-vrc-portal',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 }
  });
});
after(async () => { await env.cleanup(); });

// owner  – portal owner (config/settings)
// carol  – admin (admins/carol)
// alice, bob – linked members
// stranger – signed in, not linked yet
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    const put = (p, d) => setDoc(doc(db, p), d);
    await put('config/settings', { ownerUid: 'owner' });
    await put('admins/carol', { memberId: 'm_carol' });
    await put('accounts/alice', { memberId: 'm_alice' });
    await put('accounts/bob', { memberId: 'm_bob' });
    await put('members/m_alice', { displayName: 'Alice', linkedUser: 'alice' });
    await put('boats/b1', { name: 'Atlanta', status: 'available' });
    await put('memberPrivate/alice', { email: 'alice@example.com' });
    await put('bookings/k1', { sessionId: 's1', date: '2026-11-22', boatId: 'b1', crew: ['m_alice', null], cox: null,
      open: true, captain: 'm_alice', createdBy: 'alice', notes: '' });
    await put('bookings/closed', { sessionId: 's1', date: '2026-11-22', boatId: 'b2', crew: ['m_alice', null], cox: null,
      open: false, captain: 'm_alice', createdBy: 'alice', notes: '' });
    await put('accounts/dan', { memberId: 'm_dan' });
    await put('members/m_dan', { displayName: 'Dan (coach)', linkedUser: 'dan', roles: ['rower', 'coach'] });
    await put('members/m_bob', { displayName: 'Bob', linkedUser: 'bob', roles: ['rower'] });
    await put('maintJobs/j1', { boatId: 'b1', task: 'Rigging check', date: '2026-11-25', start: '13:00', end: '15:00',
      crew: ['m_alice'], crewNeeded: 3, status: 'scheduled' });
    await put('results/r1', { memberId: 'm_alice', by: 'alice', date: '2026-11-16', type: 'erg', program: 'Masters',
      km: 10, timeSec: 2700, likes: {} });
    await put('issues/i1', { boatId: 'b1', status: 'open', by: 'alice', description: 'Crack', photos: [] });
  });
});

const as = uid => env.authenticatedContext(uid).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const booking = (over = {}) => ({ sessionId: 's1', date: '2026-11-22', boatId: 'b3', crew: ['m_bob'], cox: null,
  open: false, captain: 'm_bob', createdBy: 'bob', notes: '', ...over });

// ---- signed out & strangers
test('ergs: everyone reads, admins add / retire; members report a broken erg', async () => {
  await assertSucceeds(setDoc(doc(as('carol'), 'ergs/19'), { number: 19, status: 'active', model: 'RowErg' }));
  await assertSucceeds(getDoc(doc(as('alice'), 'ergs/19')));
  await assertFails(setDoc(doc(as('alice'), 'ergs/7'), { number: 7, status: 'retired' }));
  await assertSucceeds(addDoc(collection(as('alice'), 'issues'), { kind: 'erg', erg: 7, severity: 'unsafe', location: 'Chain or handle', description: '', photos: [], status: 'open', by: 'alice', at: 'now' }));
  await assertFails(addDoc(collection(as('alice'), 'issues'), { kind: 'erg', erg: 7, severity: 'unsafe', status: 'resolved', by: 'alice', at: 'now' }));
});

test('change log: admins read, nobody writes', async () => {
  await env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'changeLog/e1'), { text: 'Cancelled …' }); });
  await assertSucceeds(getDoc(doc(as('carol'), 'changeLog/e1')));
  await assertFails(getDoc(doc(as('alice'), 'changeLog/e1')));
  await assertFails(setDoc(doc(as('carol'), 'changeLog/e2'), { text: 'fake' }));
  await assertFails(deleteDoc(doc(as('carol'), 'changeLog/e1')));
});

test('Concept2 status: admins read, nobody writes', async () => {
  await env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'c2Status/state'), { connected: 3 }); });
  await assertSucceeds(getDoc(doc(as('carol'), 'c2Status/state')));
  await assertFails(getDoc(doc(as('alice'), 'c2Status/state')));
  await assertFails(setDoc(doc(as('carol'), 'c2Status/state'), { connected: 9 }));
});

test('signed-out visitors can read nothing', async () => {
  await assertFails(getDoc(doc(anon(), 'members/m_alice')));
  await assertFails(getDoc(doc(anon(), 'boats/b1')));
});
test('a stranger can find themselves in the directory but sees no club data', async () => {
  const db = as('stranger');
  await assertSucceeds(getDoc(doc(db, 'members/m_alice')));
  await assertFails(getDoc(doc(db, 'boats/b1')));
  await assertFails(getDocs(collection(db, 'bookings')));
});
test('a stranger can send their own profile request, but not for someone else', async () => {
  const db = as('stranger');
  await assertSucceeds(setDoc(doc(db, 'claims/stranger'), { type: 'existing', memberId: 'm_x', status: 'pending' }));
  await assertFails(setDoc(doc(db, 'claims/bob'), { type: 'existing', memberId: 'm_x', status: 'pending' }));
  await assertFails(setDoc(doc(db, 'claims/stranger'), { type: 'existing', memberId: 'm_x', status: 'approved' }));
});
test('nobody can take over an already set-up portal', async () => {
  await assertFails(setDoc(doc(as('stranger'), 'config/settings'), { ownerUid: 'stranger' }));
  await assertFails(updateDoc(doc(as('carol'), 'config/settings'), { ownerUid: 'carol' }));
});
test('a stranger cannot make themselves a member or admin', async () => {
  const db = as('stranger');
  await assertFails(setDoc(doc(db, 'accounts/stranger'), { memberId: 'm_alice' }));
  await assertFails(setDoc(doc(db, 'admins/stranger'), { memberId: 'm_x' }));
});

// ---- members
test('members read club data but cannot change boats', async () => {
  const db = as('bob');
  await assertSucceeds(getDoc(doc(db, 'boats/b1')));
  await assertFails(updateDoc(doc(db, 'boats/b1'), { status: 'dnr' }));
});
test('coaches can re-rig, change status and notes – nothing else, and never retire', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'boats/b9'), { name: 'Fraser', rigs: ['2x', '2-'], currentRig: '2x', status: 'available', notes: '' });
    await setDoc(doc(db, 'boats/b8'), { name: 'Old', rigs: ['1x'], currentRig: '1x', status: 'retired' });
  });
  const dan = as('dan'), bob = as('bob');
  await assertSucceeds(updateDoc(doc(dan, 'boats/b9'), { currentRig: '2-', notes: 'Rigged for sweep', updatedAt: 'x' }));
  await assertSucceeds(updateDoc(doc(dan, 'boats/b9'), { status: 'dnr', statusNote: 'Fin loose', updatedAt: 'x' }));
  await assertFails(updateDoc(doc(dan, 'boats/b9'), { currentRig: '4x' }));                   // not one of its rigs
  await assertFails(updateDoc(doc(dan, 'boats/b9'), { name: 'Renamed' }));
  await assertFails(updateDoc(doc(dan, 'boats/b9'), { status: 'retired' }));
  await assertFails(updateDoc(doc(dan, 'boats/b8'), { status: 'available' }));                // can't un-retire
  await assertFails(updateDoc(doc(bob, 'boats/b9'), { notes: 'hi' }));                        // plain member
  await assertFails(setDoc(doc(dan, 'boats/b7'), { name: 'New', rigs: ['1x'], currentRig: '1x', status: 'available' }));
});
test('usage logs: everyone records only their own visit; only admins read', async () => {
  const alice = as('alice'), bob = as('bob'), carol = as('carol');
  await assertSucceeds(setDoc(doc(alice, 'seen/alice'), { uid: 'alice', memberId: 'm_alice', first: 'x', last: 'x', device: 'phone', browser: 'Safari' }));
  await assertFails(setDoc(doc(alice, 'seen/bob'), { uid: 'bob', last: 'x' }));
  await assertFails(setDoc(doc(alice, 'seen/alice'), { uid: 'alice', last: 'x', admin: true }));
  await assertSucceeds(setDoc(doc(alice, 'usageDays/2026-12-13'), { date: '2026-12-13', users: { alice: 'phone' } }, { merge: true }));
  await assertSucceeds(setDoc(doc(bob, 'usageDays/2026-12-13'), { users: { bob: 'desktop' } }, { merge: true }));
  await assertFails(setDoc(doc(bob, 'usageDays/2026-12-13'), { users: { alice: 'desktop' } }, { merge: true }));   // someone else's entry
  await assertSucceeds(setDoc(doc(alice, 'usageDays/2026-12-13'), { users: { alice: { phone: 2, desktop: 1 } } }, { merge: true }));   // visits per device
  await assertSucceeds(setDoc(doc(alice, 'seen/alice'), { devices: { desktop: 'x' }, visits: 3, app: 'x' }, { merge: true }));
  await assertFails(getDoc(doc(alice, 'usageDays/2026-12-13')));
  await assertFails(getDoc(doc(alice, 'seen/alice')));
  await assertSucceeds(getDoc(doc(carol, 'usageDays/2026-12-13')));
  await assertSucceeds(getDoc(doc(carol, 'seen/alice')));
});
test('private details: only yourself and admins', async () => {
  await assertSucceeds(getDoc(doc(as('alice'), 'memberPrivate/alice')));
  await assertFails(getDoc(doc(as('bob'), 'memberPrivate/alice')));
  await assertSucceeds(getDoc(doc(as('carol'), 'memberPrivate/alice')));
  await assertSucceeds(getDoc(doc(as('owner'), 'memberPrivate/alice')));
});
test('members book boats only with themselves in the crew', async () => {
  const db = as('bob');
  await assertSucceeds(setDoc(doc(db, 'bookings/n1'), booking()));
  await assertFails(setDoc(doc(db, 'bookings/n2'), booking({ crew: ['m_alice'] })));
  await assertFails(setDoc(doc(db, 'bookings/n3'), booking({ createdBy: 'alice' })));
});
test('anyone can join an open seat, but not change anything else', async () => {
  const db = as('bob');
  await assertSucceeds(updateDoc(doc(db, 'bookings/k1'), { crew: ['m_alice', 'm_bob'], open: false }));
  await assertFails(updateDoc(doc(db, 'bookings/k1'), { notes: 'mine now' }));
  await assertFails(updateDoc(doc(db, 'bookings/closed'), { crew: ['m_alice', 'm_bob'] }));
});
test('only the booker or an admin can cancel a booking', async () => {
  await assertFails(deleteDoc(doc(as('bob'), 'bookings/k1')));
  await assertSucceeds(deleteDoc(doc(as('alice'), 'bookings/k1')));
  await assertSucceeds(deleteDoc(doc(as('carol'), 'bookings/closed')));
});
test('crew can leave a booking they are in', async () => {
  await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), 'bookings/k1'), { crew: ['m_alice', 'm_bob'] }));
  await assertSucceeds(updateDoc(doc(as('bob'), 'bookings/k1'), { crew: ['m_alice', null], open: true }));
});
test('damage reports: reporters can add photos only; admins resolve', async () => {
  await assertSucceeds(setDoc(doc(as('bob'), 'issues/i2'), { boatId: 'b1', status: 'open', by: 'bob', description: 'x' }));
  await assertFails(setDoc(doc(as('bob'), 'issues/i3'), { boatId: 'b1', status: 'open', by: 'alice', description: 'x' }));
  await assertSucceeds(updateDoc(doc(as('alice'), 'issues/i1'), { photos: ['https://x'] }));
  await assertFails(updateDoc(doc(as('alice'), 'issues/i1'), { status: 'resolved' }));
  await assertSucceeds(updateDoc(doc(as('carol'), 'issues/i1'), { status: 'resolved' }));
});

// ---- admins
test('admins and the owner manage club data and admin roles', async () => {
  await assertSucceeds(updateDoc(doc(as('carol'), 'boats/b1'), { status: 'dnr' }));
  await assertSucceeds(updateDoc(doc(as('owner'), 'boats/b1'), { status: 'available' }));
  // a member can't promote anyone (checked before alice is promoted below)
  await assertFails(setDoc(doc(as('alice'), 'admins/bob'), { memberId: 'm_bob' }));
  await assertFails(setDoc(doc(as('alice'), 'admins/alice'), { memberId: 'm_alice' }));
  await assertSucceeds(setDoc(doc(as('carol'), 'admins/alice'), { memberId: 'm_alice' }));
  // ...and once promoted, she can
  await assertSucceeds(setDoc(doc(as('alice'), 'admins/bob'), { memberId: 'm_bob' }));
});

// ---- results & likes
const result = (over = {}) => ({ memberId: 'm_bob', by: 'bob', date: '2026-11-16', type: 'erg', program: 'Masters',
  km: 5, timeSec: 1300, likes: {}, ...over });
test('members log their own results, not someone else\'s; strangers cannot log', async () => {
  await assertSucceeds(setDoc(doc(as('bob'), 'results/rb'), result()));
  await assertFails(setDoc(doc(as('bob'), 'results/rx'), result({ memberId: 'm_alice' })));
  await assertFails(setDoc(doc(as('bob'), 'results/ry'), result({ by: 'alice' })));
  await assertFails(setDoc(doc(as('bob'), 'results/rz'), result({ likes: { bob: 'x' } })));
  await assertFails(setDoc(doc(as('stranger'), 'results/rs'), result({ memberId: 'm_s', by: 'stranger' })));
  await assertFails(getDoc(doc(as('stranger'), 'results/r1')));
});
test('anyone in the club can like a result, but only with their own like', async () => {
  const bob = as('bob');
  await assertSucceeds(updateDoc(doc(bob, 'results/r1'), { likes: { bob: '2026-11-17' } }));
  await assertSucceeds(updateDoc(doc(bob, 'results/r1'), { likes: {} }));                       // unlike
  await assertFails(updateDoc(doc(bob, 'results/r1'), { likes: { carol: '2026-11-17' } }));     // someone else's like
  await assertFails(updateDoc(doc(bob, 'results/r1'), { km: 50 }));                              // their numbers
  await assertFails(updateDoc(doc(bob, 'results/r1'), { km: 50, likes: { bob: 'x' } }));
  await assertFails(deleteDoc(doc(bob, 'results/r1')));
});
test('the owner of a result can edit and delete it; admins can too', async () => {
  await assertSucceeds(updateDoc(doc(as('alice'), 'results/r1'), { km: 11 }));
  await assertFails(updateDoc(doc(as('alice'), 'results/r1'), { memberId: 'm_bob' }));
  await assertSucceeds(updateDoc(doc(as('carol'), 'results/r1'), { km: 12 }));
  await assertSucceeds(deleteDoc(doc(as('alice'), 'results/r1')));
});

// ---- attendance
test('coaches and admins can check athletes in; other members can only look', async () => {
  const att = { sessionId: 's1', date: '2026-11-22', marks: { m_alice: 'present' } };
  await assertSucceeds(setDoc(doc(as('dan'), 'attendance/s1_20261122'), att));
  await assertSucceeds(updateDoc(doc(as('carol'), 'attendance/s1_20261122'), { 'marks.m_bob': 'absent' }));
  await assertFails(updateDoc(doc(as('bob'), 'attendance/s1_20261122'), { 'marks.m_bob': 'present' }));
  await assertFails(setDoc(doc(as('alice'), 'attendance/s1_20261123'), att));
  await assertSucceeds(getDoc(doc(as('bob'), 'attendance/s1_20261122')));
  await assertFails(getDoc(doc(as('stranger'), 'attendance/s1_20261122')));
});

// ---- scheduled maintenance
test('only admins schedule maintenance', async () => {
  const job = { boatId: 'b1', task: 'Wash', date: '2026-11-26', start: '13:00', end: '14:00', crew: [], status: 'scheduled' };
  await assertSucceeds(setDoc(doc(as('carol'), 'maintJobs/j2'), job));
  await assertFails(setDoc(doc(as('bob'), 'maintJobs/j3'), job));
  await assertFails(updateDoc(doc(as('bob'), 'maintJobs/j1'), { date: '2026-11-27' }));
  await assertFails(deleteDoc(doc(as('bob'), 'maintJobs/j1')));
});
test('members can join or leave a maintenance crew, but not move others', async () => {
  await assertSucceeds(updateDoc(doc(as('bob'), 'maintJobs/j1'), { crew: ['m_alice', 'm_bob'] }));   // join
  await assertSucceeds(updateDoc(doc(as('bob'), 'maintJobs/j1'), { crew: ['m_alice'] }));            // leave
  await assertFails(updateDoc(doc(as('bob'), 'maintJobs/j1'), { crew: [] }));                        // remove Alice
  await assertFails(updateDoc(doc(as('bob'), 'maintJobs/j1'), { crew: ['m_alice', 'm_x'] }));        // add someone else
});
test('the crew can mark a job done; others cannot', async () => {
  await assertFails(updateDoc(doc(as('bob'), 'maintJobs/j1'), { status: 'done' }));
  await assertSucceeds(updateDoc(doc(as('alice'), 'maintJobs/j1'), { status: 'done', doneNotes: 'All good' }));
});

// ---- Concept2 connection
test('Concept2 tokens are never readable or writable from the browser', async () => {
  await assertFails(getDoc(doc(as('alice'), 'c2Tokens/alice')));
  await assertFails(setDoc(doc(as('alice'), 'c2Tokens/alice'), { access: 'x' }));
  await assertFails(getDoc(doc(as('carol'), 'c2Users/123')));
  await assertFails(setDoc(doc(as('alice'), 'c2Users/123'), { uid: 'alice' }));
});
test('members start a Concept2 sign-in only for themselves, and see only their own link', async () => {
  await assertSucceeds(setDoc(doc(as('alice'), 'c2States/s1'), { uid: 'alice', at: '2026-11-18T00:00:00Z' }));
  await assertFails(setDoc(doc(as('alice'), 'c2States/s2'), { uid: 'bob', at: '2026-11-18T00:00:00Z' }));
  await assertFails(getDoc(doc(as('alice'), 'c2States/s1')));
  await assertSucceeds(getDoc(doc(as('alice'), 'c2Links/alice')));
  await assertFails(getDoc(doc(as('bob'), 'c2Links/alice')));
  await assertSucceeds(getDoc(doc(as('carol'), 'c2Links/alice')));
  await assertFails(setDoc(doc(as('alice'), 'c2Links/alice'), { connected: true }));
});

// ---- open erg
test('members book open erg time only for themselves; others cannot cancel it', async () => {
  const oe = { memberId: 'm_alice', by: 'alice', date: '2026-11-20', start: '14:00', end: '15:00', erg: 3 };
  await assertSucceeds(setDoc(doc(as('alice'), 'openErg/o1'), oe));
  await assertFails(setDoc(doc(as('alice'), 'openErg/o2'), { ...oe, memberId: 'm_bob' }));
  await assertFails(setDoc(doc(as('alice'), 'openErg/o3'), { ...oe, erg: 25 }));
  await assertFails(setDoc(doc(as('stranger'), 'openErg/o4'), { ...oe, by: 'stranger' }));
  await assertSucceeds(getDoc(doc(as('bob'), 'openErg/o1')));
  await assertFails(deleteDoc(doc(as('bob'), 'openErg/o1')));
  await assertSucceeds(deleteDoc(doc(as('alice'), 'openErg/o1')));
});

// ---- erg waitlist
test('members join an erg waitlist only for themselves, in their own slot; admins can remove anyone', async () => {
  const w = { sessionId: 'masters-tue-erg', date: '2026-11-24', memberId: 'm_alice', group: 'Masters', by: 'alice', t: Date.now(), at: new Date().toISOString() };
  await assertSucceeds(setDoc(doc(as('alice'), 'waitlist/masters-tue-erg_20261124_m_alice'), w));
  await assertFails(setDoc(doc(as('alice'), 'waitlist/masters-tue-erg_20261124_m_bob'), { ...w, memberId: 'm_bob' }));
  await assertFails(setDoc(doc(as('alice'), 'waitlist/x_20261124_m_alice'), w));                       // id must match
  await assertFails(setDoc(doc(as('bob'), 'waitlist/masters-tue-erg_20261124_m_bob'), { ...w, memberId: 'm_bob', by: 'bob', t: 1 })); // can't jump the line
  await assertFails(setDoc(doc(as('stranger'), 'waitlist/masters-tue-erg_20261124_m_alice'), { ...w, by: 'stranger' }));
  await assertSucceeds(getDoc(doc(as('bob'), 'waitlist/masters-tue-erg_20261124_m_alice')));
  await assertFails(updateDoc(doc(as('alice'), 'waitlist/masters-tue-erg_20261124_m_alice'), { t: 1 }));
  await assertFails(deleteDoc(doc(as('bob'), 'waitlist/masters-tue-erg_20261124_m_alice')));
  await assertSucceeds(deleteDoc(doc(as('alice'), 'waitlist/masters-tue-erg_20261124_m_alice')));
  await assertSucceeds(setDoc(doc(as('alice'), 'waitlist/masters-tue-erg_20261124_m_alice'), w));
  await assertSucceeds(deleteDoc(doc(as('carol'), 'waitlist/masters-tue-erg_20261124_m_alice')));
});

// ---- no-show / late-cancel fees
test('only admins set fee rules; members read only their own fees; admins can only waive or re-apply', async () => {
  await assertSucceeds(setDoc(doc(as('carol'), 'feeRules/masters'), { enabled: true, noShowFee: 15, lateFee: 10, lateHours: 12, closeMin: 10 }));
  await assertFails(setDoc(doc(as('alice'), 'feeRules/masters'), { enabled: false }));
  await assertSucceeds(getDoc(doc(as('alice'), 'feeRules/masters')));
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'fees/noshow_s_20261123_m_alice'), { memberId: 'm_alice', type: 'noshow', amount: 15, status: 'charged' }));
  await assertSucceeds(getDoc(doc(as('alice'), 'fees/noshow_s_20261123_m_alice')));
  await assertFails(getDoc(doc(as('bob'), 'fees/noshow_s_20261123_m_alice')));
  await assertFails(updateDoc(doc(as('alice'), 'fees/noshow_s_20261123_m_alice'), { status: 'waived' }));
  await assertFails(setDoc(doc(as('carol'), 'fees/new'), { memberId: 'm_bob', amount: 99 }));
  await assertFails(updateDoc(doc(as('carol'), 'fees/noshow_s_20261123_m_alice'), { amount: 1 }));
  await assertSucceeds(updateDoc(doc(as('carol'), 'fees/noshow_s_20261123_m_alice'), { status: 'waived', waivedBy: 'carol', waivedAt: 'now' }));
  await assertSucceeds(setDoc(doc(as('carol'), 'feeReports/request'), { at: 'now', by: 'carol' }));
  await assertFails(setDoc(doc(as('alice'), 'feeReports/request'), { at: 'now' }));
  await assertFails(getDoc(doc(as('alice'), 'feeRuns/x')));
});

// ---- invitations
test('only admins create or read invitations', async () => {
  const inv = { memberId: 'm_bob', email: 'bob@example.com', status: 'pending', at: 'now', expiresAt: 'later' };
  await assertSucceeds(setDoc(doc(as('carol'), 'invites/abcdefghijklmnopqrstuvwxyz012345'), inv));
  await assertFails(setDoc(doc(as('carol'), 'invites/short'), inv));
  await assertFails(setDoc(doc(as('alice'), 'invites/zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz'), inv));
  await assertFails(getDoc(doc(as('alice'), 'invites/abcdefghijklmnopqrstuvwxyz012345')));
  await assertFails(getDoc(doc(as('stranger'), 'invites/abcdefghijklmnopqrstuvwxyz012345')));
  // a signed-in stranger may hand an invitation token to the server through their own pending claim
  await assertSucceeds(setDoc(doc(as('stranger'), 'claims/stranger'), { status: 'pending', type: 'invite', invite: 'abcdefghijklmnopqrstuvwxyz012345', at: 'now' }));
});

// ---- regattas
test('regattas are admins-only; everyone can see which boats are away', async () => {
  await assertSucceeds(setDoc(doc(as('carol'), 'regattas/r1'), { name: 'Head of the Lake', boatIds: ['b1'] }));
  await assertSucceeds(setDoc(doc(as('carol'), 'boatHolds/r1'), { boatIds: ['b1'], from: '2026-05-01', to: '2026-05-04' }));
  await assertFails(getDoc(doc(as('alice'), 'regattas/r1')));
  await assertFails(setDoc(doc(as('alice'), 'regattas/r2'), { name: 'x' }));
  await assertSucceeds(getDoc(doc(as('alice'), 'boatHolds/r1')));
  await assertFails(setDoc(doc(as('alice'), 'boatHolds/r1'), { boatIds: [] }));
});

test('the regatta committee role can plan regattas', async () => {
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'members/m_alice'), { displayName: 'Alice', linkedUser: 'alice', roles: ['rower', 'regatta'] }));
  await assertSucceeds(setDoc(doc(as('alice'), 'regattas/r3'), { name: 'Nicomekl', entries: [] }));
  await assertSucceeds(setDoc(doc(as('alice'), 'boatHolds/r3'), { boatIds: ['b1'], from: '2026-06-05', to: '2026-06-08' }));
  await assertFails(setDoc(doc(as('bob'), 'regattas/r4'), { name: 'x' }));
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'members/m_alice'), { displayName: 'Alice', linkedUser: 'alice' }));
});

// ---- developer feedback
test('feedback: members post their own, +1 only for themselves, edit only while new; admins set status', async () => {
  const f = { type: 'bug', title: 'Erg 14 not bookable', details: 'x', status: 'new', by: 'alice', votes: { alice: 'now' }, at: 'now' };
  await assertSucceeds(setDoc(doc(as('alice'), 'feedback/f1'), f));
  await assertFails(setDoc(doc(as('alice'), 'feedback/f2'), { ...f, by: 'bob' }));
  await assertFails(setDoc(doc(as('alice'), 'feedback/f3'), { ...f, status: 'done' }));
  await assertFails(setDoc(doc(as('alice'), 'feedback/f4'), { ...f, adminNote: 'hi' }));
  await assertSucceeds(getDoc(doc(as('bob'), 'feedback/f1')));
  await assertSucceeds(updateDoc(doc(as('bob'), 'feedback/f1'), { votes: { alice: 'now', bob: 'now' } }));
  await assertFails(updateDoc(doc(as('bob'), 'feedback/f1'), { votes: {} }));                     // can't remove someone else's
  await assertFails(updateDoc(doc(as('bob'), 'feedback/f1'), { title: 'hacked' }));
  await assertSucceeds(updateDoc(doc(as('alice'), 'feedback/f1'), { title: 'Erg 14 can’t be booked' }));
  await assertFails(updateDoc(doc(as('alice'), 'feedback/f1'), { status: 'done' }));
  await assertSucceeds(updateDoc(doc(as('carol'), 'feedback/f1'), { status: 'planned', adminNote: 'On it' }));
  await assertFails(updateDoc(doc(as('alice'), 'feedback/f1'), { title: 'again' }));              // no longer new
  await assertFails(deleteDoc(doc(as('alice'), 'feedback/f1')));
  await assertSucceeds(setDoc(doc(as('carol'), 'appSettings/features'), { feedback: false }));
  await assertFails(setDoc(doc(as('alice'), 'appSettings/features'), { feedback: true }));
  await assertSucceeds(getDoc(doc(as('alice'), 'appSettings/features')));
});

test('boat model photos: admins write, members read', async () => {
  const m = { make: 'Hudson', model: '', seats: 8, photo: 'https://x/p.jpg', credit: '' };
  await assertSucceeds(setDoc(doc(as('carol'), 'boatModels/hudson_any_8'), m));
  await assertFails(setDoc(doc(as('alice'), 'boatModels/fluid-design_any_2'), { ...m, make: 'Fluid Design', seats: 2 }));
  await assertSucceeds(getDoc(doc(as('alice'), 'boatModels/hudson_any_8')));
  await assertFails(deleteDoc(doc(as('alice'), 'boatModels/hudson_any_8')));
});

// ---- club challenges
test('challenges: coaches/admins build them, members only join or leave themselves', async () => {
  const c = { title: 'Erg to Hawaii', kind: 'team', metric: 'km', goal: 4330, start: '2026-12-01', end: '2027-01-31', participants: {} };
  await assertSucceeds(setDoc(doc(as('carol'), 'challenges/c1'), c));
  await assertFails(setDoc(doc(as('alice'), 'challenges/c2'), c));
  await assertSucceeds(getDoc(doc(as('alice'), 'challenges/c1')));
  await assertSucceeds(updateDoc(doc(as('alice'), 'challenges/c1'), { participants: { m_alice: 'now' } }));
  await assertFails(updateDoc(doc(as('alice'), 'challenges/c1'), { participants: { m_alice: 'now', m_bob: 'now' } }));
  await assertFails(updateDoc(doc(as('alice'), 'challenges/c1'), { goal: 1 }));
  await assertFails(deleteDoc(doc(as('alice'), 'challenges/c1')));
  await assertFails(getDoc(doc(as('stranger'), 'challenges/c1')));
});

// ---- regattas for members
test('members mark interest, sign up for shifts (self/group/sub) and ask to drive; only the committee approves drivers', async () => {
  await assertFails(setDoc(doc(as('alice'), 'regattaPublic/r1'), { name: 'x' }));
  await assertSucceeds(getDoc(doc(as('alice'), 'regattaPublic/r1')));
  await assertSucceeds(setDoc(doc(as('alice'), 'regattaInterest/r1_m_alice'), { regattaId: 'r1', memberId: 'm_alice', level: 'yes' }));
  await assertFails(setDoc(doc(as('alice'), 'regattaInterest/r1_m_bob'), { regattaId: 'r1', memberId: 'm_bob', level: 'yes' }));
  await assertSucceeds(setDoc(doc(as('alice'), 'shiftSignups/r1_s1_m_alice'), { regattaId: 'r1', shiftId: 's1', memberId: 'm_alice', by: 'alice', kind: 'self' }));
  await assertFails(setDoc(doc(as('alice'), 'shiftSignups/r1_s1_m_bob'), { regattaId: 'r1', shiftId: 's1', memberId: 'm_bob', by: 'alice', kind: 'self' }));
  await assertSucceeds(setDoc(doc(as('alice'), 'shiftSignups/r1_s2_m_bob'), { regattaId: 'r1', shiftId: 's2', memberId: 'm_bob', by: 'alice', kind: 'group' }));
  await assertSucceeds(deleteDoc(doc(as('bob'), 'shiftSignups/r1_s2_m_bob')));                       // bob can take himself off
  await assertSucceeds(setDoc(doc(as('alice'), 'driverApprovals/m_alice'), { status: 'pending' }));
  await assertFails(setDoc(doc(as('alice'), 'driverApprovals/m_alice'), { status: 'approved' }));
  await assertSucceeds(setDoc(doc(as('carol'), 'driverApprovals/m_alice'), { status: 'approved' }));
});

// ---- private equipment + dockmaster
test('members list their own private gear; dockmaster role can plan regattas and club regatta settings', async () => {
  await assertSucceeds(setDoc(doc(as('alice'), 'privateGear/g1'), { regattaId: 'r1', memberId: 'm_alice', by: 'alice', item: 'Single' }));
  await assertFails(setDoc(doc(as('alice'), 'privateGear/g2'), { regattaId: 'r1', memberId: 'm_bob', by: 'alice', item: 'x' }));
  await assertFails(deleteDoc(doc(as('bob'), 'privateGear/g1')));
  await assertFails(setDoc(doc(as('alice'), 'appSettings/regatta'), { mixedRule: 'any' }));
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'members/m_alice'), { displayName: 'Alice', linkedUser: 'alice', roles: ['dockmaster'] }));
  await assertSucceeds(setDoc(doc(as('alice'), 'appSettings/regatta'), { mixedRule: 'any' }));
  await assertFails(setDoc(doc(as('alice'), 'appSettings/features'), { feedback: false }));
  await assertSucceeds(setDoc(doc(as('alice'), 'regattas/r5'), { name: 'x' }));
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'members/m_alice'), { displayName: 'Alice', linkedUser: 'alice' }));
});

// ---- registrations gate booking
test('members can only book dates their registration covers; admins manage registrations', async () => {
  const seed = (d) => env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'members/m_alice'), { displayName: 'Alice', linkedUser: 'alice', ...d }));
  const bk = (date) => ({ sessionId: 's', date, crew: ['m_alice'], createdBy: 'alice', captain: 'm_alice' });
  await seed({ bookableFrom: '2026-10-01', bookableUntil: '2027-09-30' });
  await assertSucceeds(setDoc(doc(as('alice'), 'bookings/rg1'), bk('2026-12-01')));
  await assertFails(setDoc(doc(as('alice'), 'bookings/rg2'), bk('2027-10-05')));
  await assertFails(setDoc(doc(as('alice'), 'openErg/rg3'), { memberId: 'm_alice', by: 'alice', date: '2027-10-05', start: '07:00', end: '08:00', erg: 2 }));
  await seed({ bookableFrom: '', bookableUntil: '' });                       // not registered
  await assertFails(setDoc(doc(as('alice'), 'bookings/rg4'), bk('2026-12-01')));
  await assertSucceeds(setDoc(doc(as('carol'), 'registrations/m_alice_2026-27_Masters'), { memberId: 'm_alice', program: 'Masters', season: '2026/27', start: '2026-10-01', end: '2027-09-30' }));
  await assertSucceeds(getDoc(doc(as('alice'), 'registrations/m_alice_2026-27_Masters')));
  await assertFails(getDoc(doc(as('bob'), 'registrations/m_alice_2026-27_Masters')));
  await assertFails(setDoc(doc(as('alice'), 'registrations/x'), { memberId: 'm_alice' }));
  await seed({});                                                             // back to "not processed yet"
});

// ---- member emails log
test('only admins can see the email log; nobody can write it from the browser', async () => {
  await assertSucceeds(getDoc(doc(as('carol'), 'mailLog/welcome_x')));
  await assertFails(getDoc(doc(as('alice'), 'mailLog/welcome_x')));
  await assertFails(setDoc(doc(as('carol'), 'mailLog/welcome_x'), { to: 'a@b.ca' }));
});

// ---- coxswain availability
test('members set only their own cox availability; admins can set anyone\'s', async () => {
  const av = { offered: true, weekly: { s1: true }, dates: { s1_20261122: 'no' } };
  await assertSucceeds(setDoc(doc(as('alice'), 'coxAvail/m_alice'), av));
  await assertFails(setDoc(doc(as('alice'), 'coxAvail/m_bob'), av));
  await assertSucceeds(setDoc(doc(as('carol'), 'coxAvail/m_bob'), av));
  await assertSucceeds(getDoc(doc(as('bob'), 'coxAvail/m_alice')));
  await assertFails(getDoc(doc(as('stranger'), 'coxAvail/m_alice')));
});

// ---- class cancellation by coaches
test('coaches can cancel and reinstate a date; members cannot; coaches cannot change other settings', async () => {
  const c = { sessionId: 's1', date: '2026-11-22', cancelled: true, reasonCode: 'wind', reason: 'Wind', cancelNotes: 'Gusts', notify: true };
  await assertSucceeds(setDoc(doc(as('dan'), 'occurrences/s1_20261122'), c));
  await assertSucceeds(updateDoc(doc(as('dan'), 'occurrences/s1_20261122'), { cancelled: false, notifyReinstate: true }));
  await assertFails(updateDoc(doc(as('dan'), 'occurrences/s1_20261122'), { capacity: 2 }));
  await assertFails(setDoc(doc(as('dan'), 'occurrences/s1_20261123'), { ...c, coach: 'Me' }));
  await assertFails(setDoc(doc(as('bob'), 'occurrences/s1_20261124'), c));
  await assertSucceeds(setDoc(doc(as('carol'), 'occurrences/s1_20261125'), { ...c, capacity: 3 }));
});

test('Slack: members ask for their own test; only admins check the connection; links are server-written', async () => {
  await assertSucceeds(setDoc(doc(as('alice'), 'slackJobs/j1'), { kind: 'test', by: 'alice', at: 'now' }));
  await assertFails(setDoc(doc(as('alice'), 'slackJobs/j2'), { kind: 'test', by: 'bob', at: 'now' }));
  await assertFails(setDoc(doc(as('alice'), 'slackJobs/j3'), { kind: 'status', by: 'alice', at: 'now' }));
  await assertSucceeds(setDoc(doc(as('carol'), 'slackJobs/j4'), { kind: 'status', by: 'carol', at: 'now' }));
  await assertSucceeds(getDoc(doc(as('alice'), 'slackJobs/j1')));
  await assertFails(getDoc(doc(as('alice'), 'slackJobs/j4')));
  await assertFails(setDoc(doc(as('alice'), 'slackLinks/alice'), { slackId: 'U1', status: 'ok' }));
  await assertSucceeds(getDoc(doc(as('alice'), 'slackLinks/alice')));
  await assertFails(getDoc(doc(as('alice'), 'slackLinks/bob')));
  await assertSucceeds(getDoc(doc(as('alice'), 'slackStatus/state')));
  await assertFails(setDoc(doc(as('carol'), 'slackStatus/state'), { ok: true }));
  await assertSucceeds(setDoc(doc(as('alice'), 'memberPrefs/alice'), { notify: 'slack' }, { merge: true }));
});

test('View as: only admins write the log, in their own name, and it can’t be edited', async () => {
  await assertSucceeds(setDoc(doc(as('carol'), 'viewAsLog/v1'), { by: 'carol', memberId: 'm_alice', name: 'Alice', at: 'now' }));
  await assertFails(setDoc(doc(as('carol'), 'viewAsLog/v2'), { by: 'dave', memberId: 'm_alice', name: 'Alice', at: 'now' }));
  await assertFails(setDoc(doc(as('alice'), 'viewAsLog/v3'), { by: 'alice', memberId: 'm_bob', name: 'Bob', at: 'now' }));
  await assertFails(updateDoc(doc(as('carol'), 'viewAsLog/v1'), { name: 'x' }));
  await assertFails(deleteDoc(doc(as('carol'), 'viewAsLog/v1')));
  await assertFails(getDoc(doc(as('alice'), 'viewAsLog/v1')));
});

test('coaches change bookings only in the programs they coach', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'sessions/s1'), { programId: 'masters', weekday: 5 });
    await setDoc(doc(db, 'sessions/s2'), { programId: 'novice', weekday: 5 });
    await setDoc(doc(db, 'members/m_dan'), { displayName: 'Dan (coach)', linkedUser: 'dan', roles: ['rower', 'coach'], coachPrograms: ['masters'] });
    await setDoc(doc(db, 'bookings/n1'), booking({ sessionId: 's2' }));
  });
  await assertSucceeds(updateDoc(doc(as('dan'), 'bookings/k1'), { crew: ['m_alice', 'm_bob'], boatId: 'b9', open: false }));
  await assertFails(updateDoc(doc(as('dan'), 'bookings/k1'), { sessionId: 's2' }));            // can't move it to another program
  await assertSucceeds(setDoc(doc(as('dan'), 'bookings/new1'), booking({ createdBy: 'dan' })));  // book for members (not himself)
  await assertSucceeds(deleteDoc(doc(as('dan'), 'bookings/closed')));
  await assertFails(updateDoc(doc(as('dan'), 'bookings/n1'), { boatId: 'b9' }));               // Novice: not his program
  await assertFails(deleteDoc(doc(as('dan'), 'bookings/n1')));
  await assertFails(setDoc(doc(as('dan'), 'bookings/new2'), booking({ sessionId: 's2', createdBy: 'dan' })));
  await assertFails(updateDoc(doc(as('bob'), 'bookings/k1'), { boatId: 'b7' }));               // a member who isn't the booker
});

test('maintenance teams: crew mark their own rounds; coaches for program boats; parts go to inventory', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'maintTeams/t1'), { season: '2026/27', label: '2x Atlanta', boatIds: ['b1'], crew: ['m_alice'] });
    await setDoc(doc(db, 'maintTeams/t2'), { season: '2026/27', label: '8+ Metras', boatIds: ['b2'], crew: [], programOwned: true, program: 'Novice' });
    await setDoc(doc(db, 'members/m_dan'), { displayName: 'Dan (coach)', linkedUser: 'dan', roles: ['rower', 'coach'] });
    await setDoc(doc(db, 'members/m_bob'), { displayName: 'Bob', linkedUser: 'bob', roles: ['rower', 'inventory'] });
  });
  const rec = (by, teamId = 't1', round = 'r1') => ({ teamId, round, date: '2026-11-28', by, memberIds: [], notes: '' });
  await assertSucceeds(setDoc(doc(as('alice'), 'maintDone/t1_r1'), rec('alice')));
  await assertFails(setDoc(doc(as('alice'), 'maintDone/t1_r2'), rec('alice', 't1', 'r3')));     // id must match team + round
  await assertFails(setDoc(doc(as('bob'), 'maintDone/t1_r2'), rec('bob', 't1', 'r2')));         // not on the team
  await assertSucceeds(setDoc(doc(as('dan'), 'maintDone/t2_r1'), rec('dan', 't2')));            // coach, program boats
  await assertFails(setDoc(doc(as('dan'), 'maintDone/t1_r2'), rec('dan', 't1', 'r2')));
  await assertSucceeds(setDoc(doc(as('carol'), 'maintDone/t1_r2'), rec('carol', 't1', 'r2'))); // admin
  await assertFails(setDoc(doc(as('alice'), 'maintTeams/t3'), { label: 'x' }));
  await assertFails(deleteDoc(doc(as('bob'), 'maintDone/t1_r1')));
  await assertSucceeds(deleteDoc(doc(as('alice'), 'maintDone/t1_r1')));
  const pr = { by: 'alice', memberId: 'm_alice', boatId: 'b1', item: 'Footstretcher bolt', qty: 2, urgency: 'soon', notes: '', status: 'open', at: 'now' };
  await assertSucceeds(setDoc(doc(as('alice'), 'partsRequests/p1'), pr));
  await assertFails(setDoc(doc(as('alice'), 'partsRequests/p2'), { ...pr, memberId: 'm_bob' }));
  await assertSucceeds(getDoc(doc(as('bob'), 'partsRequests/p1')));                             // inventory team reads
  await assertSucceeds(updateDoc(doc(as('bob'), 'partsRequests/p1'), { status: 'ordered' }));
  await assertFails(updateDoc(doc(as('alice'), 'partsRequests/p1'), { status: 'done' }));
  await assertFails(getDoc(doc(as('dan'), 'partsRequests/p1')));
});

test('maintenance sign-ups: join while open and with room, leave any time, only yourself', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'appSettings/maintenance'), { season: '2026/27', rounds: [], signupOpen: true });
    await setDoc(doc(db, 'maintTeams/t1'), { season: '2026/27', label: '2x Atlanta', crew: ['m_bob'], spots: 2 });
    await setDoc(doc(db, 'maintTeams/t2'), { season: '2026/27', label: '8+ Metras', crew: [], spots: 0, programOwned: true });
    await setDoc(doc(db, 'maintTeams/t3'), { season: '2026/27', label: '1x Lions', crew: ['m_bob', 'm_dan'], spots: 2 });
  });
  await assertFails(updateDoc(doc(as('alice'), 'maintTeams/t1'), { crew: ['m_alice'] }));               // can't drop Bob
  await assertFails(updateDoc(doc(as('alice'), 'maintTeams/t1'), { crew: ['m_bob', 'm_alice'], spots: 9 })); // can't change spots
  await assertSucceeds(updateDoc(doc(as('alice'), 'maintTeams/t1'), { crew: ['m_bob', 'm_alice'] }));
  await assertSucceeds(updateDoc(doc(as('alice'), 'maintTeams/t1'), { crew: ['m_bob'] }));               // leave
  await assertFails(updateDoc(doc(as('alice'), 'maintTeams/t3'), { crew: ['m_bob', 'm_dan', 'm_alice'] })); // full
  await assertFails(updateDoc(doc(as('alice'), 'maintTeams/t2'), { crew: ['m_alice'] }));               // program boats
  await assertSucceeds(updateDoc(doc(as('bob'), 'maintTeams/t3'), { crew: ['m_dan'] }));                  // leave a full team
  await env.withSecurityRulesDisabled(async ctx => { await updateDoc(doc(ctx.firestore(), 'appSettings/maintenance'), { signupOpen: false }); });
  await assertFails(updateDoc(doc(as('alice'), 'maintTeams/t1'), { crew: ['m_bob', 'm_alice'] }));       // sign-ups closed
  await assertSucceeds(updateDoc(doc(as('carol'), 'maintTeams/t1'), { crew: ['m_bob', 'm_alice'] }));     // admin assigns
});

test('erg session types: admins and the program\'s coaches edit, members only read', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'members/m_dan'), { displayName: 'Dan (coach)', linkedUser: 'dan', roles: ['rower', 'coach'], coachPrograms: ['masters'] });
  });
  const t = { days: { 0: 'Race Pieces', 1: 'Steady State' }, updatedAt: 'now', by: 'x' };
  await assertSucceeds(getDoc(doc(as('alice'), 'sessionTypes/masters')));
  await assertFails(setDoc(doc(as('alice'), 'sessionTypes/masters'), t));                       // a member
  await assertSucceeds(setDoc(doc(as('dan'), 'sessionTypes/masters'), t));                      // coach of Masters
  await assertFails(setDoc(doc(as('dan'), 'sessionTypes/novice'), t));                           // not his program
  await assertFails(setDoc(doc(as('dan'), 'sessionTypes/masters'), { ...t, extra: 1 }));
  await assertSucceeds(setDoc(doc(as('carol'), 'sessionTypes/novice'), t));                      // admin
});

test('weekly workouts: everyone reads, admins and the program\'s coaches post', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'members/m_dan'), { displayName: 'Dan (coach)', linkedUser: 'dan', roles: ['rower', 'coach'], coachPrograms: ['masters'] });
  });
  const w = { programId: 'masters', week: '2026-12-07', title: 'Base', body: 'x', by: 'dan' };
  await assertSucceeds(setDoc(doc(as('dan'), 'weeklyWorkouts/masters_2026-12-07'), w));
  await assertFails(setDoc(doc(as('dan'), 'weeklyWorkouts/novice_2026-12-07'), { ...w, programId: 'novice' }));
  await assertFails(setDoc(doc(as('alice'), 'weeklyWorkouts/masters_2026-12-14'), w));
  await assertSucceeds(getDoc(doc(as('alice'), 'weeklyWorkouts/masters_2026-12-07')));
  await assertSucceeds(setDoc(doc(as('carol'), 'weeklyWorkouts/novice_2026-12-07'), { ...w, programId: 'novice' }));
});

test('coach feedback is private to the people it is about, coaches and admins', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'members/m_dan'), { displayName: 'Dan (coach)', linkedUser: 'dan', roles: ['rower', 'coach'], coachPrograms: ['masters'] });
    await setDoc(doc(db, 'coachNotes/n1'), { kind: 'crew', memberIds: ['m_alice'], text: 'Good catch timing', by: 'dan' });
    await setDoc(doc(db, 'coachNotes/n2'), { kind: 'result', memberIds: ['m_bob'], text: 'Pace the middle 1000', by: 'dan' });
  });
  const A = as('alice'), D = as('dan'), C = as('carol');   // one connection per person for the whole test
  await assertSucceeds(getDoc(doc(A, 'coachNotes/n1')));                 // about her
  await assertFails(getDoc(doc(A, 'coachNotes/n2')));                    // about someone else
  await assertSucceeds(getDocs(query(collection(A, 'coachNotes'), where('memberIds', 'array-contains', 'm_alice'))));
  await assertFails(getDocs(collection(A, 'coachNotes')));               // can't list everything
  await assertSucceeds(getDoc(doc(D, 'coachNotes/n2')));                   // coach
  await assertSucceeds(getDoc(doc(C, 'coachNotes/n2')));                 // admin
  await assertFails(addDoc(collection(A, 'coachNotes'), { memberIds: ['m_bob'], text: 'x', by: 'alice' })); // members can't post
  await assertSucceeds(addDoc(collection(D, 'coachNotes'), { memberIds: ['m_alice'], text: 'x', by: 'dan' }));
  await assertFails(addDoc(collection(D, 'coachNotes'), { memberIds: ['m_alice'], text: 'x', by: 'someoneelse' }));
});

test('coach schedule: coaches add/remove only themselves (one date or every week), ask for subs and take them', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'members/m_dan'), { displayName: 'Dan (coach)', linkedUser: 'dan', roles: ['rower', 'coach'], coachPrograms: ['masters'] });
    await setDoc(doc(db, 'members/m_bob'), { displayName: 'Bob (coach)', linkedUser: 'bob', roles: ['rower', 'coach'], coachPrograms: ['masters'] });
    await setDoc(doc(db, 'coachSlots/s2_20261208'), { sessionId: 's2', date: '2026-12-08', programId: 'masters', coaches: ['m_bob'] });
    await setDoc(doc(db, 'sessions/s5'), { programId: 'masters', weekday: 1, coachIds: ['m_bob'] });
    await setDoc(doc(db, 'sessions/s6'), { programId: 'masters', weekday: 2, coachId: 'm_bob' });      // older single-coach data
  });
  const D = as('dan'), B = as('bob'), A = as('alice'), C = as('carol');
  const slot = (sid, cs) => ({ sessionId: sid, date: '2026-12-08', programId: 'masters', coaches: cs, by: 'x', updatedAt: 'now' });
  await assertSucceeds(setDoc(doc(D, 'coachSlots/s1_20261208'), slot('s1', ['m_dan'])));             // sign up for an empty session
  await assertSucceeds(setDoc(doc(B, 'coachSlots/s1_20261208'), slot('s1', ['m_dan', 'm_bob'])));    // a second coach joins
  await assertFails(setDoc(doc(B, 'coachSlots/s1_20261208'), slot('s1', ['m_bob'])));                // …but can't remove Dan
  await assertSucceeds(setDoc(doc(D, 'coachSlots/s1_20261208'), slot('s1', ['m_bob'])));             // Dan steps down
  await assertFails(setDoc(doc(D, 'coachSlots/s9_20261208'), { ...slot('s9', ['m_dan']), programId: 'novice' }));   // not his program
  await assertFails(setDoc(doc(A, 'coachSlots/s3_20261208'), slot('s3', ['m_alice'])));             // members can't
  await assertSucceeds(getDoc(doc(A, 'coachSlots/s1_20261208')));                                   // …but can see who's coaching
  await assertSucceeds(setDoc(doc(C, 'coachSlots/s1_20261208'), slot('s1', ['m_alice'])));           // admin assigns anyone
  // defaults: Bob coaches s5 every week – Dan can join a date, can't drop Bob; Bob can step down for one date
  await assertFails(setDoc(doc(D, 'coachSlots/s5_20261208'), slot('s5', ['m_dan'])));
  await assertSucceeds(setDoc(doc(D, 'coachSlots/s5_20261208'), slot('s5', ['m_bob', 'm_dan'])));
  await assertSucceeds(setDoc(doc(B, 'coachSlots/s6_20261208'), { ...slot('s6', []), date: '2026-12-09' }));
  // every week: a coach adds/removes only themselves on the session (with an optional end date)
  await assertSucceeds(updateDoc(doc(D, 'sessions/s5'), { coachIds: ['m_bob', 'm_dan'], coachUntil: { m_dan: '2027-03-31' }, updatedAt: 'now' }));
  await assertFails(updateDoc(doc(D, 'sessions/s5'), { coachIds: ['m_dan'], updatedAt: 'now' }));                   // can't drop Bob
  await assertFails(updateDoc(doc(D, 'sessions/s5'), { coachUntil: { m_dan: '2027-03-31', m_bob: '2026-12-31' } })); // can't end Bob's
  await assertFails(updateDoc(doc(D, 'sessions/s5'), { title: 'Mine now' }));
  await assertFails(updateDoc(doc(A, 'sessions/s5'), { coachIds: ['m_bob', 'm_alice'] }));
  await assertSucceeds(setDoc(doc(D, 'coachAvail/m_dan'), { dates: { s1_20261208: 'no' }, away: [] }));
  await assertFails(setDoc(doc(D, 'coachAvail/m_bob'), { dates: {}, away: [] }));
  await assertFails(getDoc(doc(A, 'coachAvail/m_dan')));                                            // members can't see availability
  // Bob holds s2 and asks for a sub; Dan takes it
  const req = { slotId: 's2_20261208', sessionId: 's2', date: '2026-12-08', programId: 'masters', from: 'm_bob', to: 'any', status: 'open' };
  await assertFails(setDoc(doc(D, 'subRequests/r0'), { ...req, from: 'm_dan' }));                   // Dan doesn't hold s2
  await assertSucceeds(setDoc(doc(B, 'subRequests/r1'), req));
  await assertFails(updateDoc(doc(B, 'subRequests/r1'), { status: 'accepted', takenBy: 'm_bob' }));   // can't take your own
  await assertSucceeds(updateDoc(doc(D, 'subRequests/r1'), { status: 'accepted', takenBy: 'm_dan', takenAt: 'now' }));
  await assertFails(getDocs(collection(A, 'subRequests')));
  await assertSucceeds(setDoc(doc(B, 'subRequests/r5'), { ...req, slotId: 's6_20261216', sessionId: 's6', date: '2026-12-16' }));   // default coach (older data)
});

test('safety fleet: coaches and approved PCOC holders add/remove only themselves as safety drivers', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'members/m_dan'), { displayName: 'Dan (coach)', linkedUser: 'dan', roles: ['rower', 'coach'], coachPrograms: ['masters'] });
    await setDoc(doc(db, 'members/m_alice'), { displayName: 'Alice', linkedUser: 'alice', pcoc: true });
    await setDoc(doc(db, 'accounts/frank'), { memberId: 'm_frank' });
    await setDoc(doc(db, 'members/m_frank'), { displayName: 'Frank', linkedUser: 'frank' });
    await setDoc(doc(db, 'sessions/sw'), { programId: 'novice', weekday: 5, type: 'water', coachIds: ['m_bob'], safetyIds: ['m_eve'] });
  });
  const D = as('dan'), A = as('alice'), C = as('carol');
  const base = { sessionId: 'sw', date: '2026-12-19', programId: 'novice', by: 'x', updatedAt: 'now' };
  await assertSucceeds(setDoc(doc(A, 'coachSlots/sw_20261219'), { ...base, safety: ['m_eve', 'm_alice'] }));      // PCOC holder joins
  await assertFails(setDoc(doc(A, 'coachSlots/sw_20261219'), { ...base, safety: ['m_alice'] }));                  // can't drop Eve
  await assertFails(setDoc(doc(A, 'coachSlots/sw_20261219'), { ...base, safety: ['m_eve', 'm_alice'], coaches: ['m_alice'] }));   // not a coach
  await assertFails(setDoc(doc(A, 'coachSlots/sw_20261219'), { ...base }));                                        // can't drop the list
  await assertSucceeds(setDoc(doc(D, 'coachSlots/sw_20261219'), { ...base, safety: ['m_eve', 'm_alice', 'm_dan'] }));   // any coach can drive safety
  await assertFails(setDoc(doc(D, 'coachSlots/sw_20261219'), { ...base, safety: ['m_eve', 'm_alice', 'm_dan'], coaches: ['m_bob', 'm_dan'] }));   // not his program
  await assertSucceeds(setDoc(doc(A, 'coachSlots/sw_20261219'), { ...base, safety: ['m_eve', 'm_dan'] }));        // Alice steps off
  await assertFails(setDoc(doc(as('frank'), 'coachSlots/sw_20261226'), { ...base, date: '2026-12-26', safety: ['m_eve', 'm_frank'] }));   // no PCOC
  await assertFails(updateDoc(doc(D, 'sessions/sw'), { safetyIds: ['m_eve', 'm_dan'] }));                         // usual safety drivers: admins
  await assertSucceeds(updateDoc(doc(C, 'sessions/sw'), { safetyIds: ['m_eve', 'm_dan'] }));
});
