import test from 'node:test';
import assert from 'node:assert/strict';
import { route, slackText, lookupByEmail, dm, slackErrorText } from '../functions/slack.js';

const people = [
  { email: 'S@x.com', notify: 'slack', slackId: 'U1' },
  { email: 'b@x.com', notify: 'both', slackId: 'U2' },
  { email: 'e@x.com', notify: 'email', slackId: 'U3' },
  { email: 'n@x.com', notify: 'slack' },               // not found in Slack
];
test('no Slack set up: everyone by email', () => {
  const r = route(['s@x.com', 'b@x.com', 'z@x.com'], people, { configured: false });
  assert.deepEqual(r, { email: ['s@x.com', 'b@x.com', 'z@x.com'], slack: [] });
});
test('routes by each member’s choice, case-insensitive', () => {
  const r = route(['s@x.com', 'b@x.com', 'e@x.com', 'n@x.com', 'z@x.com'], people, { configured: true });
  assert.deepEqual(r.slack.map(x => x.slackId), ['U1', 'U2']);
  assert.deepEqual(r.email, ['b@x.com', 'e@x.com', 'n@x.com', 'z@x.com']);
});
test('calendar invites still go by email to Slack-only members', () => {
  const r = route(['s@x.com'], people, { configured: true, keepEmail: true });
  assert.deepEqual(r, { email: ['s@x.com'], slack: [{ email: 's@x.com', slackId: 'U1' }] });
});
test('slack text: bold subject, links wrapped, length capped', () => {
  const t = slackText({ subject: 'Class *cancelled*', text: 'See https://a.b/c?d=1\n\n\n\nThanks <3' });
  assert.equal(t, '*Class cancelled*\nSee <https://a.b/c?d=1>\n\nThanks ‹3');
  assert.ok(slackText({ subject: 's', text: 'x'.repeat(5000) }).length <= 3500);
  assert.equal(slackText({ slack: 'custom' }), 'custom');
});
test('Slack API calls carry the token and the right method', async () => {
  const calls = [];
  const fetchFn = async (url, o) => { calls.push([url, o]); return { json: async () => ({ ok: true, user: { id: 'U9' } }) }; };
  const u = await lookupByEmail('a+b@x.com', { token: 'xoxb-1', fetchFn });
  assert.equal(u.user.id, 'U9');
  assert.match(calls[0][0], /users\.lookupByEmail\?email=a%2Bb%40x\.com$/);
  assert.equal(calls[0][1].headers.Authorization, 'Bearer xoxb-1');
  await dm('U9', 'hi', { token: 'xoxb-1', fetchFn });
  assert.match(calls[1][0], /chat\.postMessage$/);
  assert.deepEqual(JSON.parse(calls[1][1].body).channel, 'U9');
  assert.deepEqual(await dm('U9', 'hi', { token: null, fetchFn }), { ok: false, error: 'not_configured' });
  assert.match(slackErrorText('users_not_found'), /same email/);
});
