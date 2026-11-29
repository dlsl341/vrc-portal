import test from 'node:test';
import assert from 'node:assert/strict';
import { roundStatus, remindersDue, addDays, daysBetween } from '../functions/maintenance.js';

test('round status by date', () => {
  assert.equal(roundStatus('2027-01-03', { date: '2026-11-28' }, '2027-02-01'), 'done');
  assert.equal(roundStatus('2027-01-03', null, '2027-01-04'), 'overdue');
  assert.equal(roundStatus('2027-01-03', null, '2026-12-20'), 'soon');
  assert.equal(roundStatus('2027-01-03', null, '2026-12-01'), 'upcoming');
  assert.equal(daysBetween('2026-12-31', '2027-01-03'), 3);
  assert.equal(addDays('2027-01-03', -7), '2026-12-27');
});

test('reminders a week before and 3 days late, only for teams not done', () => {
  const rounds = [{ id: 'r1', due: '2027-01-03' }, { id: 'r2', due: '2027-02-21' }];
  const teams = [{ id: 'a' }, { id: 'b' }];
  const done = new Set(['a_r1']);
  assert.deepEqual(remindersDue(rounds, teams, done, '2026-12-27'), [{ teamId: 'b', roundId: 'r1', kind: 'pre' }]);
  assert.deepEqual(remindersDue(rounds, teams, done, '2027-01-06'), [{ teamId: 'b', roundId: 'r1', kind: 'late' }]);
  assert.deepEqual(remindersDue(rounds, teams, done, '2027-01-05'), []);
  assert.equal(remindersDue(rounds, teams, new Set(), '2027-02-14').length, 2);
});
