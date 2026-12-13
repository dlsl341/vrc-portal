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

// Coaches of one session date. A session can have several (big cohorts).
//  · default coaches: sessions.coachIds [memberId] (older data: coachId), each optionally until a date (sessions.coachUntil {memberId: 'YYYY-MM-DD'})
//  · a coachSlots doc for that date overrides the defaults: coaches [memberId] (older docs: coach memberId|null)
const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
export const dateOfKey = key => { const m = String(key || '').match(/_(\d{4})(\d{2})(\d{2})$/); return m ? `${m[1]}-${m[2]}-${m[3]}` : ''; };
export function defaultCoaches(s, d) {
  s = s || {}; const ids = Array.isArray(s.coachIds) ? s.coachIds : (s.coachId ? [s.coachId] : []), until = s.coachUntil || {};
  return ids.filter(m => m && (!until[m] || !d || d <= until[m]));
}
export const slotList = sl => has(sl, 'coaches') && Array.isArray(sl.coaches) ? sl.coaches.filter(Boolean) : has(sl, 'coach') ? (sl.coach ? [sl.coach] : []) : null;
export function coachesFor(sessions, slots, o) {
  const l = slotList((slots || {})[o.key]); if (l) return l;
  return defaultCoaches((sessions || {})[o.sid], o.date || dateOfKey(o.key));
}
export const coachFor = (sessions, slots, o) => coachesFor(sessions, slots, o)[0] || null;
// true when that date simply follows the session's default coaches
export const isDefaultCoach = (sessions, slots, o) => !slotList((slots || {})[o.key]) && defaultCoaches((sessions || {})[o.sid], o.date || dateOfKey(o.key)).length > 0;

// A coach added away time / marked "not available": take them off every session date they were coaching that is now "no".
// Returns [{key, sid, date, programId, coaches (the new list), needSub (nobody left)}] – the server writes these and, when
// needSub, opens a sub request so the other coaches of the program are asked.
export function awayRemovals({ sessions, occ, slots, before, after, mid, today, days = 42, nowMs }) {
  const out = [];
  for (const o of occurrences(sessions, occ, today, days)) {
    if (nowMs && startMs(o.date, o.start) < nowMs) continue;
    const list = coachesFor(sessions, slots, o);
    if (!list.includes(mid)) continue;
    if (availOf({ [mid]: after }, mid, o.sid, o.date) !== 'no' || availOf({ [mid]: before }, mid, o.sid, o.date) === 'no') continue;
    const coaches = list.filter(m => m !== mid);
    out.push({ key: o.key, sid: o.sid, date: o.date, programId: o.programId, coaches, needSub: !coaches.length });
  }
  return out;
}
// A coach said yes to a sub request: the new coach list, or null when the request no longer makes sense (stale).
//  normal request – the asker must still be on it; they're swapped for the taker
//  auto request (asker went away and was already taken off) – only while nobody else has stepped in
export function subHandOver(list, r) {
  list = (list || []).filter(Boolean);
  if (list.includes(r.takenBy)) return r.auto ? list : null;
  if (r.auto) return list.length ? null : [r.takenBy];
  if (!list.includes(r.from)) return null;
  return list.map(m => m === r.from ? r.takenBy : m);
}

// The coach typed on the session ("Coach" on Edit session) or on one date ("Edit this date") – a name, not a sign-up.
// A session with one of these is covered even when nobody has signed up for it on the Coach schedule.
export function namedCoach(sessions, occ, o) {
  return String(((occ || {})[o.key] || {}).coach || ((sessions || {})[o.sid] || {}).coach || '').trim();
}

// Things admins should know about, for sessions starting between now and `days` ahead.
//  nocoach – no coach and it starts within 72 h (3 days' notice) · clash – a coach on two overlapping sessions the same day
//  away – the assigned coach marked themselves away / not available · sub – a sub request nobody took, < 24 h to go
export function scheduleIssues({ sessions, occ, slots, avail, subs, nowMs, days = 14, nocoachHours = 72 }) {
  const today = new Date(nowMs - 7 * 3600e3).toISOString().slice(0, 10);
  const list = occurrences(sessions, occ, today, days).filter(o => startMs(o.date, o.start) > nowMs);
  const out = [], coachesOf = o => coachesFor(sessions, slots, o);
  for (const o of list) {
    const cs = coachesOf(o), h = (startMs(o.date, o.start) - nowMs) / 3600e3;
    if (!cs.length && !namedCoach(sessions, occ, o) && h <= nocoachHours) out.push({ kind: 'nocoach', key: o.key, sid: o.sid, date: o.date, programId: o.programId });
    for (const c of cs) if (availOf(avail, c, o.sid, o.date) === 'no') out.push({ kind: 'away', key: o.key + '|' + c, sid: o.sid, date: o.date, coach: c, programId: o.programId });
  }
  const byCoachDay = {};
  for (const o of list) for (const c of coachesOf(o)) (byCoachDay[c + '|' + o.date] ||= []).push(o);
  for (const [cd, xs] of Object.entries(byCoachDay)) { const c = cd.split('|')[0];
    for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) {
      const a = xs[i], b = xs[j];
      if (toMin(a.start) < toMin(b.end || b.start) && toMin(b.start) < toMin(a.end || a.start))
        out.push({ kind: 'clash', key: a.key + '|' + b.key + '|' + c, sid: a.sid, other: b.sid, date: a.date, coach: c, programId: a.programId });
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
    const done = away || mine.some(o => coachesFor(sessions, slots, o).includes(mid) || (a.dates || {})[o.key]);
    if (!done) out.push(mid);
  }
  return out;
}
