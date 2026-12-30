// Concept2 Logbook connection for the VRC Rowing Portal.
// One HTTPS function, reached through Firebase Hosting at /c2/* (see firebase.json):
//   /c2/callback   – Concept2 sends the member back here after they approve; we swap the code for tokens
//   /c2/webhook    – Concept2 posts here when a connected member's result is added, updated or deleted
//   /c2/sync       – the portal asks to import a member's recent results (POST, Firebase ID token)
//   /c2/disconnect – the member disconnects (POST, Firebase ID token)
// Tokens live in c2Tokens/{uid} and c2Users/{c2UserId}: the security rules let no browser read them.
// We only ever READ from Concept2 (scopes user:read,results:read).
import { onRequest } from 'firebase-functions/v2/https';
import { onDocumentCreated, onDocumentUpdated, onDocumentWritten, onDocumentWrittenWithAuthContext } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import nodemailer from 'nodemailer';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { mapResult, parseWebhook } from './c2map.js';
import { describeChange, LOGGED } from './changelog.js';
import { welcomeEmail, declinedEmail, issueEmail, cancelEmail, claimAdminEmail, waitlistEmail, feeEmail, feeWaivedEmail, feeReportEmail, inviteEmail, boatAwayEmail, regEndedEmail, shiftEmail, deadlineEmail, shiftReminderEmail, bookingChangedEmail, calInviteEmail, weeklyWorkoutEmail, coachNoteEmail, maintReminderEmail, partsEmail, smtpSettings, validEmail, coachSubAskEmail, coachSubTakenEmail, coachDigestEmail, coachReminderEmail, boatOutEmail } from './mail.js';
import { altBoats, isOut } from './boatalt.js';
import { shiftIcs, shiftChanges, SHIFT_KINDS } from './ics.js';
import { slotNumber, sessionTypeOf, eventTitle, eventDescription, calTargets } from './calsync.js';
import { scheduleIssues, needsReminder, weekStart as csWeekStart, addDays as csAddDays, slotList, defaultCoaches, subHandOver, awayRemovals, coverIssues } from './coachsched.js';
import { summarize, effectiveEnd } from './membership.js';
import { ruleOf, lateCancel, noShows, resolveLate, weekOf, weeklyReport, bcToday, addDays, dow, startMs, closeMs } from './fees.js';
import { remindersDue } from './maintenance.js';
import { route, slackText, slackToken, slackApi, lookupByEmail, dm, slackErrorText } from './slack.js';
import { ergGroupsText, parseErgGroups, pickPromotion, bcTime, brokenErgSet, movesOffBroken, openErgMoves } from './waitlist.js';

initializeApp();
const db = getFirestore();
const C2 = 'https://log.concept2.com';
const SITE = 'https://vrc-rower-s-portal.web.app';
const REDIRECT = SITE + '/c2/callback';
const SCOPE = 'user:read,results:read';
const CLIENT_ID = process.env.C2_CLIENT_ID;
const CLIENT_SECRET = process.env.C2_CLIENT_SECRET;

export const c2 = onRequest({ region: 'northamerica-northeast1', maxInstances: 5, timeoutSeconds: 120 }, async (req, res) => {
  const path = req.path.replace(/^\/c2/, '') || '/';
  try {
    if (path === '/callback') return await callback(req, res);
    if (path === '/webhook') return await webhook(req, res);
    if (path === '/sync' && req.method === 'POST') return await sync(req, res);
    if (path === '/disconnect' && req.method === 'POST') return await disconnect(req, res);
    res.status(404).send('Not found');
  } catch (e) {
    console.error('c2 error', path, e && e.message);
    if (path === '/callback') return res.redirect(SITE + '/?c2=error#me');
    res.status(500).json({ error: 'Something went wrong talking to Concept2.' });
  }
});

/* ---------- Concept2 API helpers ---------- */
async function tokenRequest(params) {
  const r = await fetch(C2 + '/oauth/access_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, scope: SCOPE, ...params })
  });
  if (!r.ok) throw new Error('token ' + r.status);
  const t = await r.json();
  return { access: t.access_token, refresh: t.refresh_token, expiresAt: Date.now() + ((+t.expires_in || 3600) * 1000) };
}
async function api(path, access) {
  const r = await fetch(C2 + path, { headers: { Authorization: 'Bearer ' + access, Accept: 'application/json' } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('api ' + r.status + ' ' + path);
  return r.json();
}
async function accessFor(uid) {
  const ref = db.doc('c2Tokens/' + uid), snap = await ref.get();
  if (!snap.exists) return null;
  const t = snap.data();
  if (t.expiresAt > Date.now() + 60000) return t;
  const n = await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh });
  await ref.set({ ...t, ...n, refreshedAt: new Date().toISOString() });
  return { ...t, ...n };
}
async function verifyUser(req) {
  const h = req.get('Authorization') || '';
  if (!h.startsWith('Bearer ')) return null;
  try { return (await getAuth().verifyIdToken(h.slice(7))).uid; } catch (e) { return null; }
}
async function memberFor(uid) {
  const a = await db.doc('accounts/' + uid).get();
  if (!a.exists) return null;
  const memberId = a.data().memberId;
  const m = await db.doc('members/' + memberId).get();
  return { memberId, programs: (m.exists && m.data().programs) || [] };
}

/* ---------- writing results ---------- */
async function upsertResults(uid, member, list) {
  const mapped = list.map(r => mapResult(r, { memberId: member.memberId, uid, program: member.programs[0] })).filter(Boolean);
  let added = 0;
  for (let i = 0; i < mapped.length; i += 200) {
    const chunk = mapped.slice(i, i + 200);
    const refs = chunk.map(x => db.doc('results/c2_' + x.c2Id));
    const existing = await db.getAll(...refs);
    const batch = db.batch();
    chunk.forEach((x, j) => {
      const now = new Date().toISOString();
      if (existing[j].exists) {
        const keep = existing[j].data();             // keep the member's own choices
        batch.set(refs[j], { ...x, program: keep.program || x.program, notes: keep.notes || x.notes, updatedAt: now }, { merge: true });
      } else { batch.set(refs[j], { ...x, likes: {}, at: now, updatedAt: now }); added++; }
    });
    await batch.commit();
  }
  return added;
}
async function importSince(uid, from) {
  const member = await memberFor(uid);
  const tok = await accessFor(uid);
  if (!member || !tok) return { added: 0, seen: 0 };
  let url = `/api/users/me/results?from=${from}&per_page=250`, seen = 0, added = 0, pages = 0;
  while (url && pages < 8) {
    const page = await api(url, tok.access);
    const data = (page && page.data) || [];
    seen += data.length; added += await upsertResults(uid, member, data); pages++;
    const next = page && page.meta && page.meta.pagination && page.meta.pagination.links && page.meta.pagination.links.next;
    url = next ? next.replace(C2, '') : null;
  }
  await db.doc('c2Links/' + uid).set({ lastSync: new Date().toISOString() }, { merge: true });
  return { added, seen };
}
const daysAgo = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

/* ---------- routes ---------- */
async function callback(req, res) {
  const { code, state, error } = req.query;
  if (error || !code || !state) return res.redirect(SITE + '/?c2=cancelled#me');
  const sref = db.doc('c2States/' + String(state).replace(/[^\w-]/g, '').slice(0, 64));
  const s = await sref.get();
  if (!s.exists || Date.now() - Date.parse(s.data().at) > 30 * 60000) return res.redirect(SITE + '/?c2=expired#me');
  const uid = s.data().uid;
  await sref.delete();
  if (!(await memberFor(uid))) return res.redirect(SITE + '/?c2=notlinked#me');
  const t = await tokenRequest({ grant_type: 'authorization_code', code: String(code), redirect_uri: REDIRECT });
  const me = await api('/api/users/me', t.access);
  const u = (me && me.data) || {};
  const c2UserId = String(u.id || '');
  if (!c2UserId) return res.redirect(SITE + '/?c2=error#me');
  const owner = await db.doc('c2Users/' + c2UserId).get();
  if (owner.exists && owner.data().uid !== uid) return res.redirect(SITE + '/?c2=inuse#me');
  await db.doc('c2Tokens/' + uid).set({ ...t, c2UserId, connectedAt: new Date().toISOString() });
  await db.doc('c2Users/' + c2UserId).set({ uid });
  await db.doc('c2Links/' + uid).set({ connected: true, c2UserId, c2Name: [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || '', connectedAt: new Date().toISOString() });
  const r = await importSince(uid, daysAgo(90));
  res.redirect(SITE + `/?c2=connected&n=${r.added}#me`);
}
async function sync(req, res) {
  const uid = await verifyUser(req);
  if (!uid) return res.status(401).json({ error: 'Please sign in again.' });
  const days = Math.min(Math.max(+((req.body && req.body.days) || 365), 1), 3650);
  const r = await importSince(uid, daysAgo(days));
  await db.doc('c2Links/' + uid).set({ lastError: null }, { merge: true });
  res.json(r);
}
async function disconnect(req, res) {
  const uid = await verifyUser(req);
  if (!uid) return res.status(401).json({ error: 'Please sign in again.' });
  const t = await db.doc('c2Tokens/' + uid).get();
  if (t.exists && t.data().c2UserId) await db.doc('c2Users/' + t.data().c2UserId).delete();
  await db.doc('c2Tokens/' + uid).delete();
  await db.doc('c2Links/' + uid).delete();
  res.json({ ok: true });
}
// Never trust the webhook body: look the result up again with the member's own token.
async function webhook(req, res) {
  // the body may arrive parsed (JSON) or raw (no / another content type) – use the raw text when it wasn't parsed
  const parsed = req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) && Object.keys(req.body).length;
  const ev = parseWebhook(parsed ? req.body : (req.rawBody ? req.rawBody.toString('utf8') : req.body));
  await db.doc('c2Status/state').set({ lastWebhook: new Date().toISOString(), webhooks: FieldValue.increment(1),
    lastWebhookType: ev.type || '', lastWebhookOk: !!ev.id }, { merge: true }).catch(() => {});
  if (!ev.id) { console.warn('c2 webhook without a result id', String(req.rawBody || '').slice(0, 300)); return res.status(200).json({ ok: true, ignored: true }); }
  let uid = null;
  if (ev.userId) { const u = await db.doc('c2Users/' + ev.userId).get(); if (u.exists) uid = u.data().uid; }
  if (!uid) { const d = await db.doc('results/c2_' + ev.id).get(); if (d.exists) uid = d.data().by; }
  if (!uid) return res.status(200).json({ ok: true, ignored: true });
  const tok = await accessFor(uid);
  if (!tok) return res.status(200).json({ ok: true, ignored: true });
  const got = await api(`/api/users/me/results/${encodeURIComponent(ev.id)}`, tok.access);
  if (!got || !got.data) { await db.doc('results/c2_' + ev.id).delete().catch(() => {}); return res.json({ ok: true, deleted: true }); }
  const member = await memberFor(uid);
  if (member) await upsertResults(uid, member, [got.data]);
  res.json({ ok: true });
}

// Safety net: every 3 hours, import the last 3 days for every connected member – workouts still arrive if Concept2's
// "new result" message (webhook) is missed. A member whose Concept2 login stopped working gets c2Links.lastError (shown on
// My profile as "reconnect"); totals go to c2Status/state for the Admin page.
export const c2Catchup = onSchedule({ schedule: 'every 3 hours', region: 'northamerica-northeast1', timeoutSeconds: 540 }, async () => {
  if (!CLIENT_SECRET) return;
  const toks = await db.collection('c2Tokens').get(), now = () => new Date().toISOString();
  let ok = 0, fail = 0, added = 0;
  for (const d of toks.docs) {
    try { const r = await importSince(d.id, daysAgo(3)); added += r.added; ok++; await db.doc('c2Links/' + d.id).set({ lastError: null, lastAuto: now() }, { merge: true }); }
    catch (e) { fail++; console.warn('c2 catch-up', d.id, e && e.message); await db.doc('c2Links/' + d.id).set({ lastError: String((e && e.message) || e).slice(0, 200), lastErrorAt: now() }, { merge: true }); }
  }
  await db.doc('c2Status/state').set({ lastRun: now(), connected: toks.size, ok, fail, added }, { merge: true });
});

/* =================== change log =================== */
// Every change to sessions, class dates, coach/safety lists, bookings, members, registrations, boats, admins and programs
// becomes one plain-language line in changeLog/{eventId} (admins read it on Usage & logs → Changes). Who: the signed-in
// person (auth context), or "Portal (automatic)" for server jobs. Names are looked up per id and kept for 10 minutes.
const clNames = new Map();
async function clGet(path) {
  const hit = clNames.get(path);
  if (hit && Date.now() - hit.at < 10 * 60e3) return hit.v;
  const d = await db.doc(path).get(), v = d.exists ? d.data() : null;
  clNames.set(path, { at: Date.now(), v }); if (clNames.size > 3000) clNames.clear();
  return v;
}
async function clContext(before, after, col, id, uid) {
  const b = before || {}, a = after || {}, members = new Set(), sessions = new Set(), boats = new Set(), programs = new Set(), uids = new Set();
  for (const x of [b, a]) {
    [...(x.crew || []), x.cox, x.memberId, x.coach, x.coachId, ...(x.coaches || []), ...(x.safety || []), ...(x.coachIds || []), ...(x.safetyIds || [])].forEach(m => m && members.add(m));
    if (x.sessionId) sessions.add(x.sessionId); if (x.boatId) boats.add(x.boatId); if (x.programId) programs.add(x.programId);
    (x.coachPrograms || []).forEach(p => programs.add(p));
  }
  if (col === 'admins') uids.add(id); if (uid) uids.add(uid);
  const M = {}, U = {}, Ss = {}, B = {}, P = {};
  await Promise.all([...[...members].map(async m => { M[m] = await clGet('members/' + m); }), ...[...sessions].map(async x => { Ss[x] = await clGet('sessions/' + x); }),
    ...[...boats].map(async x => { B[x] = await clGet('boats/' + x); }), ...[...programs].map(async x => { P[x] = await clGet('programs/' + x); }),
    ...[...uids].map(async u => { const acc = await clGet('accounts/' + u); const mm = acc && acc.memberId ? await clGet('members/' + acc.memberId) : null;
      let n = mm && mm.displayName; if (!n) { try { const usr = await getAuth().getUser(u); n = usr.displayName || usr.email; } catch (e) { /* gone */ } }
      U[u] = n || null; })]);
  return { name: x => (M[x] && M[x].displayName) || U[x] || (typeof x === 'string' && x.startsWith('m_') ? x.slice(2).replace(/[-_]/g, ' ') : x) || 'someone',
    session: x => Ss[x], boat: x => B[x] && B[x].name, program: x => P[x] && P[x].name };
}
const logChanges = col => onDocumentWrittenWithAuthContext({ document: col + '/{id}', region: 'northamerica-northeast1' }, async (event) => {
  const before = event.data.before && event.data.before.exists ? event.data.before.data() : null;
  const after = event.data.after && event.data.after.exists ? event.data.after.data() : null;
  if (!before && !after) return;
  const uid = event.authType === 'app_user' && event.authId ? event.authId : null;
  const ctx = await clContext(before, after, col, event.params.id, uid);
  const d = describeChange(col, before, after, ctx, event.params.id);
  if (!d) return;
  await db.collection('changeLog').doc(String(event.id).replace(/[^\w-]/g, '_')).set({ at: event.time || new Date().toISOString(), col, docId: event.params.id, ...d,
    by: uid, byName: uid ? ctx.name(uid) : 'Portal (automatic)', auto: !uid });
});
export const logSessions = logChanges('sessions');
export const logOccurrences = logChanges('occurrences');
export const logCoachSlots = logChanges('coachSlots');
export const logBookings = logChanges('bookings');
export const logMembers = logChanges('members');
export const logRegistrations = logChanges('registrations');
export const logBoats = logChanges('boats');
export const logAdmins = logChanges('admins');
export const logPrograms = logChanges('programs');
export const logIssues = logChanges('issues');
export const logErgs = logChanges('ergs');
if (LOGGED.length !== 11) console.warn('change log: update the exported triggers');

/* =================== member emails =================== */
// Welcome email when an admin approves a profile request (accounts/{uid} is created),
// and a short note when a request is declined (claims/{uid}.status → rejected).
// mailLog/{key} makes each email go out once, even if a trigger fires twice.
const REGION = 'northamerica-northeast1';
async function memberEmail(uid, claim) {
  try { const u = await getAuth().getUser(uid); if (validEmail(u.email)) return u.email; } catch (e) { /* deleted user */ }
  const p = await db.doc('memberPrivate/' + uid).get();
  if (p.exists && validEmail(p.data().email)) return p.data().email;
  return claim && validEmail(claim.email) ? claim.email : null;
}
/* ---- Slack: members who chose Slack (or both) on My profile, with their Slack user id ---- */
let slackPeopleCache = null;
async function slackPeople() {
  if (!slackToken()) return [];
  if (slackPeopleCache && Date.now() - slackPeopleCache.at < 5 * 60e3) return slackPeopleCache.list;
  const prefs = await db.collection('memberPrefs').where('notify', 'in', ['slack', 'both']).get();
  const list = [];
  for (const d of prefs.docs) {
    const link = await db.doc('slackLinks/' + d.id).get();
    let slackId = link.exists && link.data().status === 'ok' ? link.data().slackId : null;
    const email = (link.exists && link.data().email) || await memberEmail(d.id, null);
    if (!slackId && email) slackId = (await linkSlack(d.id, email)).slackId || null;
    if (email) list.push({ uid: d.id, email, notify: d.data().notify, slackId });
  }
  slackPeopleCache = { at: Date.now(), list };
  return list;
}
// find the member in Slack by email and remember their Slack id (slackLinks/{uid}, readable by them + admins)
async function linkSlack(uid, email) {
  const r = await lookupByEmail(email);
  const rec = r.ok
    ? { status: 'ok', slackId: r.user.id, name: (r.user.profile && (r.user.profile.display_name || r.user.profile.real_name)) || r.user.name || '', email, error: null, at: new Date().toISOString() }
    : { status: 'error', slackId: null, email, error: r.error || 'unknown', errorText: slackErrorText(r.error || 'unknown'), at: new Date().toISOString() };
  await db.doc('slackLinks/' + uid).set(rec);
  slackPeopleCache = null;
  return rec;
}

// Send a portal message once (mailLog/{key}). `to` = an address, or {bcc:[…], label}.
// Each recipient who chose Slack on their profile gets a Slack direct message instead of (or as well as) the email.
async function sendOnce(key, to, msg) {
  const cfg = smtpSettings(), slackOn = !!slackToken();
  const all = typeof to === 'string' ? [to] : (to.bcc || []);
  const toLabel = typeof to === 'string' ? to : (to.label || `${all.length} admin${all.length === 1 ? '' : 's'}`);
  const kind = String(key).split(/[_-]/)[0], n = all.length;
  if (!cfg && !slackOn) {   // logged (separately, so it can still go out later) for the admin message log
    console.warn('mail: SMTP not configured – skipped', key);
    await db.doc('mailLog/skip_' + key).create({ to: toLabel, subject: msg.subject, at: new Date().toISOString(), status: 'skipped', kind, n, note: 'Email and Slack aren’t set up' }).catch(() => {});
    return false;
  }
  const ref = db.doc('mailLog/' + key);
  try { await ref.create({ to: toLabel, subject: msg.subject, at: new Date().toISOString(), status: 'sending', kind, n }); }
  catch (e) { console.log('mail: already sent', key); return; }
  let r = { email: all, slack: [] };
  try { if (slackOn) r = route(all, await slackPeople(), { configured: true, keepEmail: !!(msg.attachments || msg.icalEvent) }); }
  catch (e) { console.error('slack: routing failed – email only', e && e.message); }
  let slackSent = 0; const slackFailed = [];
  for (const x of r.slack) {
    try { const res = await dm(x.slackId, slackText(msg)); if (res.ok) slackSent++; else slackFailed.push(x.email); }
    catch (e) { slackFailed.push(x.email); }
  }
  // a Slack message that didn't go through falls back to email
  const emails = [...new Set([...r.email, ...slackFailed.filter(e => !r.email.includes(e))])];
  const slackNote = r.slack.length ? { slack: slackSent, slackFailed: slackFailed.length } : {};
  if (!emails.length) { await ref.update({ status: 'sent', via: 'slack', ...slackNote }); return slackSent > 0; }
  if (!cfg) { await ref.update({ status: slackSent ? 'sent' : 'skipped', via: 'slack', ...slackNote, note: 'email not set up' }); return slackSent > 0; }
  try {
    const t = nodemailer.createTransport({ host: cfg.host, port: cfg.port, secure: cfg.secure, auth: cfg.auth });
    const rcpt = typeof to === 'string' ? { to: emails[0] } : { to: cfg.from, bcc: emails };
    const info = await t.sendMail({ from: cfg.from, ...rcpt, subject: msg.subject, text: msg.text, html: msg.html, ...(msg.attachments ? { attachments: msg.attachments } : {}), ...(msg.icalEvent ? { icalEvent: msg.icalEvent } : {}) });
    await ref.update({ status: 'sent', messageId: info.messageId || null, ...(r.slack.length ? { via: 'email+slack' } : {}), ...slackNote });
    return true;
  } catch (e) {
    console.error('mail: send failed', key, e && e.message);
    await ref.update({ status: slackSent ? 'partial' : 'failed', error: String(e && e.message || e).slice(0, 300), ...slackNote });
    return slackSent > 0;
  }
}
// When a member picks Slack on My profile, find them in Slack and send a hello.
export const slackOnPref = onDocumentWritten({ document: 'memberPrefs/{uid}', region: REGION }, async (event) => {
  const before = event.data.before.exists ? event.data.before.data() : {}, after = event.data.after.exists ? event.data.after.data() : {};
  if ((before.notify || 'email') === (after.notify || 'email')) return;
  slackPeopleCache = null;
  if (!['slack', 'both'].includes(after.notify) || !slackToken()) return;
  const email = await memberEmail(event.params.uid, null);
  if (!email) return db.doc('slackLinks/' + event.params.uid).set({ status: 'error', error: 'no_email', errorText: 'Add your email on My profile first.', at: new Date().toISOString() });
  const rec = await linkSlack(event.params.uid, email);
  if (rec.status === 'ok') await dm(rec.slackId, `👋 Hi${rec.name ? ' ' + rec.name : ''} – portal messages (bookings, waitlist, class cancellations…) will now come here${after.notify === 'both' ? ' as well as by email' : ''}. Change this any time on My profile: ${SITE}/#me`);
});
// The portal asks: "send me a test message" (members) or "check the Slack connection" (admins).
export const slackJob = onDocumentCreated({ document: 'slackJobs/{id}', region: REGION }, async (event) => {
  const j = event.data && event.data.data(); if (!j) return;
  const done = x => event.data.ref.update({ ...x, doneAt: new Date().toISOString() });
  if (!slackToken()) return done({ status: 'error', error: 'not_configured', errorText: slackErrorText('not_configured') });
  if (j.kind === 'status') {
    const a = await slackApi('auth.test', {});
    const st = a.ok ? { ok: true, team: a.team || '', url: a.url || '', bot: a.user || '', error: null } : { ok: false, error: a.error, errorText: slackErrorText(a.error) };
    await db.doc('slackStatus/state').set({ ...st, configured: true, at: new Date().toISOString() });
    return done({ status: a.ok ? 'ok' : 'error', ...(a.ok ? {} : { error: a.error, errorText: slackErrorText(a.error) }) });
  }
  if (j.kind === 'test') {
    const email = await memberEmail(j.by, null);
    if (!email) return done({ status: 'error', errorText: 'Add your email on My profile first.' });
    const rec = await linkSlack(j.by, email);
    if (rec.status !== 'ok') return done({ status: 'error', error: rec.error, errorText: rec.errorText });
    const m = await dm(rec.slackId, `✅ Test from the VRC Rowers portal – Slack messages reach you here. (${SITE}/#me)`);
    return done(m.ok ? { status: 'ok', name: rec.name } : { status: 'error', error: m.error, errorText: slackErrorText(m.error) });
  }
});
export const emailOnApproval = onDocumentCreated({ document: 'accounts/{uid}', region: REGION }, async (event) => {
  const uid = event.params.uid, acct = event.data && event.data.data();
  if (!acct || !acct.memberId || acct.via === 'invite') return;            // invited people already had an email
  const [m, c] = await Promise.all([db.doc('members/' + acct.memberId).get(), db.doc('claims/' + uid).get()]);
  const member = m.exists ? m.data() : {}, claim = c.exists ? c.data() : {};
  const to = await memberEmail(uid, claim);
  if (!to) return console.warn('mail: no email for', uid);
  const firstName = claim.firstName || (member.firstName) || (member.displayName || '').split(' ')[0];
  await sendOnce(`welcome_${uid}_${acct.memberId}`, to, welcomeEmail({ firstName, memberName: member.displayName, programs: member.programs || [] }));
});
export const emailOnDecline = onDocumentUpdated({ document: 'claims/{uid}', region: REGION }, async (event) => {
  const before = event.data.before.data() || {}, after = event.data.after.data() || {};
  if (after.status !== 'rejected' || before.status === 'rejected') return;
  const uid = event.params.uid;
  const to = await memberEmail(uid, after);
  if (!to) return;
  const p = await db.doc('profiles/' + uid).get();
  const firstName = after.firstName || ((p.exists && p.data().name) || '').split(' ')[0];
  await sendOnce(`declined_${uid}_${(after.reviewedAt || '').replace(/\W/g, '')}`, to, declinedEmail({ firstName, reason: after.reason }));
});

// Email every admin (and the owner) when a member reports damage on a boat.
async function adminEmails(prefKey = 'issueEmails') {
  const uids = new Set((await db.collection('admins').get()).docs.map(d => d.id));
  const settings = await db.doc('config/settings').get();
  if (settings.exists && settings.data().ownerUid) uids.add(settings.data().ownerUid);
  const out = new Set();
  for (const uid of uids) {
    const pref = await db.doc('memberPrefs/' + uid).get();
    if (pref.exists && pref.data()[prefKey] === false) continue;   // admin opted out of this kind of email
    const e = await memberEmail(uid, null); if (e) out.add(e.toLowerCase());
  }
  return [...out];
}
export const emailAdminsOnIssue = onDocumentCreated({ document: 'issues/{id}', region: REGION }, async (event) => {
  const id = event.params.id, it = event.data && event.data.data();
  if (!it) return;
  const [boat, acct] = await Promise.all([it.boatId ? db.doc('boats/' + it.boatId).get() : null, it.by ? db.doc('accounts/' + it.by).get() : null]);
  let reporter = '';
  if (acct && acct.exists) { const m = await db.doc('members/' + acct.data().memberId).get(); reporter = m.exists ? m.data().displayName : ''; }
  const to = await adminEmails();
  if (!to.length) return console.warn('mail: no admin emails for issue', id);
  const msg = issueEmail({ boatName: it.kind === 'erg' ? `Erg ${it.erg}` : (boat && boat.exists ? boat.data().name : it.boatId), erg: it.kind === 'erg', severity: it.severity, location: it.location, description: it.description, reporter, photos: it.photos || [], at: it.at });
  // one email, admins in BCC so addresses stay private
  await sendOnce('issue_' + id, { bcc: to }, msg);
});

// Email everyone booked on a session date when a coach/admin cancels it (occurrences/{sid_YYYYMMDD}
// cancelled → true with notify), and again if it's reinstated with notifyReinstate.
async function emailForMember(memberId) {
  const m = await db.doc('members/' + memberId).get();
  const uid = m.exists ? m.data().linkedUser : null;
  if (uid) { const e = await memberEmail(uid, null); if (e) return e; }
  const p = await db.doc('memberPrivate/' + memberId).get();
  return p.exists && validEmail(p.data().email) ? p.data().email : null;
}
export const emailOnCancel = onDocumentWritten({ document: 'occurrences/{id}', region: REGION }, async (event) => {
  const before = (event.data.before && event.data.before.data()) || {}, after = (event.data.after && event.data.after.data()) || null;
  if (!after) return;
  const cancelled = !before.cancelled && after.cancelled && after.notify !== false;
  const reinstated = before.cancelled && !after.cancelled && after.notifyReinstate === true;
  if (!cancelled && !reinstated) return;
  const sid = after.sessionId, date = after.date;
  if (!sid || !date) return;
  const [sess, bk] = await Promise.all([db.doc('sessions/' + sid).get(), db.collection('bookings').where('sessionId', '==', sid).where('date', '==', date).get()]);
  const ids = new Set();
  bk.docs.forEach(d => { const b = d.data(); (b.crew || []).filter(Boolean).forEach(x => ids.add(x)); if (b.cox) ids.add(b.cox); });
  const emails = new Set();
  for (const mid of ids) { const e = await emailForMember(mid); if (e) emails.add(e.toLowerCase()); }
  if (!emails.size) return console.log('cancel: nobody to email', event.params.id);
  const s = sess.exists ? sess.data() : {};
  const msg = cancelEmail({ title: s.title || 'Your session', date, start: s.start, end: s.end, reasonCode: after.reasonCode, reason: after.reason, notes: reinstated ? after.reinstateNotes : after.cancelNotes, by: after.cancelledBy, reinstated });
  const stamp = String((reinstated ? after.reinstatedAt : after.cancelledAt) || Date.now()).replace(/\W/g, '');
  await sendOnce(`${reinstated ? 'reinstate' : 'cancel'}_${event.params.id}_${stamp}`, { bcc: [...emails], label: `${emails.size} member${emails.size === 1 ? '' : 's'}` }, msg);
});

// A coach or admin changed / cancelled someone else's boat booking (the app writes editedBy/editNote, or
// cancelNote just before deleting): tell the crew who did it and why. The editor themselves isn't emailed.
export const emailOnBookingEdit = onDocumentWritten({ document: 'bookings/{id}', region: REGION }, async (event) => {
  const before = (event.data.before && event.data.before.data()) || null, after = (event.data.after && event.data.after.data()) || null;
  const cancelled = !after && before && before.cancelNote;
  const changed = after && after.editNote && after.editedAt && after.editedAt !== (before && before.editedAt);
  if (!cancelled && !changed) return;
  const b = after || before;
  const editor = cancelled ? before.cancelledBy : after.editedBy;
  const who = new Set();
  for (const x of [before, after]) if (x) { (x.crew || []).filter(Boolean).forEach(m => who.add(m)); if (x.cox) who.add(x.cox); }
  who.delete(editor);
  const emails = new Set();
  for (const mid of who) { const e = await emailForMember(mid); if (e) emails.add(e.toLowerCase()); }
  if (!emails.size) return;
  const [sess, boat] = await Promise.all([db.doc('sessions/' + b.sessionId).get(), b.boatId ? db.doc('boats/' + b.boatId).get() : null]);
  const s = sess.exists ? sess.data() : {};
  const names = [];
  if (!cancelled) for (const mid of [...(after.crew || []), after.cox].filter(Boolean)) { const m = await db.doc('members/' + mid).get(); names.push(m.exists ? m.data().displayName : mid); }
  const msg = bookingChangedEmail({ title: s.title || 'Your session', date: b.date, start: s.start, end: s.end, sid: b.sessionId,
    boat: boat && boat.exists ? `${b.rig ? b.rig + ' ' : ''}${boat.data().name}` : '', crew: names,
    by: cancelled ? before.cancelledByName : after.editedByName, note: cancelled ? before.cancelNote : after.editNote, cancelled: !!cancelled });
  const stamp = String((cancelled ? before.cancelledAt : after.editedAt) || Date.now()).replace(/\W/g, '');
  await sendOnce(`bkedit_${event.params.id}_${stamp}`, { bcc: [...emails], label: 'crew' }, msg);
});

// ---------------------------------------------------------------------------------------------
// Automatic calendar invites. A member who turns on My profile → Calendar → "Send my bookings to my calendar"
// (memberPrefs.calSync) gets an emailed invite for every booking they're in. Same UID as the portal's manual
// "Add to calendar" (<bookingId>@vrc-rowing-portal) and a rising SEQUENCE, so calendars update the one event:
// crew / boat / erg / date changes → updated invite to everyone in the boat; leaving or cancelling → CANCEL.
// Open erg bookings and cancelled / reinstated classes are covered too. Pure naming logic in calsync.js.
async function prefsForMember(mid) {
  const m = await db.doc('members/' + mid).get();
  const uid = m.exists ? m.data().linkedUser : null;
  const p = await db.doc('memberPrefs/' + (uid || mid)).get();
  return p.exists ? p.data() : {};
}
const calOn = async mid => (await prefsForMember(mid)).calSync === true;
async function bookingEvent(bid, b) {
  const [sessSnap, occSnap, boatSnap] = await Promise.all([db.doc('sessions/' + b.sessionId).get(),
    db.doc('occurrences/' + b.sessionId + '_' + ymdOf(b.date)).get(), b.boatId ? db.doc('boats/' + b.boatId).get() : null]);
  const s = sessSnap.exists ? sessSnap.data() : {}, o = occSnap.exists ? occSnap.data() : {};
  const [progSessions, types] = await Promise.all([s.programId ? db.collection('sessions').where('programId', '==', s.programId).get() : null,
    s.programId ? db.doc('sessionTypes/' + s.programId).get() : null]);
  const slot = slotNumber(b.sessionId, s, progSessions ? docsMap(progSessions) : {});
  const type = types && types.exists ? sessionTypeOf(types.data(), s) : '';
  const boatName = boatSnap && boatSnap.exists ? boatSnap.data().name : '';
  const crew = []; for (const mid of (b.crew || []).filter(Boolean)) crew.push(await memberName(mid));
  const link = `${SITE}/#s-${b.sessionId}-${ymdOf(b.date)}`;
  const title = eventTitle({ session: s, slot, type, boatName });
  const details = eventDescription({ session: s, erg: b.erg, boatName, rig: b.rig, crew, cox: b.cox ? await memberName(b.cox) : '',
    coach: o.coach || s.coach || '', link, notes: b.notes });
  return { uid: `${bid}@vrc-rowing-portal`, title, details, date: b.date, start: s.start, end: s.end, link, cancelledClass: !!o.cancelled };
}
async function calMail(ev, mid, method, seq, key, note) {
  const to = await emailForMember(mid); if (!to) return;
  const first = String(await memberName(mid)).split(' ')[0];
  const ics = shiftIcs({ uid: ev.uid, sequence: seq, method, date: ev.date, start: ev.start || '06:00', end: ev.start ? ev.end : '07:00',
    summary: ev.title, location: 'Vancouver Rowing Club', description: ev.details, organizer: (smtpSettings() || {}).user || undefined, attendee: to });
  await sendOnce(key, to, { ...calInviteEmail({ firstName: first, title: ev.title, date: ev.date, start: ev.start, end: ev.end, details: ev.details, method, note, link: ev.link }),
    icalEvent: { method: method.toLowerCase(), filename: 'session.ics', content: ics } });
}
const seqOf = event => Math.floor(Date.parse(event.time || new Date().toISOString()) / 1000);
export const calSyncBooking = onDocumentWritten({ document: 'bookings/{id}', region: REGION }, async (event) => {
  const bid = event.params.id, before = (event.data.before && event.data.before.data()) || null, after = (event.data.after && event.data.after.data()) || null;
  const all = [...new Set([...calPeople(before), ...calPeople(after)])]; if (!all.length) return;
  const on = new Set(); for (const m of all) if (await calOn(m)) on.add(m); if (!on.size) return;
  const t = calTargets(before, after, m => on.has(m)); if (!t.request.length && !t.cancel.length) return;
  const seq = seqOf(event);
  if (t.request.length) {
    const ev = await bookingEvent(bid, after);
    if (!ev.cancelledClass) for (const m of t.request) await calMail(ev, m, 'REQUEST', seq, `cal_${event.id}_${m}`, before ? 'Your booking changed – your calendar has been updated.' : '');
  }
  if (t.cancel.length) {
    const ev = await bookingEvent(bid, before);
    for (const m of t.cancel) await calMail(ev, m, 'CANCEL', seq, `calx_${event.id}_${m}`, after ? 'You’re no longer in this booking.' : 'This booking was cancelled.');
  }
});
const calPeople = b => b ? [...(b.crew || []), b.cox].filter(Boolean) : [];
// A class cancelled → remove it from synced calendars; reinstated → add it back.
export const calSyncClass = onDocumentWritten({ document: 'occurrences/{id}', region: REGION }, async (event) => {
  const before = (event.data.before && event.data.before.data()) || {}, after = (event.data.after && event.data.after.data()) || null;
  if (!after || !!before.cancelled === !!after.cancelled || !after.sessionId || !after.date) return;
  const bk = await db.collection('bookings').where('sessionId', '==', after.sessionId).where('date', '==', after.date).get();
  const seq = seqOf(event), method = after.cancelled ? 'CANCEL' : 'REQUEST';
  for (const d of bk.docs) {
    const b = d.data(), who = []; for (const m of new Set(calPeople(b))) if (await calOn(m)) who.push(m); if (!who.length) continue;
    const ev = await bookingEvent(d.id, b);
    for (const m of who) await calMail(ev, m, method, seq, `calc_${event.id}_${d.id}_${m}`, after.cancelled ? 'This class has been cancelled.' : 'This class is back on.');
  }
});
export const calSyncOpenErg = onDocumentWritten({ document: 'openErg/{id}', region: REGION }, async (event) => {
  const before = (event.data.before && event.data.before.data()) || null, after = (event.data.after && event.data.after.data()) || null;
  const x = after || before; if (!x || !x.memberId || !(await calOn(x.memberId))) return;
  if (after && before && ['date', 'start', 'end', 'erg', 'notes'].every(k => before[k] === after[k])) return;
  const link = `${SITE}/#openerg`;
  const ev = { uid: `oe-${event.params.id}@vrc-rowing-portal`, title: eventTitle({ openErg: true }), date: x.date, start: x.start, end: x.end, link,
    details: [x.erg ? `Erg: ${x.erg}` : '', x.notes ? `Notes: ${x.notes}` : '', `Open erg bookings: ${link}`].filter(Boolean).join('\n') };
  await calMail(ev, x.memberId, after ? 'REQUEST' : 'CANCEL', seqOf(event), `calo_${event.id}`, after ? (before ? 'Your open erg booking changed.' : '') : 'This open erg booking was cancelled.');
});

// ---------------------------------------------------------------------------------------------
// This week's workout → message the program's members (once, when posted with "notify"). Opt-out: memberPrefs.workoutMsgs=false.
export const weeklyWorkoutNotify = onDocumentWritten({ document: 'weeklyWorkouts/{id}', region: REGION }, async (event) => {
  const w = event.data.after && event.data.after.exists ? event.data.after.data() : null;
  if (!w || !w.notify || w.notifiedAt) return;
  const prog = await db.doc('programs/' + w.programId).get(); const program = prog.exists ? prog.data().name : '';
  if (!program) return;
  const ms = await db.collection('members').where('programs', 'array-contains', program).get();
  let n = 0;
  for (const d of ms.docs) {
    const m = d.data(); if (m.status === 'inactive') continue;
    if ((await prefsForMember(d.id)).workoutMsgs === false) continue;
    const to = await emailForMember(d.id); if (!to) continue;
    await sendOnce(`ww_${event.params.id}_${d.id}`, to, weeklyWorkoutEmail({ firstName: String(m.displayName || '').split(' ')[0], program,
      week: w.week, title: w.title, body: w.body, coach: w.byName, link: `${SITE}/#workouts` }));
    n++;
  }
  await event.data.after.ref.update({ notifiedAt: new Date().toISOString(), notifiedCount: n });
});
// New coach feedback → message the people it's about (not the coach who wrote it).
export const coachNoteNotify = onDocumentCreated({ document: 'coachNotes/{id}', region: REGION }, async (event) => {
  const n = event.data && event.data.data(); if (!n || n.notify === false) return;
  let context = '';
  if (n.kind === 'crew' && n.sessionId) {
    const s = await db.doc('sessions/' + n.sessionId).get(); const b = n.boatId ? await db.doc('boats/' + n.boatId).get() : null;
    context = [s.exists ? s.data().title : 'your session', n.date, b && b.exists ? b.data().name : ''].filter(Boolean).join(' · ');
  } else if (n.kind === 'result') context = 'your result' + (n.date ? ' on ' + n.date : '');
  for (const mid of n.memberIds || []) {
    if (mid === n.byMember) continue;
    const to = await emailForMember(mid); if (!to) continue;
    await sendOnce(`cn_${event.params.id}_${mid}`, to, coachNoteEmail({ firstName: String(await memberName(mid)).split(' ')[0], coach: n.byName,
      context, text: n.text, videos: (n.clips || []).length + (n.links || []).length, link: `${SITE}/#coachfb-${event.params.id}` }));
  }
});

// ---------------------------------------------------------------------------------------------
// Coach schedule (only while appSettings/features.coachSchedule is on). Logic in coachsched.js (same file as the portal's).
const csEnabled = async () => { const f = await db.doc('appSettings/features').get(); return f.exists && f.data().coachSchedule === true; };
async function csWhat(sessionId, date) {
  const s = await db.doc('sessions/' + sessionId).get(); const sd = s.exists ? s.data() : {};
  const p = sd.programId ? await db.doc('programs/' + sd.programId).get() : null;
  const pn = p && p.exists ? p.data().name : '', ti = sd.title || '';
  return [ti.toLowerCase().startsWith(pn.toLowerCase()) ? ti : [pn, ti].filter(Boolean).join(' '), date, sd.start || ''].filter(Boolean).join(' ');
}
const coachesOfProgram = async pid => (await db.collection('members').where('coachPrograms', 'array-contains', pid).get()).docs
  .filter(d => (d.data().roles || []).includes('coach') && d.data().status !== 'inactive').map(d => d.id);
// New sub request → message the coach asked, or every other coach of the program.
export const coachSubAsked = onDocumentCreated({ document: 'subRequests/{id}', region: REGION }, async (event) => {
  const r = event.data && event.data.data(); if (!r || r.status !== 'open' || !(await csEnabled())) return;
  const who = r.to && r.to !== 'any' ? [r.to] : (await coachesOfProgram(r.programId)).filter(m => m !== r.from);
  const what = await csWhat(r.sessionId, r.date), from = await memberName(r.from);
  for (const mid of who) {
    const to = await emailForMember(mid); if (!to) continue;
    await sendOnce(`csask_${event.params.id}_${mid}`, to, coachSubAskEmail({ firstName: String(await memberName(mid)).split(' ')[0], from, what, note: r.note, link: `${SITE}/#coaching` }));
  }
});
// A coach said yes → move the session to them (if the requester still holds it) and tell the requester.
export const coachSubTaken = onDocumentUpdated({ document: 'subRequests/{id}', region: REGION }, async (event) => {
  const before = event.data.before.data(), after = event.data.after.data();
  if (before.status !== 'open' || after.status !== 'accepted' || !after.takenBy) return;
  const slotRef = db.doc('coachSlots/' + after.slotId);
  const ok = await db.runTransaction(async tx => {
    const sl = await tx.get(slotRef), ss = await tx.get(db.doc('sessions/' + after.sessionId));
    // who coaches that date now: its coachSlots doc, else the session's default coaches
    const list = slotList(sl.exists ? sl.data() : null) || defaultCoaches(ss.exists ? ss.data() : {}, after.date);
    const next = subHandOver(list, after);
    if (!next) { tx.update(event.data.after.ref, { status: 'stale' }); return false; }
    tx.set(slotRef, { sessionId: after.sessionId, date: after.date, programId: after.programId, coaches: next, by: 'sub', subFrom: after.from, updatedAt: new Date().toISOString() }, { merge: true });
    tx.update(event.data.after.ref, { status: 'taken' });
    return true;
  });
  if (!ok) return;
  const to = await emailForMember(after.from); if (!to) return;
  await sendOnce(`cstaken_${event.params.id}`, to, coachSubTakenEmail({ firstName: String(await memberName(after.from)).split(' ')[0],
    taker: await memberName(after.takenBy), what: await csWhat(after.sessionId, after.date), link: `${SITE}/#coaching` }));
});
// A coach added away time or marked a session "not available": take them off those dates. If nobody is left on a
// date, open a sub request (auto) so the other coaches of the program are asked; the first to say yes gets it.
export const coachAwayRemove = onDocumentWritten({ document: 'coachAvail/{mid}', region: REGION }, async (event) => {
  if (!(await csEnabled())) return;
  const mid = event.params.mid, before = (event.data.before && event.data.before.data()) || {}, after = (event.data.after && event.data.after.data()) || {};
  const today = new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10);
  const map = snap => Object.fromEntries(snap.docs.map(d => [d.id, d.data()]));
  const [sessions, occ, slots] = await Promise.all([db.collection('sessions').get().then(map),
    db.collection('occurrences').where('date', '>=', today).get().then(map), db.collection('coachSlots').where('date', '>=', today).get().then(map)]);
  for (const r of awayRemovals({ sessions, occ, slots, before, after, mid, today, nowMs: Date.now() })) {
    await db.doc('coachSlots/' + r.key).set({ sessionId: r.sid, date: r.date, programId: r.programId, coaches: r.coaches, by: 'away', awayFrom: mid, updatedAt: new Date().toISOString() }, { merge: true });
    if (r.needSub) {
      const ref = db.doc(`subRequests/away_${r.key}_${mid}`.replace(/[^\w/-]/g, '_'));
      const ex = await ref.get();
      if (!ex.exists || ex.data().status !== 'open')
        await ref.set({ slotId: r.key, sessionId: r.sid, date: r.date, programId: r.programId, from: mid, to: 'any', note: 'Away – no other coach on this session', status: 'open', auto: true, by: 'server', at: new Date().toISOString() });
    }
  }
});

// Daily 08:20 (UTC-7): admins get one digest of new problems; on Thursdays coaches who haven't set next week get a reminder.
export const coachScheduleDaily = onSchedule({ schedule: '20 8 * * *', region: REGION, timeZone: 'Etc/GMT+7' }, async () => {
  if (!(await csEnabled())) return;
  const today = new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10);
  const map = snap => Object.fromEntries(snap.docs.map(d => [d.id, d.data()]));
  const [sessions, occ, slots, avail, subs, members] = await Promise.all([
    db.collection('sessions').get().then(map), db.collection('occurrences').where('date', '>=', today).get().then(map),
    db.collection('coachSlots').where('date', '>=', today).get().then(map), db.collection('coachAvail').get().then(map),
    db.collection('subRequests').where('status', '==', 'open').get().then(map), db.collection('members').get().then(map)]);
  const name = id => (members[id] || {}).displayName || 'A coach';
  const what = (sid, d) => [((sessions[sid] || {}).title || sid), d, (sessions[sid] || {}).start || ''].join(' ');
  const [programs, bookings] = await Promise.all([db.collection('programs').get().then(map),
    db.collection('bookings').where('date', '>=', today).where('date', '<=', csAddDays(today, 4)).get().then(map)]);
  const pcoc = Object.fromEntries(Object.entries(members).filter(([, m]) => m.pcoc === true && m.status !== 'inactive').map(([id]) => [id, true]));
  const issues = [...scheduleIssues({ sessions, occ, slots, avail, subs, nowMs: Date.now(), days: 4 }),
    ...coverIssues({ sessions, occ, slots, programs, bookings, pcoc, nowMs: Date.now(), days: 4 })];
  const fresh = [];
  for (const i of issues) {   // only mention each problem once
    const key = `csiss_${i.kind}_${i.key}`.replace(/[^\w-]/g, '_');
    const seen = await db.doc('mailLog/' + key).get(); if (seen.exists) continue;
    await db.doc('mailLog/' + key).set({ kind: 'coachIssue', at: new Date().toISOString() });
    fresh.push({ text: i.kind === 'coaches' ? `Only ${i.have} of ${i.need} coaches for ${i.boats} boats: ${what(i.sid, i.date)}`
      : i.kind === 'cover' ? `Safety cover short – ${i.have} of ${i.need} launches for ${i.boats} boats: ${what(i.sid, i.date)}`
      : i.kind === 'safetyboat' ? `No safety boat: ${what(i.sid, i.date)}`
      : i.kind === 'pcoc' ? `Driving without an approved PCOC (${i.who.map(name).join(', ')}): ${what(i.sid, i.date)}`
      : i.kind === 'nocoach' ? `No coach yet: ${what(i.sid, i.date)}` : i.kind === 'away' ? `${name(i.coach)} is marked away but on ${what(i.sid, i.date)}`
      : i.kind === 'clash' ? `${name(i.coach)} is on two sessions at once on ${i.date}: ${(sessions[i.sid] || {}).title} and ${(sessions[i.other] || {}).title}`
      : `Nobody has taken ${name(i.coach)}'s sub request for ${what(i.sid, i.date)}`, link: `${SITE}/#s-${i.sid}-${String(i.date).replace(/-/g, '')}` });
  }
  if (fresh.length) for (const to of await adminEmails('coachEmails'))
    await sendOnce(`csdig_${today}_${to}`, to, coachDigestEmail({ lines: fresh, link: `${SITE}/#coaching` }));
  if (new Date(today + 'T12:00:00Z').getUTCDay() === 4) {   // Thursday
    const ws = csAddDays(csWeekStart(today), 7);
    const coaches = Object.entries(members).filter(([, m]) => (m.roles || []).includes('coach') && m.status !== 'inactive' && (m.coachPrograms || []).length)
      .map(([mid, m]) => ({ mid, programs: m.coachPrograms }));
    for (const mid of needsReminder({ coaches, sessions, occ, slots, avail, ws })) {
      const to = await emailForMember(mid); if (!to) continue;
      await sendOnce(`csrem_${ws}_${mid}`, to, coachReminderEmail({ firstName: String(name(mid)).split(' ')[0], week: ws, link: `${SITE}/#coaching` }));
    }
  }
});

// Email admins when someone asks to join / link their profile (claims/{uid} becomes pending).
export const emailAdminsOnClaim = onDocumentWritten({ document: 'claims/{uid}', region: REGION }, async (event) => {
  const before = (event.data.before && event.data.before.data()) || null, after = (event.data.after && event.data.after.data()) || null;
  if (!after || after.status !== 'pending' || (before && before.status === 'pending')) return;
  const uid = event.params.uid;
  if (after.type === 'invite' || await matchingInvite(uid, after)) return;      // linked automatically, no admin needed
  const [p, m] = await Promise.all([db.doc('profiles/' + uid).get(), after.memberId ? db.doc('members/' + after.memberId).get() : null]);
  const to = await adminEmails('claimEmails');
  if (!to.length) return console.warn('mail: no admin emails for claim', uid);
  const msg = claimAdminEmail({ requester: p.exists ? p.data().name : '', type: after.type, memberName: m && m.exists ? m.data().displayName : '',
    firstName: after.firstName, lastName: after.lastName, programs: after.programs || [], email: after.email, phone: after.phone, memberNo: after.memberNo, note: after.note, at: after.at });
  await sendOnce(`claim_${uid}_${String(after.at || Date.now()).replace(/\W/g, '')}`, { bcc: to }, msg);
});

// Erg waitlist: when an erg booking is cancelled (deleted) or everyone leaves it before the session
// starts, give that erg to the first person waiting in the same group (Masters / Intermediate …)
// and email them. Waitlist entries live in waitlist/{sid}_{YYYYMMDD}_{memberId} {group, t}.
const people = b => [...(b.crew || []), b.cox].filter(Boolean);
// Ergs out of use: reported "can't be used" (issues, kind 'erg') or retired (ergs/{n} status 'retired').
async function ergsOutOfUse() {
  const [iss, ergs] = await Promise.all([db.collection('issues').where('kind', '==', 'erg').where('status', '==', 'open').get(), db.collection('ergs').get()]);
  const out = brokenErgSet(Object.fromEntries(iss.docs.map(d => [d.id, d.data()])));
  ergs.docs.forEach(d => { if (d.data().status === 'retired') out.add(+(d.data().number || d.id)); });
  return out;
}
// Move everyone booked on erg `n` (sessions not started yet, open erg) to a free erg. Session bookings get an edit note,
// so emailOnBookingEdit tells them; open-erg bookings get their own message. Nothing free → left as is (coaches see ⚠).
async function moveOffErg(n, why) {
  const out = await ergsOutOfUse(); out.add(n);
  const today = new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10), now = Date.now(), stamp = new Date().toISOString();
  const bk = await db.collection('bookings').where('date', '>=', today).get();
  const byKey = {};
  bk.docs.forEach(d => { const b = d.data(); if (b.erg && b.sessionId) (byKey[b.sessionId + '|' + b.date] ||= []).push({ id: d.id, ...b }); });
  for (const [key, list] of Object.entries(byKey)) {
    if (!list.some(b => b.erg === n)) continue;
    const [sid, date] = key.split('|'), sess = await db.doc('sessions/' + sid).get(); if (!sess.exists) continue;
    const s = sess.data(), occ = await db.doc('occurrences/' + sid + '_' + date.replace(/-/g, '')).get(), o = occ.exists ? occ.data() : {};
    if (o.cancelled || now >= bcTime(date, s.start).getTime()) continue;
    const progs = {};
    for (const b of list) { const mid = (b.crew || []).find(Boolean); if (mid && !progs[mid]) { const m = await db.doc('members/' + mid).get(); progs[mid] = m.exists ? (m.data().programs || []) : []; } }
    const moves = movesOffBroken({ groups: parseErgGroups(ergGroupsText(sid, s)), cap: o.capacity || s.capacity || 18, broken: out,
      bookings: list.map(b => ({ id: b.id, erg: b.erg, memberId: (b.crew || []).find(Boolean) })), programsOf: m => progs[m] || [],
      overflow: now >= bcTime(date, s.ergOpenTime || '12:00').getTime() });
    for (const mv of moves) if (mv.to) await db.doc('bookings/' + mv.id).update({ erg: mv.to, editedBy: 'portal', editedByName: 'The portal',
      editNote: `Erg ${mv.from} is ${why} – you've been moved to erg ${mv.to}.`, editedAt: stamp, updatedAt: stamp });
  }
  const oe = await db.collection('openErg').where('date', '>=', today).get(), byDate = {};
  oe.docs.forEach(d => (byDate[d.data().date] ||= []).push({ id: d.id, ...d.data() }));
  for (const list of Object.values(byDate)) for (const mv of openErgMoves({ list, broken: out })) {
    const b = list.find(x => x.id === mv.id); if (!mv.to || now >= bcTime(b.date, b.start).getTime()) continue;
    await db.doc('openErg/' + mv.id).update({ erg: mv.to, movedFrom: mv.from, updatedAt: stamp });
    const e = b.memberId ? await emailForMember(b.memberId) : null;
    if (e) await sendOnce(`ergmove_${mv.id}_${mv.from}`, { to: e }, { subject: `Open erg ${b.date}: you're now on erg ${mv.to}`,
      text: `Erg ${mv.from} is ${why}, so your open-erg booking on ${b.date} (${b.start}–${b.end}) has moved to erg ${mv.to}.\n\n${SITE}/#openerg`,
      html: `<p>Erg ${mv.from} is ${why}, so your open-erg booking on <b>${b.date}</b> (${b.start}–${b.end}) has moved to <b>erg ${mv.to}</b>.</p><p><a href="${SITE}/#openerg">Open erg</a></p>` });
  }
}
// An erg reported "can't be used", or retired → move people off it.
export const ergOutMoves = onDocumentWritten({ document: 'issues/{id}', region: REGION }, async (event) => {
  const b = event.data.before && event.data.before.exists ? event.data.before.data() : null, a = event.data.after && event.data.after.exists ? event.data.after.data() : null;
  const out = x => x && x.kind === 'erg' && x.status !== 'resolved' && x.severity === 'unsafe';
  if (out(a) && !out(b)) await moveOffErg(+a.erg, 'out of order');
});
export const ergRetireMoves = onDocumentWritten({ document: 'ergs/{id}', region: REGION }, async (event) => {
  const b = event.data.before && event.data.before.exists ? event.data.before.data() : null, a = event.data.after && event.data.after.exists ? event.data.after.data() : null;
  if (a && a.status === 'retired' && (!b || b.status !== 'retired')) await moveOffErg(+(a.number || event.params.id), 'no longer in use');
});

export const ergWaitlistPromote = onDocumentWritten({ document: 'bookings/{id}', region: REGION }, async (event) => {
  const before = (event.data.before && event.data.before.data()) || null, after = (event.data.after && event.data.after.data()) || null;
  if (!before || !before.erg || !before.sessionId || !before.date) return;
  if (!people(before).length || (after && people(after).length)) return;   // not a seat being freed
  const sid = before.sessionId, date = before.date, erg = before.erg, ymd = date.replace(/-/g, '');
  const [sess, occ] = await Promise.all([db.doc('sessions/' + sid).get(), db.doc('occurrences/' + sid + '_' + ymd).get()]);
  if (!sess.exists) return;
  const s = sess.data(), o = occ.exists ? occ.data() : {};
  if (s.type !== 'erg' || o.cancelled) return;
  if (Date.now() >= bcTime(date, s.start).getTime()) return;               // session already started
  if ((await ergsOutOfUse()).has(erg)) return;                              // broken / retired erg – nobody gets it
  const groups = parseErgGroups(ergGroupsText(sid, s));
  const overflow = Date.now() >= bcTime(date, s.ergOpenTime || '12:00').getTime();
  const cap = o.capacity || s.capacity || 0;
  const promoted = await db.runTransaction(async (tx) => {
    const [bk, wl] = await Promise.all([
      tx.get(db.collection('bookings').where('sessionId', '==', sid).where('date', '==', date)),
      tx.get(db.collection('waitlist').where('sessionId', '==', sid).where('date', '==', date))]);
    const live = bk.docs.map(d => d.data()).filter(b => people(b).length);
    if (live.some(b => b.erg === erg)) return null;                         // someone already took it
    if (cap && live.length >= cap) return null;
    const booked = new Set(live.flatMap(people));
    const entries = wl.docs.map(d => ({ ref: d.ref, ...d.data() }));
    const pick = pickPromotion({ groups, erg, entries, booked, overflow });
    if (!pick) return null;
    const m = await tx.get(db.doc('members/' + pick.memberId));
    const ref = db.collection('bookings').doc();
    tx.set(ref, { sessionId: sid, date, boatId: null, rig: '', crew: [pick.memberId], cox: null, open: false, notes: 'From the waitlist',
      erg, captain: pick.memberId, createdBy: (m.exists && m.data().linkedUser) || pick.by || null, at: new Date().toISOString(), fromWaitlist: true });
    tx.delete(pick.ref);
    entries.filter(e => booked.has(e.memberId)).forEach(e => tx.delete(e.ref));   // tidy: already booked
    return { memberId: pick.memberId, bookingId: ref.id, name: m.exists ? m.data().displayName : '' };
  });
  if (!promoted) return;
  console.log('waitlist: erg', erg, sid, date, '→', promoted.memberId);
  const to = await emailForMember(promoted.memberId);
  if (!to) return;
  await sendOnce(`waitlist_${promoted.bookingId}`, to, waitlistEmail({ firstName: (promoted.name || '').split(' ')[0], title: s.title || 'Erg session', date, start: s.start, end: s.end, erg,
    link: `https://vrc-rower-s-portal.web.app/#s-${sid}-${ymd}` }));
});

// ---------------------------------------------------------------------------------------------
// No-show / late-cancel fees (admins switch them on per program: feeRules/{programId}).
// See functions/fees.js for the rules. Fees live in fees/{late|noshow}_{sid}_{YYYYMMDD}_{memberId}.
const docsMap = snap => Object.fromEntries(snap.docs.map(d => [d.id, d.data()]));
const ymdOf = d => d.replace(/-/g, '');
async function memberName(id) { const m = await db.doc('members/' + id).get(); return m.exists ? (m.data().displayName || id) : id; }
async function programName(id) { const p = await db.doc('programs/' + id).get(); return p.exists ? (p.data().name || id) : id; }
async function isAdminUid(uid) {
  if (!uid) return false;
  if ((await db.doc('admins/' + uid).get()).exists) return true;
  const st = await db.doc('config/settings').get(); return st.exists && st.data().ownerUid === uid;
}

// 1) Late cancel: someone takes themselves out of a booking inside the late window.
//    Only the person who cancelled is charged (not crewmates of a captain who cancels the boat),
//    never when an admin removes someone. The fee stays "pending" until class time.
export const feeOnCancel = onDocumentWrittenWithAuthContext({ document: 'bookings/{id}', region: REGION }, async (event) => {
  const before = (event.data.before && event.data.before.data()) || null, after = (event.data.after && event.data.after.data()) || null;
  if (!before || !before.sessionId || !before.date) return;
  const left = people(before).filter(m => !(after ? people(after) : []).includes(m));
  if (!left.length) return;
  const now = Date.now();
  const sess = await db.doc('sessions/' + before.sessionId).get(); if (!sess.exists) return;
  const s = sess.data();
  const rules = { [s.programId]: (await db.doc('feeRules/' + s.programId).get()).data() };
  const rule = ruleOf(rules, s.programId); if (!rule) return;
  const hrs = lateCancel(rule, before.date, s, now); if (hrs == null) return;
  const occ = await db.doc('occurrences/' + before.sessionId + '_' + ymdOf(before.date)).get();
  if (occ.exists && occ.data().cancelled) return;                       // the class itself was cancelled
  // who did it?
  const uid = event.authId || null;
  let actor = null;
  if (uid) { const a = await db.doc('accounts/' + uid).get(); actor = a.exists ? a.data().memberId : null; }
  let charge;
  if (actor) charge = left.filter(m => m === actor);                    // only your own spot
  else if (uid && await isAdminUid(uid)) charge = [];                   // an admin removed them
  else if (!uid && event.authType === 'system') charge = [];            // the portal itself
  else charge = left.length === 1 ? left : [];                          // unknown: single-person cancel
  if (!charge.length) return;
  const snap = await db.collection('bookings').where('sessionId', '==', before.sessionId).where('date', '==', before.date).get();
  const snapshot = [...new Set(snap.docs.flatMap(d => people(d.data())))];
  const pname = await programName(s.programId);
  for (const m of charge) {
    if (snapshot.includes(m)) continue;                                 // still booked (moved boats)
    const id = `late_${before.sessionId}_${ymdOf(before.date)}_${m}`;
    try {
      await db.doc('fees/' + id).create({ memberId: m, memberName: await memberName(m), type: 'late', programId: s.programId, program: pname,
        sessionId: before.sessionId, sessionTitle: s.title || '', date: before.date, start: s.start || '', amount: rule.lateFee, hoursBefore: hrs,
        lateHours: rule.lateHours, closeMin: rule.closeMin, status: 'pending', snapshot, at: new Date(now).toISOString(), by: uid });
    } catch (e) { /* already has one for this class */ }
  }
});

// 2) Every 10 minutes: once a class has closed (start + closeMin), settle its pending late cancels and
//    charge no-shows from the coach's check-in. Each class is handled once (feeRuns/{sid}_{YYYYMMDD}).
async function feeSweep(now = Date.now()) {
  const rules = docsMap(await db.collection('feeRules').get());
  if (!Object.values(rules).some(r => r.enabled)) return { classes: 0 };
  const sessions = docsMap(await db.collection('sessions').get());
  const today = bcToday(now), dates = [addDays(today, -2), addDays(today, -1), today];
  let n = 0;
  for (const [sid, s] of Object.entries(sessions)) {
    const rule = ruleOf(rules, s.programId);
    if (!rule || s.active === false || !s.start) continue;
    for (const d of dates.filter(x => dow(x) === (s.weekday ?? -1))) {
      if (now < closeMs(d, s, rule)) continue;
      const runRef = db.doc(`feeRuns/${sid}_${ymdOf(d)}`), run = (await runRef.get()).data() || {};
      if (run.done) continue;
      n++;
      const occ = (await db.doc(`occurrences/${sid}_${ymdOf(d)}`).get()).data() || {};
      const pend = await db.collection('fees').where('sessionId', '==', sid).where('date', '==', d).where('status', '==', 'pending').get();
      if (occ.cancelled) {
        await Promise.all(pend.docs.map(f => f.ref.update({ status: 'waived', waiveNote: 'Class cancelled', updatedAt: new Date().toISOString() })));
        await runRef.set({ done: true, cancelled: true, at: new Date().toISOString(), sessionId: sid, date: d }); continue;
      }
      const bk = await db.collection('bookings').where('sessionId', '==', sid).where('date', '==', d).get();
      const booked = [...new Set(bk.docs.flatMap(x => people(x.data())))];
      if (!run.lateDone) {
        for (const r of resolveLate(pend.docs.map(f => ({ id: f.id, ...f.data() })), booked))
          await db.doc('fees/' + r.id).update(r.status === 'waived'
            ? { status: 'waived', waiveNote: r.rebooked ? 'Booked back in' : 'Spot filled by ' + await memberName(r.filledBy), updatedAt: new Date().toISOString() }
            : { status: 'charged', updatedAt: new Date().toISOString() });
        await runRef.set({ lateDone: true, sessionId: sid, date: d }, { merge: true });
      }
      if (!(rule.noShowFee > 0)) { await runRef.set({ done: true, at: new Date().toISOString() }, { merge: true }); continue; }
      const att = await db.doc(`attendance/${sid}_${ymdOf(d)}`).get();
      const ns = noShows(booked, att.exists ? att.data() : null);
      if (ns == null) {                                     // no check-in yet: wait until the day is over
        if (d < today) await runRef.set({ done: true, noAttendance: true, booked: booked.length, programId: s.programId, at: new Date().toISOString() }, { merge: true });
        continue;
      }
      const pname = await programName(s.programId);
      for (const m of ns) {
        try {
          await db.doc(`fees/noshow_${sid}_${ymdOf(d)}_${m}`).create({ memberId: m, memberName: await memberName(m), type: 'noshow', programId: s.programId, program: pname,
            sessionId: sid, sessionTitle: s.title || '', date: d, start: s.start || '', amount: rule.noShowFee, closeMin: rule.closeMin, lateHours: rule.lateHours,
            status: 'charged', at: new Date().toISOString() });
        } catch (e) { /* exists */ }
      }
      await runRef.set({ done: true, noShows: ns.length, booked: booked.length, at: new Date().toISOString() }, { merge: true });
    }
  }
  return { classes: n };
}
export const feeSweepEvery10 = onSchedule({ schedule: 'every 10 minutes', region: REGION, timeZone: 'Etc/GMT+7' }, () => feeSweep());

// 3) A coach corrects check-in after a no-show fee → remove it.
export const feeOnAttendance = onDocumentWritten({ document: 'attendance/{id}', region: REGION }, async (event) => {
  const a = event.data.after && event.data.after.data(); if (!a) return;
  const fees = await db.collection('fees').where('sessionId', '==', a.sessionId).where('date', '==', a.date).where('type', '==', 'noshow').where('status', '==', 'charged').get();
  for (const f of fees.docs) {
    const mk = (a.marks || {})[f.data().memberId];
    if (mk === 'present' || mk === 'late') await f.ref.update({ status: 'waived', waiveNote: 'Checked in by coach', updatedAt: new Date().toISOString() });
  }
});

// 4) Emails to the member: when a fee becomes "charged", and when a charged fee is removed.
export const feeEmails = onDocumentWritten({ document: 'fees/{id}', region: REGION }, async (event) => {
  const before = event.data.before && event.data.before.data(), f = event.data.after && event.data.after.data();
  if (!f || (before && before.status === f.status)) return;
  const first = String(f.memberName || '').split(' ')[0];
  const to = await emailForMember(f.memberId); if (!to) return;
  if (f.status === 'charged')
    await sendOnce(`fee_${event.params.id}${before && before.status === 'waived' ? '_' + Date.now() : ''}`, to,
      feeEmail({ firstName: first, type: f.type, amount: f.amount, title: f.sessionTitle, date: f.date, start: f.start, hoursBefore: f.hoursBefore, lateHours: f.lateHours, closeMin: f.closeMin }));
  else if (f.status === 'waived' && before && before.status === 'charged')
    await sendOnce(`feewaived_${event.params.id}_${Date.now()}`, to, feeWaivedEmail({ firstName: first, type: f.type, amount: f.amount, title: f.sessionTitle, date: f.date }));
});

// 5) Weekly report to admins (Sunday 8 PM Vancouver time, Monday–Sunday), or on request to one admin.
async function buildFeeReport(now = Date.now()) {
  const { from, to } = weekOf(now);
  const fees = (await db.collection('fees').where('date', '>=', from).where('date', '<=', to).get()).docs.map(d => d.data());
  const runs = (await db.collection('feeRuns').where('noAttendance', '==', true).get()).docs.map(d => d.data()).filter(r => r.date >= from && r.date <= to);
  const sessions = docsMap(await db.collection('sessions').get()), programs = docsMap(await db.collection('programs').get());
  const missing = runs.map(r => ({ date: r.date, sessionTitle: (sessions[r.sessionId] || {}).title || r.sessionId, program: (programs[r.programId] || {}).name || r.programId || '', booked: r.booked || 0 }));
  return weeklyReport({ fees, missing, from, to });
}
export const feeWeeklyReport = onSchedule({ schedule: '0 20 * * 0', region: REGION, timeZone: 'Etc/GMT+7' }, async () => {
  const rules = docsMap(await db.collection('feeRules').get());
  if (!Object.values(rules).some(r => r.enabled)) return;
  const r = await buildFeeReport();
  const bcc = await adminEmails('feeReports'); if (!bcc.length) return;
  await sendOnce(`feereport_${weekOf(Date.now()).from}`, { bcc }, feeReportEmail(r));
});
export const feeReportOnRequest = onDocumentWritten({ document: 'feeReports/request', region: REGION }, async (event) => {
  const q = event.data.after && event.data.after.data(); if (!q || !q.by) return;
  if (!(await isAdminUid(q.by))) return;
  const to = await memberEmail(q.by, null); if (!to) return;
  await sendOnce(`feereport_req_${Date.now()}`, to, feeReportEmail(await buildFeeReport()));
});

// ---------------------------------------------------------------------------------------------
// Invitations: an admin creates invites/{token} {memberId, email, expiresAt, status:'pending'} from the
// portal → we email a one-time link (SITE/?invite=token). The invitee signs in; the app writes their own
// claims/{uid} {type:'invite', invite:token} and we link the account (same steps as approving a request).
// Fallback: a normal "This is me" request for a member with a pending invite to the same email is
// linked automatically too (e.g. they opened the link on another device).
export const inviteOnCreate = onDocumentCreated({ document: 'invites/{token}', region: REGION }, async (event) => {
  const v = event.data.data(); if (!v || v.status !== 'pending' || !validEmail(v.email)) return;
  const m = await db.doc('members/' + v.memberId).get(); if (!m.exists) return;
  const md = m.data();
  const expires = new Date(v.expiresAt).toLocaleDateString('en-CA', { timeZone: 'Etc/GMT+7', month: 'long', day: 'numeric' });
  const r = await sendOnce(`invite_${event.params.token}`, v.email, inviteEmail({ firstName: md.firstName, memberName: md.displayName, programs: md.programs || [],
    link: `${SITE}/?invite=${event.params.token}`, inviter: v.byName, expires }));
  if (r === false) await event.data.ref.update({ mailError: 'the email could not be sent (see Recent emails)' }).catch(() => {});
});

async function authEmail(uid) { try { return String((await getAuth().getUser(uid)).email || '').toLowerCase(); } catch (e) { return ''; } }
async function matchingInvite(uid, claim) {
  if (!claim || claim.type !== 'existing' || !claim.memberId) return null;
  const email = await authEmail(uid); if (!email) return null;
  const q = await db.collection('invites').where('memberId', '==', claim.memberId).where('email', '==', email).where('status', '==', 'pending').get();
  const now = new Date().toISOString();
  const d = q.docs.find(x => (x.data().expiresAt || '') > now);
  return d ? { ref: d.ref, ...d.data() } : null;
}
export const inviteRedeem = onDocumentWritten({ document: 'claims/{uid}', region: REGION }, async (event) => {
  const c = event.data.after && event.data.after.data(); if (!c || c.status !== 'pending') return;
  const uid = event.params.uid, claimRef = event.data.after.ref;
  let inv = null;
  const fail = msg => claimRef.update({ status: 'invite_failed', inviteError: msg });
  if (c.type === 'invite') {
    if (!c.invite || !/^[A-Za-z0-9_-]{20,80}$/.test(c.invite)) return fail('the link is incomplete');
    const s = await db.doc('invites/' + c.invite).get();
    if (!s.exists) return fail('the link isn’t recognised');
    inv = { ref: s.ref, ...s.data() };
    if (inv.status === 'used') return fail(inv.usedBy === uid ? 'it was already used' : 'it has already been used');
    if (inv.status !== 'pending') return fail('it was withdrawn');
    if ((inv.expiresAt || '') < new Date().toISOString()) return fail('it has expired – ask an admin to send a new one');
  } else {
    inv = await matchingInvite(uid, c); if (!inv) return;
  }
  const mid = inv.memberId, mRef = db.doc('members/' + mid);
  const [m, acct, priv, prefs] = await Promise.all([mRef.get(), db.doc('accounts/' + uid).get(), db.doc('memberPrivate/' + mid).get(), db.doc('memberPrefs/' + mid).get()]);
  if (!m.exists) return fail('that member profile no longer exists');
  if (m.data().linkedUser && m.data().linkedUser !== uid) return fail('that member profile is already linked to another account');
  if (acct.exists && acct.data().memberId !== mid) return fail('this sign-in is already linked to a different member');
  const now = new Date().toISOString(), md = m.data();
  const b = db.batch();
  b.update(mRef, { linkedUser: uid, linkedAt: now, updatedAt: now, ...(md.status === 'inactive' ? { status: 'active' } : {}) });
  const p = priv.exists ? priv.data() : {};
  b.set(db.doc('memberPrivate/' + uid), { ...p, email: p.email || inv.email, updatedAt: now });
  if (priv.exists) b.delete(priv.ref);
  if (prefs.exists) { b.set(db.doc('memberPrefs/' + uid), prefs.data()); b.delete(prefs.ref); }
  b.set(db.doc('accounts/' + uid), { memberId: mid, linkedAt: now, via: 'invite' });
  if (md.siteAdmin) b.set(db.doc('admins/' + uid), { memberId: mid, since: now });
  b.update(inv.ref, { status: 'used', usedBy: uid, usedAt: now });
  b.delete(claimRef);
  await b.commit();
  console.log('invite: linked', uid, '→', mid);
});

// ---------------------------------------------------------------------------------------------
// Boats away on trips: when a regatta takes boats out of booking (boatHolds/{id}), email every crew that already
// booked one of those boats in the away window, once per booking and boat, asking them to switch boats.
export const emailOnBoatHold = onDocumentWritten({ document: 'boatHolds/{id}', region: REGION }, async (event) => {
  const h = event.data.after && event.data.after.data(); if (!h || !(h.boatIds || []).length || !h.from || !h.to) return;
  const today = new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10);
  const from = h.from > today ? h.from : today; if (from > h.to) return;
  const bk = await db.collection('bookings').where('date', '>=', from).where('date', '<=', h.to).get();
  for (const d of bk.docs) {
    const b = d.data(); if (!b.boatId || !h.boatIds.includes(b.boatId)) continue;
    const who = people(b); if (!who.length) continue;
    const [boat, sess] = await Promise.all([db.doc('boats/' + b.boatId).get(), db.doc('sessions/' + b.sessionId).get()]);
    const bcc = (await Promise.all(who.map(emailForMember))).filter(Boolean); if (!bcc.length) continue;
    const s = sess.exists ? sess.data() : {};
    await sendOnce(`boataway_${event.params.id}_${d.id}_${b.boatId}`, { bcc, label: 'crew' }, boatAwayEmail({ boat: boat.exists ? boat.data().name : 'your boat', regatta: h.name || 'a regatta',
      date: b.date, session: s.title || 'your session', from: h.from, to: h.to, link: `${SITE}/#s-${b.sessionId}-${b.date.replace(/-/g, '')}` }));
  }
});

// ---------------------------------------------------------------------------------------------
// A boat goes Do Not Row / Long-term repair: message every crew booked in it for a session that hasn't started yet,
// with free boats of the same rig for that session (not booked, not away at a regatta, not in scheduled maintenance).
export const emailOnBoatOut = onDocumentUpdated({ document: 'boats/{id}', region: REGION }, async (event) => {
  const before = event.data.before.data() || {}, boat = event.data.after.data() || {}, id = event.params.id;
  if (!isOut(boat.status) || isOut(before.status)) return;            // only the change from usable → out of service
  const now = Date.now() - 7 * 3600e3, today = new Date(now).toISOString().slice(0, 10), hm = new Date(now).toISOString().slice(11, 16);
  const bk = { docs: (await db.collection('bookings').where('boatId', '==', id).get()).docs.filter(d => (d.data().date || '') >= today) };   // no composite index needed
  if (!bk.docs.length) return;
  const boats = Object.fromEntries((await db.collection('boats').get()).docs.map(d => [d.id, d.data()]));
  for (const d of bk.docs) {
    const b = d.data(), who = people(b); if (!who.length) continue;
    const sess = await db.doc('sessions/' + b.sessionId).get(); const s = sess.exists ? sess.data() : {};
    if (b.date === today && s.start && s.start <= hm) continue;        // already on the water
    const occ = await db.doc(`occurrences/${b.sessionId}_${b.date.replace(/-/g, '')}`).get();
    if (occ.exists && occ.data().cancelled) continue;
    const [same, holds, jobs] = await Promise.all([
      db.collection('bookings').where('sessionId', '==', b.sessionId).where('date', '==', b.date).get(),
      db.collection('boatHolds').where('to', '>=', b.date).get(),
      db.collection('maintJobs').where('date', '==', b.date).get()]);
    const unavailable = [...same.docs.map(x => x.data().boatId),
      ...holds.docs.filter(x => (x.data().from || '') <= b.date).flatMap(x => x.data().boatIds || []),
      ...jobs.docs.map(x => x.data()).filter(j => j.status === 'scheduled' && (!s.start || !j.start || (j.start < (s.end || '23:59') && (j.end || '23:59') > s.start))).map(j => j.boatId)].filter(Boolean);
    const alts = altBoats({ boats, rig: b.rig || boat.currentRig, seats: boat.seats, unavailable, exclude: id });
    const bcc = (await Promise.all(who.map(emailForMember))).filter(Boolean); if (!bcc.length) continue;
    const capt = b.captain ? await db.doc('members/' + b.captain).get() : null;
    await sendOnce(`boatout_${d.id}_${id}_${event.id}`, { bcc, label: 'crew' }, boatOutEmail({ boat: boat.name || 'your boat', status: boat.status, reason: boat.statusNote || '',
      session: s.title || 'your session', date: b.date, start: s.start || '', rig: b.rig || boat.currentRig || '', alts,
      captain: capt && capt.exists ? String(capt.data().displayName || '') : '', link: `${SITE}/#s-${b.sessionId}-${b.date.replace(/-/g, '')}` }));
  }
});

// ---------------------------------------------------------------------------------------------
// Regattas for members. regattas/{id} is admin/committee-only; when it's published we mirror the member-facing part
// to regattaPublic/{id} (no fees, costs or files). Shift sign-ups (shiftSignups/{rid}_{shiftId}_{memberId}) get a
// calendar invite by email; changing a shift's time re-sends it with a higher SEQUENCE so calendars update the event,
// and a removed shift sends a cancellation.
const PUBLIC_KEYS = ['name', 'start', 'end', 'location', 'link', 'status', 'entryDeadline', 'shifts', 'recommended', 'pub'];
function publicOf(r) {
  const o = {}; PUBLIC_KEYS.forEach(k => { if (r[k] !== undefined) o[k] = r[k]; });
  o.entries = (r.entries || []).map(({ fee, ...e }) => e);
  o.updatedAt = new Date().toISOString();
  return o;
}
async function shiftMail(rid, r, shift, memberId, method, note) {
  const to = await emailForMember(memberId); if (!to) return;
  const m = await db.doc('members/' + memberId).get(); const first = m.exists ? String(m.data().displayName || '').split(' ')[0] : '';
  const kind = SHIFT_KINDS[shift.kind] || shift.label || 'Shift';
  const where = shift.place === 'venue' ? (r.location || 'the regatta venue') : 'VRC';
  const ics = shiftIcs({ uid: `shift-${rid}-${shift.id}-${memberId}@vrc-portal`, sequence: shift.version || 0, method, date: shift.date, start: shift.start, end: shift.end,
    summary: `${kind} – ${r.name}`, location: where, description: (shift.notes || '') + `\n${SITE}/#regatta-${rid}`, organizer: (smtpSettings() || {}).user || undefined, attendee: to });
  const v = shift.version || 0;
  await sendOnce(`shift_${rid}_${shift.id}_${memberId}_${method}_v${v}`, to, {
    ...shiftEmail({ firstName: first, kind, regatta: r.name, date: shift.date, start: shift.start, end: shift.end, where, notes: shift.notes, method, note, link: `${SITE}/#regatta-${rid}` }),
    icalEvent: { method: method.toLowerCase(), filename: 'shift.ics', content: ics } });
}
export const regattaMirror = onDocumentWritten({ document: 'regattas/{id}', region: REGION }, async (event) => {
  const rid = event.params.id, before = event.data.before && event.data.before.data(), r = event.data.after && event.data.after.data();
  const pubRef = db.doc('regattaPublic/' + rid);
  if (!r || !(r.pub && r.pub.published)) { await pubRef.delete().catch(() => {}); return; }
  await pubRef.set(publicOf(r));
  if (!before) return;
  const ch = shiftChanges(before.shifts || [], r.shifts || []);
  if (!ch.changed.length && !ch.removed.length) return;
  const sign = await db.collection('shiftSignups').where('regattaId', '==', rid).get();
  for (const d of sign.docs) {
    const x = d.data(), c = ch.changed.find(s => s.id === x.shiftId), gone = ch.removed.find(s => s.id === x.shiftId);
    if (c) await shiftMail(rid, r, c, x.memberId, 'REQUEST', 'The time or place of this shift has changed – your calendar has been updated.');
    if (gone) { await shiftMail(rid, r, { ...gone, version: (gone.version || 0) + 1 }, x.memberId, 'CANCEL', 'This shift has been cancelled.'); await d.ref.delete(); }
  }
});
export const shiftSignupInvite = onDocumentWritten({ document: 'shiftSignups/{id}', region: REGION }, async (event) => {
  const before = event.data.before && event.data.before.data(), after = event.data.after && event.data.after.data();
  const x = after || before; if (!x || !x.regattaId) return;
  const r = (await db.doc('regattaPublic/' + x.regattaId).get()).data(); if (!r) return;
  const shift = (r.shifts || []).find(s => s.id === x.shiftId); if (!shift) return;
  if (after && !before) await shiftMail(x.regattaId, r, shift, x.memberId, 'REQUEST', x.kind === 'group' ? 'A crewmate signed you up for this shift.' : x.kind === 'sub' ? 'You’re covering this shift as a substitute.' : '');
  if (before && !after) await shiftMail(x.regattaId, r, { ...shift, version: (shift.version || 0) + 1 }, x.memberId, 'CANCEL', 'You’re no longer on this shift.');
});
// Daily 08:00 (UTC-7): entry-deadline reminders to admins + regatta committee (7 and 2 days before), and a reminder
// the day before each shift to everyone signed up.
export const regattaReminders = onSchedule({ schedule: '0 8 * * *', region: REGION, timeZone: 'Etc/GMT+7' }, async () => {
  const today = new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10);
  const add = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const regs = await db.collection('regattas').get();
  let committee = null;
  for (const d of regs.docs) {
    const r = d.data();
    for (const n of [7, 2]) if (r.entryDeadline && r.entryDeadline === add(today, n)) {
      if (!committee) {
        const mem = await db.collection('members').where('roles', 'array-contains', 'regatta').get();
        committee = [...new Set([...(await adminEmails('regattaEmails')), ...(await Promise.all(mem.docs.map(x => emailForMember(x.id)))).filter(Boolean)])];
      }
      if (committee.length) await sendOnce(`deadline_${d.id}_${n}`, { bcc: committee, label: 'regatta committee' }, deadlineEmail({ regatta: r.name, deadline: r.entryDeadline, days: n, entries: (r.entries || []).length, link: `${SITE}/#regatta-${d.id}` }));
    }
    const tomorrow = add(today, 1);
    for (const sh of (r.shifts || []).filter(x => x.date === tomorrow)) {
      const sign = await db.collection('shiftSignups').where('regattaId', '==', d.id).where('shiftId', '==', sh.id).get();
      for (const x of sign.docs) {
        const to = await emailForMember(x.data().memberId); if (!to) continue;
        await sendOnce(`shiftrem_${d.id}_${sh.id}_${x.data().memberId}_${sh.date}`, to, shiftReminderEmail({ kind: SHIFT_KINDS[sh.kind] || 'Shift', regatta: r.name, date: sh.date, start: sh.start, end: sh.end,
          where: sh.place === 'venue' ? (r.location || 'the venue') : 'VRC', notes: sh.notes, link: `${SITE}/#regatta-${d.id}` }));
      }
    }
  }
});

// ---------------------------------------------------------------------------------------------
// Maintenance teams: remind each team a week before a round is due and 3 days after if not done.
// Program-owned teams (Novice, Juniors) go to that program's coaches instead of a crew.
export const maintReminders = onSchedule({ schedule: '10 8 * * *', region: REGION, timeZone: 'Etc/GMT+7' }, async () => {
  const today = new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10);
  const cfgDoc = await db.doc('appSettings/maintenance').get(); if (!cfgDoc.exists) return;
  const cfg = cfgDoc.data(); const rounds = cfg.rounds || [];
  const teams = (await db.collection('maintTeams').where('season', '==', cfg.season || '').get()).docs.map(d => ({ id: d.id, ...d.data() }));
  const done = new Set((await db.collection('maintDone').get()).docs.map(d => d.id));
  const todo = remindersDue(rounds, teams, done, today);
  if (!todo.length) return;
  const progs = Object.fromEntries((await db.collection('programs').get()).docs.map(d => [d.data().name, d.id]));
  for (const x of todo) {
    const t = teams.find(y => y.id === x.teamId), r = rounds.find(y => y.id === x.roundId), roundNo = rounds.indexOf(r) + 1;
    let ids = t.crew || [];
    if (t.programOwned && progs[t.program]) ids = (await db.collection('members').where('coachPrograms', 'array-contains', progs[t.program]).get()).docs.map(d => d.id);
    const names = [];
    for (const mid of t.crew || []) { const m = await db.doc('members/' + mid).get(); if (m.exists) names.push(m.data().displayName); }
    const emails = [...new Set((await Promise.all(ids.map(emailForMember))).filter(Boolean).map(e => e.toLowerCase()))];
    if (!emails.length) continue;
    await sendOnce(`maint_${x.kind}_${t.id}_${r.id}_${r.due}`, { bcc: emails, label: t.label },
      maintReminderEmail({ label: t.label, roundNo, due: r.due, late: x.kind === 'late', crew: names, link: `${SITE}/#maintenance` }));
  }
});
// Parts requests go to members with the Inventory team role (admins if nobody has it yet).
export const partsRequestEmail = onDocumentCreated({ document: 'partsRequests/{id}', region: REGION }, async (event) => {
  const p = event.data && event.data.data(); if (!p) return;
  const inv = (await db.collection('members').where('roles', 'array-contains', 'inventory').get()).docs.map(d => d.id);
  let emails = (await Promise.all(inv.map(emailForMember))).filter(Boolean);
  if (!emails.length) emails = await adminEmails('issueEmails');
  if (!emails.length) return;
  let what = p.equipment || '';
  if (p.boatId) { const b = await db.doc('boats/' + p.boatId).get(); what = b.exists ? b.data().name : p.boatId; }
  const who = p.memberId ? ((await db.doc('members/' + p.memberId).get()).data() || {}).displayName || 'A member' : 'A member';
  await sendOnce('parts_' + event.params.id, { bcc: [...new Set(emails.map(e => e.toLowerCase()))], label: 'inventory team' },
    partsEmail({ who, what: what || 'general', item: p.item, qty: p.qty, urgency: p.urgency, notes: p.notes, link: `${SITE}/#maintenance` }));
});

// ---------------------------------------------------------------------------------------------
// Program registrations. registrations/{id} {memberId, program, season, start, end, paidThrough?, endedOn?, endReason?}
// → members/{id} gets {regs, programs (current), bookableFrom, bookableUntil} – the app and the security rules use these.
// Ending a registration early cancels the member's bookings after that date (no fee) and emails them.
const todayBC = () => new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10);
async function syncMember(mid, today = todayBC()) {
  const regs = (await db.collection('registrations').where('memberId', '==', mid).get()).docs.map(d => d.data());
  const sum = summarize(regs, today), ref = db.doc('members/' + mid), m = await ref.get();
  if (!m.exists) return;
  const cur = m.data(), same = JSON.stringify([cur.regs || [], cur.programs || [], cur.bookableFrom ?? null, cur.bookableUntil ?? null]) === JSON.stringify([sum.regs, sum.programs, sum.bookableFrom, sum.bookableUntil]);
  if (!same) await ref.update({ ...sum, regsAt: new Date().toISOString() });
}
async function cancelAfter(mid, after, why) {
  const out = [], now = new Date().toISOString();
  const bk = await db.collection('bookings').where('date', '>', after).get();
  for (const d of bk.docs) {
    const b = d.data(); if (!people(b).includes(mid)) continue;
    // a waived fee record first, so the late-cancel check never charges for this
    await db.doc(`fees/late_${b.sessionId}_${b.date.replace(/-/g, '')}_${mid}`).create({ memberId: mid, type: 'late', sessionId: b.sessionId, date: b.date, amount: 0, status: 'waived', waiveNote: why, at: now }).catch(() => {});
    const crew = (b.crew || []).map(x => x === mid ? null : x), cox = b.cox === mid ? null : b.cox;
    if (!crew.some(Boolean) && !cox) await d.ref.delete(); else await d.ref.update({ crew, cox, open: true, updatedAt: now });
    const s = await db.doc('sessions/' + b.sessionId).get();
    out.push(`${b.date} – ${s.exists ? s.data().title : 'session'}`);
  }
  for (const col of ['openErg', 'waitlist']) {
    const q = await db.collection(col).where('memberId', '==', mid).get();
    for (const d of q.docs) if ((d.data().date || '') > after) { await d.ref.delete(); if (col === 'openErg') out.push(`${d.data().date} – Open erg`); }
  }
  return out.sort();
}
export const registrationSync = onDocumentWritten({ document: 'registrations/{id}', region: REGION }, async (event) => {
  const before = event.data.before && event.data.before.data(), after = event.data.after && event.data.after.data();
  const mid = (after || before).memberId; if (!mid) return;
  await syncMember(mid);
  if (after && after.endedOn && (!before || before.endedOn !== after.endedOn)) {
    const cutoff = effectiveEnd(after);
    // only cancel if no other registration still covers those dates
    const m = (await db.doc('members/' + mid).get()).data() || {};
    const keepUntil = m.bookableUntil && m.bookableUntil > cutoff ? m.bookableUntil : cutoff;
    const cancelled = await cancelAfter(mid, keepUntil, 'Registration ended');
    const to = await emailForMember(mid);
    if (to && !after.moved) await sendOnce(`regend_${event.params.id}_${after.endedOn}`, to, regEndedEmail({ firstName: String(m.displayName || '').split(' ')[0], program: after.program, season: after.season, endedOn: after.endedOn, cancelled, link: SITE + '/#me' }));
  }
});
async function syncAll() {
  const today = todayBC(), regs = (await db.collection('registrations').get()).docs.map(d => d.data());
  const by = {}; regs.forEach(r => (by[r.memberId] = by[r.memberId] || []).push(r));
  const members = await db.collection('members').get();
  let n = 0;
  for (const m of members.docs) {
    const sum = summarize(by[m.id] || [], today), cur = m.data();
    if (JSON.stringify([cur.regs || [], cur.programs || [], cur.bookableFrom ?? null, cur.bookableUntil ?? null]) !== JSON.stringify([sum.regs, sum.programs, sum.bookableFrom, sum.bookableUntil])) { await m.ref.update({ ...sum, regsAt: new Date().toISOString() }); n++; }
  }
  return n;
}
// Every night (dates move on: paid-through dates lapse, new seasons start) and when an admin asks.
export const registrationsNightly = onSchedule({ schedule: '15 3 * * *', region: REGION, timeZone: 'Etc/GMT+7', timeoutSeconds: 300 }, async () => { console.log('registrations: updated', await syncAll()); });
export const registrationsOnRequest = onDocumentWritten({ document: 'regJobs/request', region: REGION, timeoutSeconds: 300 }, async (event) => {
  if (!event.data.after || !event.data.after.exists) return;
  const n = await syncAll();
  await db.doc('regJobs/state').set({ at: new Date().toISOString(), updated: n });
});
