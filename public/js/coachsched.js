// Coach schedule – pure logic shared by the portal (public/js/coachsched.js) and the server (functions/coachsched.js).
// The two files must stay identical (tests/coachsched.test.mjs checks). No Firestore, no DOM.
//
// Data: sessions {sid: {programId, weekday 0=Mon, start "HH:MM", end, type, active, title}}
//       (sessions may have coachId = the default coach: a member id, used every week unless that date has a coachSlots doc)
//       occ {"<sid>_<YYYYMMDD>": {cancelled}}           coachSlots {"<sid>_<YYYYMMDD>": {sessionId, date, programId, coach}}
//       coachAvail {memberId: {dates: {"<sid>_<YYYYMMDD>": "yes"|"no"}, away: [{from, to, note}]}}
//       subRequests {id: {slotId, sessionId, date, from, to ("any"|memberId), status open|accepted|taken|stale|cancelled}}
// BC is on UTC-7 all year (since Nov 2026), so times are turned into instants with a fixed -07:00.

export const addDays = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
export const weekdayOf = d => (new Date(d + 'T12:00:00Z').getUTCDay() + 6) % 7;
export const weekStart = d => addDays(d, -weekdayOf(d));
export const slotKey = (sid, d) => sid + '_' + d.replace(/-/g, '');
export const startMs = (d, hm) => Date.parse(`${d}T${hm || '00:00'}:00-07:00`);
const toMin = hm => { const [h, m] = String(hm || '0:0').split(':').map(Number); return h * 60 + (m || 0); };

// Every session that runs between `from` and `from + days - 1` (inactive and cancelled ones left out).
export function occurrences(sessions, occ, from, days) {
  const out = [];
  for (let i = 0; i < days; i++) {
    const d = addDays(from, i), wd = weekdayOf(d);
    for (const [sid, s] of Object.entries(sessions || {})) {
      if (!s || s.active === false || +s.weekday !== wd) continue;
      if ((occ || {})[slotKey(sid, d)] && occ[slotKey(sid, d)].cancelled) continue;
      out.push({ sid, date: d, key: slotKey(sid, d), programId: s.programId, start: s.start, end: s.end, title: s.title || '' });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || String(a.start).localeCompare(String(b.start)));
}

// "yes" | "no" | null: a coach's own mark for one session, with away time counting as "no".
export function availOf(avail, mid, sid, d) {
  const a = (avail || {})[mid] || {};
  if ((a.away || []).some(r => r && r.from <= d && d <= (r.to || r.from))) return 'no';
  const v = (a.dates || {})[slotKey(sid, d)];
  return v === 'yes' || v === 'no' ? v : null;
}

// Who coaches one occurrence ({sid, key}): that date's coachSlots doc wins – its coach, or nobody if it was cleared;
// otherwise the session's default coach (sessions.coachId). Returns a member id or null.
export function coachFor(sessions, slots, o) {
  const sl = (slots || {})[o.key];
  if (sl && Object.prototype.hasOwnProperty.call(sl, 'coach')) return sl.coach || null;
  return ((sessions || {})[o.sid] || {}).coachId || null;
}
// true when the coach for that date comes from the session's default (no change made for that date)
export const isDefaultCoach = (sessions, slots, o) => !Object.prototype.hasOwnProperty.call((slots || {})[o.key] || {}, 'coach') && !!((sessions || {})[o.sid] || {}).coachId;

// The coach typed on the session ("Coach" on Edit session) or on one date ("Edit this date") – a name, not a sign-up.
// A session with one of these is covered even when nobody has signed up for it on the Coach schedule.
export function namedCoach(sessions, occ, o) {
  return String(((occ || {})[o.key] || {}).coach || ((sessions || {})[o.sid] || {}).coach || '').trim();
}

// Things admins should know about, for sessions starting between now and `days` ahead.
//  nocoach – no coach and it starts within 48 h · clash – a coach on two overlapping sessions the same day
//  away – the assigned coach marked themselves away / not available · sub – a sub request nobody took, < 24 h to go
export function scheduleIssues({ sessions, occ, slots, avail, subs, nowMs, days = 14 }) {
  const today = new Date(nowMs - 7 * 3600e3).toISOString().slice(0, 10);
  const list = occurrences(sessions, occ, today, days).filter(o => startMs(o.date, o.start) > nowMs);
  const out = [], coachOf = o => coachFor(sessions, slots, o);
  for (const o of list) {
    const c = coachOf(o), h = (startMs(o.date, o.start) - nowMs) / 3600e3;
    if (!c && !namedCoach(sessions, occ, o) && h <= 48) out.push({ kind: 'nocoach', key: o.key, sid: o.sid, date: o.date, programId: o.programId });
    if (c && availOf(avail, c, o.sid, o.date) === 'no') out.push({ kind: 'away', key: o.key, sid: o.sid, date: o.date, coach: c, programId: o.programId });
  }
  const byCoachDay = {};
  for (const o of list) { const c = coachOf(o); if (c) (byCoachDay[c + '|' + o.date] ||= []).push(o); }
  for (const xs of Object.values(byCoachDay)) {
    for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) {
      const a = xs[i], b = xs[j];
      if (toMin(a.start) < toMin(b.end || b.start) && toMin(b.start) < toMin(a.end || a.start))
        out.push({ kind: 'clash', key: a.key + '|' + b.key, sid: a.sid, other: b.sid, date: a.date, coach: coachOf(a), programId: a.programId });
    }
  }
  for (const [id, r] of Object.entries(subs || {})) {
    if (!r || r.status !== 'open') continue;
    const s = (sessions || {})[r.sessionId] || {}, h = (startMs(r.date, s.start) - nowMs) / 3600e3;
    if (h > 0 && h <= 24) out.push({ kind: 'sub', key: id, sid: r.sessionId, date: r.date, coach: r.from, programId: s.programId });
  }
  return out;
}

// Coaches (with the programs they coach) who have done nothing about the week starting `ws`: not on any session,
// no available / not-available marks and no away time touching that week. Coaches with no sessions that week are skipped.
export function needsReminder({ coaches, sessions, occ, slots, avail, ws }) {
  const week = occurrences(sessions, occ, ws, 7), we = addDays(ws, 6), out = [];
  for (const { mid, programs } of coaches || []) {
    const mine = week.filter(o => (programs || []).includes(o.programId));
    if (!mine.length) continue;
    const a = (avail || {})[mid] || {};
    const away = (a.away || []).some(r => r && r.from <= we && (r.to || r.from) >= ws);
    const done = away || mine.some(o => coachFor(sessions, slots, o) === mid || (a.dates || {})[o.key]);
    if (!done) out.push(mid);
  }
  return out;
}
