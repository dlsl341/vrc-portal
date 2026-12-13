// Shared by the app (public/js/boatalt.js) and the server (functions/boatalt.js) – keep the two files identical
// (tests/boatalt.test.mjs checks). Picks replacement boats for a booking whose boat has gone Do Not Row / Long-term repair.

export const isOut = status => status === 'dnr' || status === 'repair';

// boats: {id: boat}; rig: the booking's rig (e.g. '4x'); seats: fallback when the booking has no rig;
// unavailable: ids already booked in that session, away at a regatta or in scheduled maintenance.
// Boats already rigged that way come first, then by name.
export function altBoats({ boats, rig, seats, unavailable = [], exclude, max = 4 }) {
  const skip = new Set([...unavailable, exclude]);
  return Object.entries(boats || {})
    .filter(([id, b]) => !skip.has(id) && b && b.status === 'available'
      && (rig ? (b.rigs && b.rigs.length ? b.rigs : [b.currentRig]).includes(rig) : +b.seats === +seats))
    .sort((a, b) => ((a[1].currentRig === rig ? 0 : 1) - (b[1].currentRig === rig ? 0 : 1)) || String(a[1].name).localeCompare(String(b[1].name)))
    .slice(0, max)
    .map(([id, b]) => ({ id, name: b.name, currentRig: b.currentRig || '', rerig: !!rig && b.currentRig !== rig }));
}
