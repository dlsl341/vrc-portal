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

// ---------------------------------------------------------------------------------------------
// Safety fleet (on-water sessions). Everyone driving a launch – a coach in a coach boat or a safety-boat driver – needs an
// approved PCOC (members.pcoc). Coaches on an on-water date count as coach boats; safety drivers: that date's coachSlots
// `safety` [ids] if set, else the session's usual sessions.safetyIds. Cover is measured by boats on the water.
// Rules per program (programs.safetyRules, starting points below – admins change them under Edit program):
//  minCoaches · boatsPerCoach (one more coach per N boats) · boatsPerLaunch (one launch per N boats) · safetyBoat (one safety boat when out)
export const SAFETY_DEFAULTS = {
  novice: { minCoaches: 1, boatsPerCoach: 4, boatsPerLaunch: 3, safetyBoat: true },
  junior: { minCoaches: 1, boatsPerCoach: 4, boatsPerLaunch: 3, safetyBoat: true },
  para: { minCoaches: 1, boatsPerCoach: 3, boatsPerLaunch: 2, safetyBoat: true },
  intermediate: { minCoaches: 1, boatsPerCoach: 6, boatsPerLaunch: 4, safetyBoat: false },
  masters: { minCoaches: 1, boatsPerCoach: 8, boatsPerLaunch: 5, safetyBoat: false },
  other: { minCoaches: 1, boatsPerCoach: 8, boatsPerLaunch: 5, safetyBoat: false },
};
export function safetyRule(program, pid) {
  const n = String((program && program.name) || pid || '').toLowerCase();
  const k = Object.keys(SAFETY_DEFAULTS).find(x => x !== 'other' && n.includes(x)) || 'other';
  const own = (program && program.safetyRules) || {}, out = { ...SAFETY_DEFAULTS[k] };
  for (const f of Object.keys(out)) if (own[f] !== undefined && own[f] !== null && own[f] !== '') out[f] = typeof out[f] === 'boolean' ? !!own[f] : +own[f];
  return out;
}
export const safetyFor = (sessions, slots, o) => { const sl = (slots || {})[o.key]; return (has(sl, 'safety') && Array.isArray(sl.safety) ? sl.safety : ((sessions || {})[o.sid] || {}).safetyIds || []).filter(Boolean); };
// boats on the water: boats booked, plus people signed up without a boat (Novice) in fours
export const boatsOut = (bookings, sid, d) => { let boats = 0, loose = 0;
  for (const b of Object.values(bookings || {})) { if (b.sessionId !== sid || b.date !== d) continue; const n = [...(b.crew || []), b.cox].filter(Boolean).length; if (!n) continue; if (b.boatId) boats++; else if (!b.erg) loose += n; }
  return boats + Math.ceil(loose / 4); };
export function staffNeeds(rule, boats) {
  return { coaches: Math.max(rule.minCoaches || 0, boats && rule.boatsPerCoach ? Math.ceil(boats / rule.boatsPerCoach) : 0),
    launches: boats && rule.boatsPerLaunch ? Math.ceil(boats / rule.boatsPerLaunch) : 0, safetyBoat: !!(boats && rule.safetyBoat) };
}
// One on-water date: what it needs and what's missing. pcoc = {memberId: true} for approved PCOC holders.
export function coverCheck({ rule, boats, coaches, safety, pcoc }) {
  const need = staffNeeds(rule, boats), drivers = [...new Set([...coaches, ...safety])];
  const ok = drivers.filter(m => (pcoc || {})[m]), noPcoc = drivers.filter(m => !(pcoc || {})[m]);
  const safeOk = safety.filter(m => (pcoc || {})[m]);
  const problems = [];
  if (coaches.length && coaches.length < need.coaches) problems.push({ kind: 'coaches', need: need.coaches, have: coaches.length });
  if (ok.length < need.launches) problems.push({ kind: 'cover', need: need.launches, have: ok.length });
  if (need.safetyBoat && !safeOk.length) problems.push({ kind: 'safetyboat' });
  if (noPcoc.length) problems.push({ kind: 'pcoc', who: noPcoc });
  return { boats, need, launches: ok.length, problems };
}
// Cover problems for on-water sessions starting within `hours` (like "no coach", with enough notice to act).
export function coverIssues({ sessions, occ, slots, programs, bookings, pcoc, nowMs, days = 7, hours = 72 }) {
  const today = new Date(nowMs - 7 * 3600e3).toISOString().slice(0, 10), out = [];
  for (const o of occurrences(sessions, occ, today, days)) {
    const s = (sessions || {})[o.sid] || {}, h = (startMs(o.date, o.start) - nowMs) / 3600e3;
    if (s.type === 'erg' || h <= 0 || h > hours) continue;
    const c = coverCheck({ rule: safetyRule((programs || {})[o.programId], o.programId), boats: boatsOut(bookings, o.sid, o.date),
      coaches: coachesFor(sessions, slots, o), safety: safetyFor(sessions, slots, o), pcoc });
    for (const p of c.problems) out.push({ ...p, key: o.key + '|' + p.kind, sid: o.sid, date: o.date, programId: o.programId, boats: c.boats });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Staff attendance for paying program support (admin export). Between `from` and `to` (and not after `today`):
//  coach / safety – from the Coach schedule for each date that ran (cancelled classes don't count); a coach name typed by hand
//                   (not linked to a member) is listed with name and memberId null
//  cox            – from bookings (boats out that day), minus anyone the coach marked as a no-show at check-in
// Each row: {date, sid, programId, role coach|cox|safety, memberId, name?, hours, status scheduled|present|late|not marked}
export const sessionHours = s => (s && s.start && s.end) ? Math.max(0, toMin(s.end) - toMin(s.start)) / 60 : null;
export function staffLog({ sessions, occ, slots, bookings, attendance, from, to, today }) {
  const last = to < today ? to : today, out = [], days = Math.round((Date.parse(last + 'T12:00:00Z') - Date.parse(from + 'T12:00:00Z')) / 864e5) + 1;
  if (days <= 0) return out;
  for (const o of occurrences(sessions, occ, from, days)) {
    const s = sessions[o.sid] || {}, hours = sessionHours(s);
    const cs = coachesFor(sessions, slots, o);
    for (const m of cs) out.push({ date: o.date, sid: o.sid, programId: o.programId, role: 'coach', memberId: m, hours, status: 'scheduled' });
    if (!cs.length) { const nm = namedCoach(sessions, occ, o); if (nm) out.push({ date: o.date, sid: o.sid, programId: o.programId, role: 'coach', memberId: null, name: nm, hours, status: 'typed name' }); }
    if (s.type !== 'erg') for (const m of safetyFor(sessions, slots, o)) out.push({ date: o.date, sid: o.sid, programId: o.programId, role: 'safety', memberId: m, hours, status: 'scheduled' });
  }
  const seen = new Set();
  for (const b of Object.values(bookings || {})) {
    if (!b || !b.cox || b.date < from || b.date > last) continue;
    const key = slotKey(b.sessionId, b.date), s = (sessions || {})[b.sessionId] || {};
    if (((occ || {})[key] || {}).cancelled || seen.has(key + '|' + b.cox)) continue;
    const mark = (((attendance || {})[key] || {}).marks || {})[b.cox];
    if (mark === 'absent') continue;
    seen.add(key + '|' + b.cox);
    out.push({ date: b.date, sid: b.sessionId, programId: s.programId, role: 'cox', memberId: b.cox, hours: sessionHours(s), status: mark || 'not marked' });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || String((sessions[a.sid] || {}).start).localeCompare(String((sessions[b.sid] || {}).start)) || a.role.localeCompare(b.role));
}
