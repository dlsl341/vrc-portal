// Maintenance teams (the season roster that replaced the "Boat Maintenance" spreadsheet).
// appSettings/maintenance {season:'2026/27', rounds:[{id:'r1', due:'2027-01-03'}, …], guidelines}
// maintTeams/{id} {season, label, boatIds[], equipment, program, programOwned, crew[memberIds], secondRiggers}
// maintDone/{teamId}_{roundId} {teamId, round, date, by, memberIds[], notes}
const day = d => Date.parse(String(d).slice(0, 10) + 'T12:00:00Z');
export const addDays = (d, n) => new Date(day(d) + n * 864e5).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((day(b) - day(a)) / 864e5);   // b − a

// 'done' | 'overdue' | 'soon' (within 14 days) | 'upcoming'
export function roundStatus(due, done, today) {
  if (done) return 'done';
  const left = daysBetween(today, due);
  return left < 0 ? 'overdue' : left <= 14 ? 'soon' : 'upcoming';
}

// Which reminders go out today: a week before the due date, and 3 days after it if still not done.
export function remindersDue(rounds, teams, doneKeys, today) {
  const out = [];
  for (const r of rounds || []) {
    if (!r || !r.due) continue;
    const kind = addDays(r.due, -7) === today ? 'pre' : addDays(r.due, 3) === today ? 'late' : null;
    if (!kind) continue;
    for (const t of teams) if (!doneKeys.has(t.id + '_' + r.id)) out.push({ teamId: t.id, roundId: r.id, kind });
  }
  return out;
}
