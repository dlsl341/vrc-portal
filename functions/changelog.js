// Change log: turns one saved change (a document before → after) into a plain-language line for the admin "Changes" tab.
// Pure – the server trigger in index.js looks up names and writes changeLog/{id}. Returns null for changes not worth
// listing (only timestamps / server bookkeeping changed). ctx: { name(memberId), session(id) → {title, start, end, weekday},
// boat(id) → name, program(id) → name }.

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dayLabel = d => { if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return d || ''; const x = new Date(d + 'T12:00:00Z'); return `${DAYS[(x.getUTCDay() + 6) % 7]} ${MON[x.getUTCMonth()]} ${x.getUTCDate()}`; };
const list = xs => (xs || []).filter(Boolean);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const names = (ctx, ids) => list(ids).map(id => ctx.name(id)).join(', ') || 'nobody';
const plusMinus = (ctx, a, b) => { const A = list(a), B = list(b), add = B.filter(x => !A.includes(x)), rem = A.filter(x => !B.includes(x));
  return [add.length ? '+' + add.map(ctx.name).join(', +') : '', rem.length ? '−' + rem.map(ctx.name).join(', −') : ''].filter(Boolean).join(' '); };
const time = s => s ? `${s.start || '?'}–${s.end || '?'}` : '';
const sessName = (ctx, sid) => { const s = ctx.session(sid); return (s && s.title) || sid || 'a session'; };
const AREAS = { sessions: 'sessions', occurrences: 'sessions', coachSlots: 'sessions', bookings: 'bookings', members: 'members', registrations: 'members',
  admins: 'admin', boats: 'boats', programs: 'admin', issues: 'boats', ergs: 'boats' };
export const areaOf = col => AREAS[col] || 'other';

function diffFields(before, after, fields) {
  const out = [];
  for (const [k, label, fmt] of fields) if (!same(before[k], after[k])) out.push(`${label} ${fmt ? fmt(before[k]) : (before[k] ?? '—')} → ${fmt ? fmt(after[k]) : (after[k] ?? '—')}`);
  return out;
}

export function describeChange(col, before, after, ctx, id) {
  const b = before || {}, a = after || {}, created = !before && !!after, deleted = !!before && !after;
  const ref = {}, out = (action, text) => ({ area: areaOf(col), action, text, ...ref });

  if (col === 'sessions') {
    ref.sessionId = id; const t = a.title || b.title || id;
    if (created) return out('added', `Added session ${t} (${DAYS[+a.weekday] || '?'} ${time(a)})`);
    if (deleted) return out('removed', `Removed session ${t}`);
    const ch = diffFields(b, a, [['title', 'name'], ['weekday', 'day', v => DAYS[+v] || '—'], ['type', 'type'], ['capacity', 'places'],
      ['active', 'status', v => v === false ? 'paused' : 'active'], ['programId', 'program', v => ctx.program(v) || v || '—']]);
    if (b.start !== a.start || b.end !== a.end) ch.unshift(`time ${time(b)} → ${time(a)}`);
    const cb = list(b.coachIds || (b.coachId ? [b.coachId] : [])), ca = list(a.coachIds || (a.coachId ? [a.coachId] : []));
    if (!same(cb, ca)) ch.push(`usual coaches ${plusMinus(ctx, cb, ca)}`);
    if (!same(list(b.safetyIds), list(a.safetyIds))) ch.push(`usual safety drivers ${plusMinus(ctx, b.safetyIds, a.safetyIds)}`);
    if (!same(b.ergGroups, a.ergGroups)) ch.push('erg blocks changed');
    if (!same(b.coach, a.coach) && (a.coach || b.coach)) ch.push(`typed coach “${b.coach || '—'}” → “${a.coach || '—'}”`);
    return ch.length ? out('changed', `Changed ${t}: ${ch.join('; ')}`) : null;
  }

  if (col === 'occurrences') {
    const sid = a.sessionId || b.sessionId, d = a.date || b.date; ref.sessionId = sid; ref.date = d;
    const what = `${sessName(ctx, sid)} on ${dayLabel(d)}`;
    if (!b.cancelled && a.cancelled) return out('cancelled', `Cancelled ${what}${a.reason ? ` – ${a.reason}` : ''}${a.cancelNotes ? ` (${a.cancelNotes})` : ''}`);
    if (b.cancelled && after && !a.cancelled) return out('reinstated', `Reinstated ${what}`);
    if (deleted) return null;
    const ch = diffFields(b, a, [['capacity', 'places'], ['safety', 'safety boat'], ['note', 'note', v => v ? `“${v}”` : '—']]);
    if ((b.coach || a.coach) && !same(b.coach, a.coach)) ch.push(`typed coach “${b.coach || '—'}” → “${a.coach || '—'}”`);
    return ch.length ? out('changed', `Changed ${what}: ${ch.join('; ')}`) : null;
  }

  if (col === 'coachSlots') {
    const sid = a.sessionId || b.sessionId, d = a.date || b.date; ref.sessionId = sid; ref.date = d;
    const cl = x => Array.isArray(x.coaches) ? x.coaches : (x.coach ? [x.coach] : []);
    const ch = [];
    if (!same(list(cl(b)), list(cl(a))) && (('coaches' in a) || ('coach' in a) || ('coaches' in b) || ('coach' in b))) ch.push(`coaches ${plusMinus(ctx, cl(b), cl(a)) || 'back to the usual'}`);
    if (!same(list(b.safety), list(a.safety))) ch.push(`safety boats ${plusMinus(ctx, b.safety, a.safety) || 'back to the usual'}`);
    return ch.length ? out('changed', `${sessName(ctx, sid)} on ${dayLabel(d)}: ${ch.join('; ')}${a.by === 'away' ? ' (coach away)' : a.by === 'sub' ? ' (sub took it)' : ''}`) : null;
  }

  if (col === 'bookings') {
    const sid = a.sessionId || b.sessionId, d = a.date || b.date; ref.sessionId = sid; ref.date = d;
    const where = `${sessName(ctx, sid)} ${dayLabel(d)}`, boat = x => x.boatId ? (ctx.boat(x.boatId) || 'a boat') + (x.rig ? ` (${x.rig})` : '') : x.erg ? `erg ${x.erg}` : 'no boat yet';
    const ppl = x => list([...(x.crew || []), x.cox]);
    const note = a.editNote && a.editNote !== b.editNote ? ` – “${a.editNote}”` : '';
    if (created) return ppl(a).length ? out('booked', `${where}: booked ${boat(a)} – ${names(ctx, ppl(a))}${note}`) : null;
    if (deleted) return ppl(b).length ? out('cancelled', `${where}: cancelled ${boat(b)} – ${names(ctx, ppl(b))}${b.cancelNote ? ` – “${b.cancelNote}”` : ''}`) : null;
    const ch = [];
    if (b.boatId !== a.boatId || b.erg !== a.erg) ch.push(`${boat(b)} → ${boat(a)}`);
    else if (b.rig !== a.rig) ch.push(`rig ${b.rig || '—'} → ${a.rig || '—'}`);
    const pm = plusMinus(ctx, ppl(b), ppl(a));
    if (pm) ch.push(pm);
    else if (!same(b.crew, a.crew)) ch.push('seats swapped');
    if (b.cox !== a.cox && a.cox && b.cox && ppl(b).includes(a.cox)) ch.push(`cox ${ctx.name(b.cox)} → ${ctx.name(a.cox)}`);
    return ch.length ? out('changed', `${where} (${boat(a)}): ${ch.join('; ')}${note}`) : null;
  }

  if (col === 'members') {
    ref.memberId = id; const n = a.displayName || b.displayName || id;
    if (created) return out('added', `Added member ${n}`);
    if (deleted) return out('removed', `Removed member ${n}`);
    const ch = diffFields(b, a, [['displayName', 'name'], ['status', 'status'], ['level', 'level'], ['pcoc', 'PCOC', v => v ? 'approved' : 'not approved']]);
    if (!same(list(b.roles), list(a.roles))) { const A = list(b.roles), B = list(a.roles); ch.push(`roles ${[...B.filter(x => !A.includes(x)).map(x => '+' + x), ...A.filter(x => !B.includes(x)).map(x => '−' + x)].join(' ')}`); }
    if (!same(list(b.coachPrograms), list(a.coachPrograms))) ch.push(`coaches ${list(a.coachPrograms).map(p => ctx.program(p) || p).join(', ') || 'no programs'}`);
    if (!b.linkedUser && a.linkedUser) ch.push('linked to a portal account');
    if (b.linkedUser && !a.linkedUser) ch.push('unlinked from their portal account');
    return ch.length ? out('changed', `Changed ${n}: ${ch.join('; ')}`) : null;
  }

  if (col === 'registrations') {
    const mid = a.memberId || b.memberId; ref.memberId = mid; const what = `${ctx.name(mid)} – ${a.program || b.program} ${a.season || b.season || ''}`.trim();
    if (created) return out('added', `Registered ${what} (${a.start || '?'} to ${a.end || '?'})`);
    if (deleted) return out('removed', `Removed registration ${what}`);
    if (!b.endedOn && a.endedOn) return out('changed', `Ended ${what} early on ${a.endedOn}${a.endReason ? ` (${a.endReason})` : ''}`);
    const ch = diffFields(b, a, [['start', 'start'], ['end', 'end'], ['paidThrough', 'paid through'], ['endedOn', 'ended']]);
    return ch.length ? out('changed', `Changed registration ${what}: ${ch.join('; ')}`) : null;
  }

  if (col === 'boats') {
    ref.boatId = id; const n = a.name || b.name || id;
    if (created) return out('added', `Added boat ${n}`);
    if (deleted) return out('removed', `Removed boat ${n}`);
    const ch = diffFields(b, a, [['name', 'name'], ['status', 'status'], ['currentRig', 'rigged as'], ['retired', 'retired', v => v ? 'yes' : 'no']]);
    if (a.statusNote && a.statusNote !== b.statusNote) ch.push(`note “${a.statusNote}”`);
    return ch.length ? out('changed', `Changed boat ${n}: ${ch.join('; ')}`) : null;
  }

  if (col === 'issues') {
    const what = a.kind === 'erg' || b.kind === 'erg' ? `erg ${a.erg || b.erg}` : (ctx.boat(a.boatId || b.boatId) || 'a boat');
    ref.boatId = a.boatId || b.boatId || undefined; if (!ref.boatId) delete ref.boatId;
    const erg = a.kind === 'erg' || b.kind === 'erg', sev = x => erg ? (x === 'unsafe' ? 'out of order' : 'still usable') : x;
    if (created) return out('reported', `Reported ${what} – ${sev(a.severity)}${a.location ? `: ${a.location}` : ''}${a.description ? ` (“${a.description}”)` : ''}`);
    if (deleted) return out('removed', `Deleted a report for ${what}`);
    if (b.status !== 'resolved' && a.status === 'resolved') return out('resolved', `${erg ? 'Fixed' : 'Resolved'} ${what}${a.resolution ? ` – ${a.resolution}` : ''}`);
    if (b.severity !== a.severity) return out('changed', `Report for ${what}: ${sev(b.severity)} → ${sev(a.severity)}`);
    return null;
  }

  if (col === 'ergs') {
    const n = a.number || b.number || id;
    if (!before || (deleted)) return deleted ? out('removed', `Removed erg ${n} from the list`) : out('added', `Added erg ${n}${a.model ? ` (${a.model})` : ''}`);
    if (b.status !== 'retired' && a.status === 'retired') return out('retired', `Retired erg ${n}${a.retiredWhy ? ` – ${a.retiredWhy}` : ''}`);
    if (b.status === 'retired' && a.status !== 'retired') return out('changed', `Erg ${n} is back in use`);
    const ch = diffFields(b, a, [['model', 'model'], ['serial', 'serial'], ['notes', 'notes']]);
    return ch.length ? out('changed', `Changed erg ${n}: ${ch.join('; ')}`) : null;
  }

  if (col === 'admins') {
    if (created) return out('added', `Made ${ctx.name(id)} an admin`);
    if (deleted) return out('removed', `${ctx.name(id)} is no longer an admin`);
    return null;
  }

  if (col === 'programs') {
    const n = a.name || b.name || id;
    if (created) return out('added', `Added program ${n}`);
    if (deleted) return out('removed', `Removed program ${n}`);
    const ch = diffFields(b, a, [['name', 'name'], ['opensDays', 'sign-ups open (days before)'], ['waterPerWeek', 'on-water limit'], ['active', 'status', v => v === false ? 'inactive' : 'active']]);
    if (!same(b.safetyRules, a.safetyRules)) ch.push('safety rules changed');
    return ch.length ? out('changed', `Changed program ${n}: ${ch.join('; ')}`) : null;
  }
  return null;
}
export const LOGGED = ['sessions', 'occurrences', 'coachSlots', 'bookings', 'members', 'registrations', 'boats', 'admins', 'programs', 'issues', 'ergs'];
