// Slack direct messages for the VRC Rowing Portal.
// Members choose on My profile how the portal reaches them: email (default), Slack, or both.
// The club installs one Slack app; its bot token (xoxb-…) is the GitHub secret SLACK_BOT_TOKEN,
// written to functions/.env at deploy. No token = Slack is simply skipped and everyone gets email.
// We find a member in Slack by the email address they use for the portal (users.lookupByEmail),
// then send them a direct message from the app (chat.postMessage to their user id).
// Scopes the app needs: chat:write, im:write, users:read, users:read.email.

export const NOTIFY = ['email', 'slack', 'both'];
export const slackToken = () => (process.env.SLACK_BOT_TOKEN || '').trim() || null;

// Plain Slack text from an email message {subject, text, slack?}. Slack "mrkdwn": *bold*, <url|label>.
export function slackText(msg) {
  if (msg.slack) return String(msg.slack).slice(0, 3500);
  const body = String(msg.text || '')
    .replace(/\r/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[<>]/g, c => (c === '<' ? '‹' : '›'))       // keep Slack from reading stray <…> as links
    .replace(/(https?:\/\/[^\s‹›]+)/g, '<$1>')
    .trim();
  const t = `*${String(msg.subject || 'VRC Rowers portal').replace(/\*/g, '')}*\n${body}`;
  return t.length > 3500 ? t.slice(0, 3480) + '\n…' : t;
}

// Who gets what. people = [{email, notify, slackId}] for the recipients we know about.
// Returns {email: [addresses still to email], slack: [{email, slackId}]}.
// - Slack not set up, or nobody chose Slack → everyone by email (unchanged behaviour).
// - 'slack' members get Slack only – unless the message carries a calendar invite or attachment,
//   which Slack can't deliver, so they also get the email.
// - 'both' get both. Anyone we can't find in Slack (no slackId) falls back to email.
export function route(emails, people, { configured, keepEmail = false } = {}) {
  const byEmail = new Map((people || []).map(p => [String(p.email || '').toLowerCase(), p]));
  const out = { email: [], slack: [] };
  for (const e of emails || []) {
    const p = byEmail.get(String(e).toLowerCase());
    const pref = p && NOTIFY.includes(p.notify) ? p.notify : 'email';
    const canSlack = configured && pref !== 'email' && p && p.slackId;
    if (canSlack) out.slack.push({ email: e, slackId: p.slackId });
    if (!canSlack || pref === 'both' || keepEmail) out.email.push(e);
  }
  return out;
}

// --- Slack Web API (fetch is injectable for tests) ---
export async function slackApi(method, params, { token = slackToken(), fetchFn = fetch } = {}) {
  if (!token) return { ok: false, error: 'not_configured' };
  const r = await fetchFn('https://slack.com/api/' + method, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(params || {}),
  });
  try { return await r.json(); } catch (e) { return { ok: false, error: 'bad_response_' + r.status }; }
}
// users.lookupByEmail is a GET-style method: it wants form/query parameters, not JSON
export async function lookupByEmail(email, { token = slackToken(), fetchFn = fetch } = {}) {
  if (!token) return { ok: false, error: 'not_configured' };
  const r = await fetchFn('https://slack.com/api/users.lookupByEmail?email=' + encodeURIComponent(email), {
    headers: { Authorization: 'Bearer ' + token },
  });
  try { return await r.json(); } catch (e) { return { ok: false, error: 'bad_response_' + r.status }; }
}
export const dm = (slackId, text, opts) => slackApi('chat.postMessage', { channel: slackId, text, unfurl_links: false, unfurl_media: false }, opts);

// Plain-language reasons for the profile / Admin page
export function slackErrorText(code) {
  return ({
    not_configured: 'Slack isn’t connected to the portal yet.',
    users_not_found: 'No one in the club Slack uses this email address. Use the same email in Slack and the portal, then try again.',
    invalid_auth: 'The club’s Slack token isn’t valid any more – an admin needs to update it.',
    token_revoked: 'The club’s Slack app was removed – an admin needs to reinstall it.',
    account_inactive: 'The club’s Slack app was deactivated – an admin needs to reinstall it.',
    missing_scope: 'The Slack app is missing a permission (it needs chat:write, im:write, users:read, users:read.email).',
    ratelimited: 'Slack is busy – try again in a minute.',
  })[code] || ('Slack said: ' + code);
}
