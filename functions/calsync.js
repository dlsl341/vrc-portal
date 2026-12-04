// Automatic calendar invites for bookings (members turn on memberPrefs.calSync in My profile).
// Pure helpers – no Firestore – so tests/calsync.test.mjs can check them. index.js does the reads and sends.
//
// Event names (requested by members, Nov 2026):
//   erg session    → "Erg Session N: <session type>"  (N = slot order that day for the program, by start time;
//                     session type from sessionTypes/{programId}.days[weekday], editable by the program's coaches)
//   on-water       → "On Water: <boat>"  (or "On Water" when the coach assigns the boat later)
//   open erg       → "Open Erg"
// Descriptions: erg number / boat + everyone in the boat, coach, and the link to the sign-out sheet.

// 1-based slot of this session among the same program's active sessions of the same type on the same weekday.
export function slotNumber(sid, session, sessions) {
  if (!session) return 1;
  const same = Object.entries(sessions || {}).filter(([, s]) => s && s.active !== false && s.programId === session.programId &&
    s.weekday === session.weekday && (s.type || 'water') === (session.type || 'water'));
  if (!same.some(([k]) => k === sid)) same.push([sid, session]);
  same.sort(([ka, a], [kb, b]) => String(a.start || '99:99').localeCompare(String(b.start || '99:99')) || ka.localeCompare(kb));
  return same.findIndex(([k]) => k === sid) + 1;
}

export function sessionTypeOf(types, session) {
  const days = (types && types.days) || {};
  return String(days[String(session && session.weekday)] || '').trim();
}

export function eventTitle({ session, slot, type, boatName, openErg }) {
  if (openErg) return 'Open Erg';
  if (session && session.type === 'erg') return `Erg Session ${slot || 1}${type ? ': ' + type : ''}`;
  return boatName ? `On Water: ${boatName}` : (type ? `On Water: ${type}` : 'On Water');
}

export function eventDescription({ session, erg, boatName, rig, crew = [], cox, coach, link, notes, program }) {
  const L = [];
  if (session && session.type === 'erg') { if (erg) L.push(`Erg: ${erg}`); }
  else if (boatName) L.push(`Boat: ${rig ? rig + ' ' : ''}${boatName}`);
  if (crew.length) L.push(`${session && session.type === 'erg' ? 'Booked' : 'Crew'}: ${crew.join(', ')}${cox ? ` (cox ${cox})` : ''}`);
  else if (cox) L.push(`Cox: ${cox}`);
  if (coach) L.push(`Coach: ${coach}`);
  if (program) L.push(`Program: ${program}`);
  if (notes) L.push(`Notes: ${notes}`);
  if (link) L.push(`Sign-out sheet: ${link}`);
  return L.join('\n');
}

export const people = b => b ? [...new Set([...(b.crew || []), b.cox].filter(Boolean))] : [];
// The parts of a booking that show in the calendar event
const shape = b => b ? JSON.stringify([b.sessionId, b.date, b.boatId || '', b.rig || '', b.erg || '', (b.crew || []).map(x => x || ''), b.cox || '', b.notes || '']) : '';

// Who gets what after a booking changes. synced(memberId) says whether that member turned on calendar sync.
// Everyone still in the boat gets an updated invite when anything they'd see changed (crew list included);
// people who left – or everyone, if the booking was deleted or emptied – get a cancellation.
export function calTargets(before, after, synced = () => true) {
  const was = people(before), now = people(after);
  const request = shape(before) !== shape(after) ? now.filter(synced) : [];
  const cancel = was.filter(m => !now.includes(m)).filter(synced);
  return { request, cancel };
}
