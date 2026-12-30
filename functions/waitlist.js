// Erg waitlist – pure helpers shared by the Cloud Function and its tests.
// Mirrors the portal's erg blocks (index.html: ERG_GROUPS_DEFAULT / ergGroups / ergOpenTime).

export const ERG_GROUPS_DEFAULT = 'Masters 1-11; Intermediate 12-17; Para 18 only';
export const BC_OFFSET = '-07:00';   // BC is on permanent UTC-7

export function ergGroupsText(sid, session = {}) {
  if (session.ergGroups != null) return session.ergGroups;
  return /^masters-.*-erg(-2)?$/.test(sid) ? ERG_GROUPS_DEFAULT : '';
}
export function parseErgGroups(text) {
  return String(text || '').split(/[;\n]/).map(x => x.trim()).filter(Boolean).map(x => {
    const m = x.match(/^(.+?)\s+(\d+)\s*(?:[-–]\s*(\d+))?(\s+only)?$/i);
    return m ? { name: m[1].trim(), from: +m[2], to: +(m[3] || m[2]), only: !!m[4] } : null;
  }).filter(Boolean);
}
export const groupOf = (groups, n) => groups.find(g => n >= g.from && n <= g.to) || null;

// A Date for "HH:MM" on "YYYY-MM-DD" in BC time.
export const bcTime = (date, hhmm) => new Date(`${date}T${hhmm || '00:00'}:00${BC_OFFSET}`);

// Who gets a freed erg?
//   entries: waitlist docs for this session date [{memberId, group, t}]
//   booked:  Set of member ids already in the session
//   overflow: true once reserved ergs have opened to everyone (noon on the day)
// Before overflow only people waiting for the erg's own group qualify. After overflow anyone
// waiting qualifies (own group first), except for an "only" block (e.g. Para 18).
export function pickPromotion({ groups, erg, entries, booked, overflow }) {
  const g = groupOf(groups, erg);
  const line = entries.filter(e => !booked.has(e.memberId)).sort((a, b) => (a.t || 0) - (b.t || 0));
  const same = e => g && String(e.group).toLowerCase() === g.name.toLowerCase();
  const first = line.find(same);
  if (first) return first;
  if (!g) return line[0] || null;                // an unreserved erg: first in any line
  if (g.only || !overflow) return null;
  return line[0] || null;
}

// ---------------------------------------------------------------------------------------------
// Broken ergs. A member reports an erg (issues {kind:'erg', erg: n, severity: 'unsafe' = can't be used | 'attention' = still
// usable}). While an erg can't be used it isn't given out (sign-ups, open erg, waitlist) and people already on it are moved.
export const brokenErgSet = issues => new Set(Object.values(issues || {})
  .filter(i => i && i.kind === 'erg' && i.status !== 'resolved' && i.severity === 'unsafe').map(i => +i.erg));

// Erg numbers a member may take on a session, best first: their own block, then numbers reserved for nobody, then – once
// reserved ergs have opened to everyone – any block that isn't "only". (Mirrors the portal's ergChoices.)
export function ergChoicesFor({ groups, cap, programs = [], overflow }) {
  const all = [...Array(cap || 0)].map((_, i) => i + 1);
  if (!groups.length) return all;
  const ps = programs.map(p => String(p).toLowerCase());
  const mine = groups.filter(g => ps.includes(g.name.toLowerCase()));
  const own = all.filter(n => mine.some(g => n >= g.from && n <= g.to));
  const open = all.filter(n => !groups.some(g => n >= g.from && n <= g.to));
  const strict = n => groups.some(g => g.only && n >= g.from && n <= g.to);
  return overflow ? [...own, ...all.filter(n => !own.includes(n) && !strict(n))] : [...own, ...open];
}

// People on a broken erg in one session date → [{id, from, to}] (to = null when nothing suitable is free).
//   bookings: [{id, erg, memberId}] for that session date · programsOf(memberId) → program names
export function movesOffBroken({ groups, cap, bookings, broken, programsOf, overflow }) {
  const used = new Set(bookings.map(b => b.erg).filter(Boolean)), out = [];
  for (const b of bookings.filter(x => broken.has(x.erg))) {
    const to = ergChoicesFor({ groups, cap, programs: programsOf(b.memberId), overflow }).find(n => !used.has(n) && !broken.has(n)) || null;
    if (to) { used.add(to); used.delete(b.erg); }
    out.push({ id: b.id, from: b.erg, to });
  }
  return out;
}

// Open-erg bookings on a broken erg on one date → [{id, from, to}]: the lowest erg that is free for the whole slot, not broken,
// and not kept for Para (unless the booking was a Para erg already).
const mins = t => { const [h, m] = String(t || '0:0').split(':').map(Number); return h * 60 + (m || 0); };
export function openErgMoves({ list, broken, total = 18, paraOnly = [18] }) {
  const out = [], slots = list.map(x => ({ ...x }));
  for (const b of slots.filter(x => broken.has(x.erg))) {
    const clash = n => slots.some(o => o !== b && o.erg === n && mins(o.start) < mins(b.end) && mins(b.start) < mins(o.end));
    const to = [...Array(total)].map((_, i) => i + 1).find(n => !broken.has(n) && (!paraOnly.includes(n) || paraOnly.includes(b.erg)) && !clash(n)) || null;
    out.push({ id: b.id, from: b.erg, to });
    if (to) b.erg = to;
  }
  return out;
}
