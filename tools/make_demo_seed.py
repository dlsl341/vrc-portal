#!/usr/bin/env python3
"""Builds public/demo/seed.js – the made-up data behind the demo portal (…web.app/?demo).
Every person is invented. Programs, sessions and boats come from tools/demo-base.json (club schedule
and fleet, no personal data). Dates are written as tokens that the demo resolves against the day it opens:
  @D-3 = 3 days ago · @T-3 = that day as a timestamp · @W-1:5 = Saturday (weekday 5, Mon=0) of last week
  @K-1:5 = the same as YYYYMMDD (for document ids) · @SEASON 2026/27 · @SID 2026-27 · @SS / @SE season start / end
Run:  python3 tools/make_demo_seed.py"""
import json, random, os
random.seed(1886)
here = os.path.dirname(os.path.abspath(__file__))
base = json.load(open(os.path.join(here, 'demo-base.json')))
P, SESS, BOATS = base['programs'], base['sessions'], base['boats']
S = {}
def put(path, data): S[path] = data

FIRST = ['Alex','Jordan','Sam','Riley','Casey','Taylor','Morgan','Jamie','Robin','Avery','Quinn','Drew','Harper','Emerson','Rowan','Skyler','Reese','Parker','Hayden','Dakota',
         'Noor','Mateo','Priya','Kenji','Sofia','Liam','Aisha','Oskar','Mei','Diego','Freya','Tomas','Leila','Hugo','Ines','Ravi','Clara','Felix','Yara','Theo',
         'Maya','Arjun','Elena','Kai','Nadia','Owen','Zara','Luca','Ingrid','Malik','Ana','Bruno','Lena','Omar','Signe','Pablo','Hana','Ezra','Vera','Nico']
LAST = 'ABCDEFGHJKLMNOPRSTVW'
progs = ['Masters']*30 + ['Intermediate']*10 + ['Novice']*8 + ['Juniors']*5 + ['Rec']*4 + ['Para']*3
members = []
for i, fn in enumerate(FIRST):
    ln = LAST[(i * 7) % len(LAST)]
    mid = f'm_demo-{fn.lower()}-{ln.lower()}'
    prog = 'Masters' if i < 3 else progs[i % len(progs)]
    members.append((mid, f'{fn} {ln}', fn, ln, prog))
ADMIN, COACH, MEMBER = members[0][0], members[1][0], members[2][0]
UIDS = {ADMIN: 'demo-admin', COACH: 'demo-coach', MEMBER: 'demo-member'}
pid = {v['name']: k for k, v in P.items()}

put('config/settings', {'ownerUid': 'demo-admin', 'clubName': 'Vancouver Rowing Club (demo)'})
put('admins/demo-admin', {'memberId': ADMIN, 'at': '@T-60'})
put('appSettings/features', {'feedback': True, 'coachSchedule': True})
for k, v in P.items(): put('programs/' + k, v)
# Masters sessions: coaches sign up week by week on the Coach schedule. Novice ergs have a default coach (every week);
# Novice Saturday has none (a gap to assign). Two sessions still have a coach name typed by hand – the admin's "match" list.
for k, v in SESS.items(): put('sessions/' + k, {**v, 'coach': {'intermediate-sat': 'Jordan', 'rec-para-fri-erg': 'Pat (visiting coach)'}.get(k, ''),
    'coachIds': [members[1][0]] if k in ('novice-mon-erg', 'novice-thu-erg') else [members[1][0], members[3][0]] if k == 'rec-sun' else [],
    **({'coachUntil': {members[3][0]: '@D+60'}} if k == 'rec-sun' else {})})
for k, v in BOATS.items(): put('boats/' + k, {**v, 'source': 'Demo fleet'})
# weekly workouts (this week + next) and private coach feedback for the demo member
put('weeklyWorkouts/demo-ww-masters-0', {'programId': 'masters', 'week': '@W0:0', 'title': 'Base building – long steady pieces',
    'body': '- **Mon** – Race pieces: 4 × 1000m / 4′ rest, r26–28\n- **Tue / Wed** – Steady state: 2 × 20′ UT2 @ r18–20\n- **Thu** – Race pieces: 8 × 500m / 2′ rest\n- **Sat** – On the water: long steady row, focus on clean catches',
    'links': [{'label': 'Concept2 technique videos', 'url': 'https://www.concept2.com/training/rowing-technique'}], 'by': 'demo-coach', 'byName': members[1][1], 'at': '@T-2', 'updatedAt': '@T-2', 'notify': True, 'notifiedAt': '@T-2'})
put('weeklyWorkouts/demo-ww-masters-1', {'programId': 'masters', 'week': '@W1:0', 'title': 'Test week', 'body': '- **Tue** – 2k test (warm up 20′)\n- **Thu** – easy 30′ r18', 'links': [],
    'by': 'demo-coach', 'byName': members[1][1], 'at': '@T-1', 'updatedAt': '@T-1', 'notify': False})
put('weeklyWorkouts/demo-ww-intermediate-0', {'programId': 'intermediate', 'week': '@W0:0', 'title': 'Technique week', 'body': 'Pause drills at body-over on every outing. Erg: 3 × 15′ r20.', 'links': [],
    'by': 'demo-coach', 'byName': members[1][1], 'at': '@T-3', 'updatedAt': '@T-3', 'notify': True, 'notifiedAt': '@T-3'})
put('coachNotes/demo-cn1', {'kind': 'member', 'memberIds': [MEMBER], 'text': 'Great improvement on your 2k pacing – the middle 1000 was much more even. Next: hold r28 through the third 500.',
    'links': [], 'clips': [], 'date': '@D-2', 'by': 'demo-coach', 'byMember': COACH, 'byName': members[1][1], 'at': '@T-2', 'updatedAt': '@T-2'})
put('coachNotes/demo-cn2', {'kind': 'crew', 'memberIds': [MEMBER, members[5][0]], 'sessionId': 'masters-sat-am', 'boatId': 'oar-ca', 'programId': 'masters', 'text': 'Timing at the catch is getting sharper. Work on matching the release.',
    'links': [], 'clips': [], 'date': '@W-1:5', 'by': 'demo-coach', 'byMember': COACH, 'byName': members[1][1], 'at': '@T-4', 'updatedAt': '@T-4'})
# coach schedule: this week and next – most Masters sessions covered, a few left open, one sub request
COACH2 = members[3][0]
msess = sorted([(k, v) for k, v in SESS.items() if v.get('programId') == 'masters' and v.get('active', True) is not False], key=lambda kv: (kv[1]['weekday'], kv[1].get('start', '')))
for week in (0, 1):
    for i, (sid, v) in enumerate(msess):
        if (i + week) % 4 == 3: continue                      # leave some sessions without a coach
        coach = COACH if (i + week) % 2 == 0 else COACH2
        put(f'coachSlots/{sid}_@K{week}:{v["weekday"]}', {'sessionId': sid, 'date': f'@W{week}:{v["weekday"]}', 'programId': 'masters', 'coaches': [coach], 'by': 'demo', 'updatedAt': '@T-3'})
put('coachAvail/' + COACH2, {'dates': {}, 'away': [{'from': '@W1:4', 'to': '@W1:6', 'note': 'Away for the weekend'}]})
if msess:
    sid, v = next(((k, x) for i, (k, x) in enumerate(msess) if (i + 1) % 4 != 3 and (i + 1) % 2 == 1), msess[0])
    put('subRequests/demo-sub1', {'slotId': f'{sid}_@K1:{v["weekday"]}', 'sessionId': sid, 'date': f'@W1:{v["weekday"]}', 'programId': 'masters', 'from': COACH2, 'to': 'any',
        'note': 'Work trip – plan is in the weekly workout', 'status': 'open', 'by': 'demo-x', 'at': '@T-1'})
# erg session types by weekday (0 = Mon) – used in calendar event names "Erg Session 1: Steady State"
for _p in ('masters', 'novice'):
    put('sessionTypes/' + _p, {'days': {'0': 'Race Pieces', '1': 'Steady State', '2': 'Steady State', '3': 'Race Pieces'}, 'updatedAt': '@T-30', 'by': 'demo-admin'})

for mid, dn, fn, ln, prog in members:
    roles = ['rower'] + (['coach'] if mid in (COACH, members[3][0]) else []) + (['cox'] if random.random() < .08 else [])
    m = {'displayName': dn, 'firstName': fn, 'lastName': ln, 'level': prog, 'programs': [prog], 'roles': roles, 'status': 'active', 'pcoc': prog in ('Masters', 'Rec'),
         'regs': [{'program': prog, 'season': '@SEASON', 'from': '@SS', 'to': '@SE', 'end': '@SE', 'ended': False}], 'bookableFrom': '@SS', 'bookableUntil': '@SE',
         'linkedUser': UIDS.get(mid), 'createdAt': '@T-90', 'source': 'Demo'}
    if mid == COACH: m['coachPrograms'] = ['masters', 'intermediate', 'novice']
    if mid == members[3][0]: m['coachPrograms'] = ['masters']
    if mid == ADMIN: m['siteAdmin'] = True
    put('members/' + mid, m)
    put(f'registrations/{mid}_@SID_{pid[prog]}', {'memberId': mid, 'program': prog, 'season': '@SEASON', 'start': '@SS', 'end': '@SE', 'by': 'demo-admin'})
    key = UIDS.get(mid, mid)
    put('memberPrivate/' + key, {'email': f'{fn.lower()}.{ln.lower()}@example.com', 'phone': '604-555-0' + str(100 + members.index((mid, dn, fn, ln, prog))), 'weightKg': random.choice([58, 64, 70, 76, 82, 88])})
    put('memberPrefs/' + key, {'sides': random.choice([['Port'], ['Starboard'], ['Port', 'Starboard'], ['Sculling'], ['Port', 'Sculling'], ['Starboard', 'Sculling'], ['Port', 'Starboard', 'Sculling'], ['Sculling', 'Cox']]), 'experience': random.choice(['1–2 years', '3–5 years', '5+ years']), 'gender': random.choice(['W', 'M']), 'birthYear': random.randint(1962, 1998)})
put('c2Status/state', {'connected': 4, 'lastRun': '@T-0', 'ok': 4, 'fail': 0, 'added': 2, 'webhooks': 0})
# safety fleet: the demo coach and two made-up members hold an approved PCOC (boat driver's card); one coach doesn't
for _m in (members[1][0], members[4][0], members[6][0]): S['members/' + _m]['pcoc'] = True
S['members/' + members[3][0]]['pcoc'] = False
S['sessions/novice-sat']['safetyIds'] = [members[4][0]]
S['sessions/masters-sat-am']['safetyIds'] = [members[6][0]]
# two made-up members who use the privacy choices, so the demo shows them (🔒 for coaches/admins, hidden for members)
S['memberPrefs/' + members[6][0]]['hideRank'] = True
S['memberPrefs/' + members[7][0]]['hideResults'] = True
# usage & message logs for the admin "Usage & message logs" page – made-up visits by made-up members
_uid = {mid: (UIDS.get(mid) or f'demo-u-{i}') for i, (mid, *_r) in enumerate(members) if UIDS.get(mid) or random.random() < .68}
for mid, u in _uid.items():
    if not UIDS.get(mid):
        S['members/' + mid]['linkedUser'] = u
        # linked members keep their prefs/private docs under the account id, like the real portal
        for col in ('memberPrefs', 'memberPrivate'):
            if col + '/' + mid in S: S[col + '/' + u] = S.pop(col + '/' + mid)
_dev = {u: random.choice(['phone', 'phone', 'phone', 'desktop', 'desktop', 'tablet']) for u in _uid.values()}
_keen = {u: random.choice([.05, .15, .3, .5, .8]) for u in _uid.values()}
for u in UIDS.values(): _keen[u] = .9
for back in range(0, 45):
    us = {u: {_dev[u]: random.choice([1, 1, 1, 2, 3])} for u in _uid.values() if random.random() < _keen[u]}
    if us: put(f'usageDays/@Y-{back}', {'date': f'@D-{back}', 'users': us})
for mid, u in _uid.items():
    last = next((b for b in range(0, 45) if u in S.get(f'usageDays/@Y-{b}', {}).get('users', {})), None)
    if last is None: continue
    put('seen/' + u, {'uid': u, 'memberId': mid, 'first': f'@T-{random.randint(45, 80)}', 'last': f'@T-{last}', 'device': _dev[u],
                      'browser': random.choice(['Safari', 'Chrome', 'Chrome', 'Edge', 'Firefox'])})
_msgs = [('cn', 'Coach feedback on your crew', 1), ('ww', 'This week’s workout: Masters', 38), ('cancel', 'Class cancelled: Masters Sat AM', 14), ('welcome', 'Welcome to the VRC portal', 1),
         ('boatout', 'Please pick another boat: Fraser is Do Not Row', 2), ('wl', 'You got an erg from the waitlist', 1), ('csiss', 'Coach schedule: 2 things need attention', 3),
         ('cal', 'Updated: On Water: Fraser', 1), ('feerep', 'Weekly fee report', 3), ('invite', 'You’re invited to the VRC portal', 1)]
for i in range(70):
    k, subj, n = random.choice(_msgs)
    st = random.choices(['sent', 'failed', 'partial'], [.92, .05, .03])[0]
    rec = {'to': 'crew' if n > 1 else random.choice(members)[1].split()[0].lower() + '@example.com', 'subject': subj, 'at': f'@T-{random.randint(0, 29)}', 'status': st, 'kind': k, 'n': n,
           'via': random.choice(['email', 'email', 'email+slack'])}
    if st == 'failed': rec['error'] = 'Mailbox unavailable (550)'
    if st == 'partial': rec.update({'slack': n - 1, 'slackFailed': 1, 'error': 'SMTP timeout'})
    put(f'mailLog/demo_{k}_{i}', rec)
# erg room: erg 7 out of order, erg 12 still usable with a niggle, an extra erg 19 added
put('issues/demo-erg7', {'kind': 'erg', 'erg': 7, 'severity': 'unsafe', 'location': 'Monitor / PM5 won’t turn on', 'description': 'Screen stays blank after new batteries',
                         'photos': [], 'status': 'open', 'by': UIDS.get(members[5][0], 'demo-x'), 'at': '@T-1'})
put('issues/demo-erg12', {'kind': 'erg', 'erg': 12, 'severity': 'attention', 'location': 'Seat or rail', 'description': 'Seat squeaks', 'photos': [], 'status': 'open',
                          'by': UIDS.get(members[6][0], 'demo-x'), 'at': '@T-3'})
put('ergs/19', {'number': 19, 'model': 'Concept2 RowErg (PM5)', 'status': 'active', 'notes': 'Donated December 2026', 'addedAt': '@T-5'})
# change log (Usage & logs → Changes): made-up examples of what the server records
_nm = lambda i: members[i][1]
_who = [(_nm(0), False), (_nm(1), False), (_nm(2), False), ('Portal (automatic)', True)]
_chg = [('sessions', 'Changed Masters · Tue erg: time 18:00–19:00 → 18:15–19:15', 'masters-tue-erg', None),
        ('sessions', 'Cancelled Masters · Sat AM on {d} – Wind', 'masters-sat-am', 'd'),
        ('sessions', 'Reinstated Novice · Sat on-water on {d}', 'novice-sat', 'd'),
        ('sessions', 'Masters · Wed erg on {d}: coaches +' + _nm(1), 'masters-wed-erg', 'd'),
        ('bookings', 'Masters · Sat AM {d}: booked Athens 2004 (4x) – ' + ', '.join(_nm(i) for i in (4, 5, 6)), 'masters-sat-am', 'd'),
        ('bookings', 'Masters · Sat AM {d} (Inspire (4x)): +' + _nm(7), 'masters-sat-am', 'd'),
        ('bookings', 'Novice · Sat on-water {d} (Fraser (8+)): Athens 2004 (4x) → Fraser (8+); +' + _nm(8) + ' – “Crews arranged by the coach”', 'novice-sat', 'd'),
        ('bookings', 'Masters · Tue erg {d}: cancelled erg 7 – ' + _nm(9), 'masters-tue-erg', 'd'),
        ('members', 'Added member ' + _nm(10), None, None), ('members', 'Changed ' + _nm(11) + ': roles +coach; coaches Novice', None, None),
        ('members', 'Registered ' + _nm(12) + ' – Masters 2026/27', None, None), ('boats', 'Changed boat Fraser: status available → dnr; note “Cracked rigger”', None, None),
        ('admin', 'Changed program Novice: on-water limit 3 → 2', None, None)]
for i in range(45):
    area, text, sid, dd = random.choice(_chg); back = random.randint(0, 29); who, auto = random.choice(_who)
    rec = {'at': f'@T-{back}', 'area': area, 'action': 'changed', 'text': text.replace('{d}', 'last week' if back > 6 else 'this week'), 'byName': who, 'auto': auto, 'by': None if auto else 'demo-x'}
    if sid: rec['sessionId'] = sid
    put(f'changeLog/demo{i}', rec)
for mid, uid in UIDS.items(): put('accounts/' + uid, {'memberId': mid, 'at': '@T-60'})

def team_of(prog): return [m for m in members if m[4] == prog]
water = {k: v for k, v in SESS.items() if v['type'] == 'water' and v.get('start')}
erg = {k: v for k, v in SESS.items() if v['type'] == 'erg'}
club = [(k, b) for k, b in BOATS.items() if b['status'] == 'available' and b['ownership'] == 'club']
bk = 0
for week in (-3, -2, -1, 0, 1):
    for sid, s in water.items():
        prog = P[s['programId']]['name']; pool = [m[0] for m in team_of(prog)] or [m[0] for m in members[:30]]
        used = set(); random.shuffle(club)
        for k, b in club[:random.randint(2, 5)]:
            seats = b['seats']; crew = [x for x in random.sample(pool, min(seats, len(pool))) if x not in used][:seats]
            if len(crew) < seats: continue
            if week >= 0 and random.random() < .3: crew[-1] = None
            used.update(c for c in crew if c)
            if week == 0 and ADMIN not in used and prog == 'Masters' and seats <= 2 and len(crew) >= 1: crew[0] = ADMIN; used.add(ADMIN)
            cox = random.choice(pool) if '+' in b['currentRig'] else None
            put(f'bookings/demo{bk}', {'sessionId': sid, 'date': f'@W{week}:{s["weekday"]}', 'boatId': k, 'rig': b['currentRig'], 'crew': crew, 'cox': cox,
                'open': None in crew, 'crewMix': '100% Program Rowers', 'captain': crew[0], 'createdBy': UIDS.get(crew[0], 'demo-x'), 'notes': '', 'at': f'@T-{max(1, -week * 7)}'}); bk += 1
        if week < 0 or (week == 0):
            marks = {x: random.choices(['present', 'late', 'absent'], [90, 6, 4])[0] for x in used}
            put(f'attendance/{sid}_@K{week}:{s["weekday"]}', {'sessionId': sid, 'date': f'@W{week}:{s["weekday"]}', 'marks': marks})
    for sid, s in erg.items():
        prog = P[s['programId']]['name']; pool = [m[0] for m in members if m[4] in (s.get('eligible') or [prog])]
        for n, x in enumerate(random.sample(pool, min(len(pool), random.randint(4, 9)))):
            put(f'bookings/demo{bk}', {'sessionId': sid, 'date': f'@W{week}:{s["weekday"]}', 'boatId': None, 'rig': '', 'crew': [x], 'cox': None, 'erg': n + 1, 'open': False,
                'captain': x, 'createdBy': UIDS.get(x, 'demo-x'), 'notes': '', 'at': f'@T-{max(1, -week * 7)}'}); bk += 1

# a boat that went Do Not Row after the demo member booked it for next Saturday – shows the warning + "Switch to" buttons
_taken = {v['boatId'] for k, v in S.items() if k.startswith('bookings/') and v.get('sessionId') == 'masters-sat-am' and v.get('date') == '@W1:5'}
for _k, _v in S.items():  # the two people in the Do Not Row boat aren't in another boat that morning
    if _k.startswith('bookings/') and _v.get('sessionId') == 'masters-sat-am' and _v.get('date') == '@W1:5':
        _v['crew'] = [None if c in (MEMBER, members[5][0]) else c for c in _v['crew']]
        if _v.get('cox') in (MEMBER, members[5][0]): _v['cox'] = None
        _v['open'] = None in _v['crew']
_dnr = next(k for k, b in sorted(club) if b['seats'] == 2 and '2x' in b['rigs'] and k not in _taken)
S['boats/' + _dnr] = {**S['boats/' + _dnr], 'status': 'dnr', 'statusNote': 'Cracked fin box – waiting for the repairer'}
put(f'bookings/demo{bk}', {'sessionId': 'masters-sat-am', 'date': '@W1:5', 'boatId': _dnr, 'rig': '2x', 'crew': [MEMBER, members[5][0]], 'cox': None,
    'open': False, 'crewMix': '100% Program Rowers', 'captain': MEMBER, 'createdBy': 'demo-member', 'notes': '', 'at': '@T-1'}); bk += 1

# Novice next Saturday: everyone signed up without a boat (coach builds the crews with "Arrange crews" / "Suggest boats")
for _k in [k for k, v in S.items() if k.startswith('bookings/') and v.get('sessionId') == 'novice-sat' and v.get('date') == '@W1:5']: del S[_k]
for x in [m[0] for m in team_of('Novice')][:14]:
    put(f'bookings/demo{bk}', {'sessionId': 'novice-sat', 'date': '@W1:5', 'boatId': None, 'rig': '', 'crew': [x], 'cox': None, 'open': False,
        'captain': x, 'createdBy': UIDS.get(x, 'demo-x'), 'notes': '', 'at': '@T-1'}); bk += 1

rk = 0
WORK = [('2k test', 2.0), ('5k steady', 5.0), ('6k steady', 6.0), ('8k UT2', 8.0), ('10k UT2', 10.0), ('3 x 2k', 6.0), ('12k on the water', 12.0), ('16k on the water', 16.0)]
for mid, dn, fn, ln, prog in members:
    n = 40 if mid == ADMIN else random.randint(4, 22)
    split = random.uniform(108, 135) - (6 if mid == ADMIN else 0)
    for _ in range(n):
        w, km = random.choice(WORK); water_ = 'water' in w
        d = random.randint(0, 70)
        put(f'results/demo{rk}', {'memberId': mid, 'by': UIDS.get(mid, 'demo-x'), 'date': f'@D-{d}', 'type': 'water' if water_ else 'erg', 'program': prog, 'workout': w, 'km': km,
            'timeSec': int(km * 2 * split * (1.25 if water_ else 1)), 'spm': random.choice([18, 20, 22, 24]), 'notes': '', 'likes': {}}); rk += 1
# a recent result of the demo member with likes, so the Home "♥ likes on your …" note shows
put('results/demo-liked', {'memberId': MEMBER, 'by': 'demo-member', 'date': '@D-1', 'type': 'erg', 'program': members[2][4], 'workout': '2k test', 'km': 2.0, 'timeSec': 476,
    'spm': 30, 'notes': 'New PB!', 'likes': {'demo-admin': '@T-1', 'demo-coach': '@T-0'}})
put('results/demo-liked-a', {'memberId': ADMIN, 'by': 'demo-admin', 'date': '@D-2', 'type': 'water', 'program': members[0][4], 'workout': '12k on the water', 'km': 12.0, 'timeSec': 3540,
    'spm': 20, 'notes': '', 'likes': {'demo-member': '@T-1', 'demo-coach': '@T-1'}})
put('results/demo-liked-c', {'memberId': COACH, 'by': 'demo-coach', 'date': '@D-1', 'type': 'erg', 'program': members[1][4], 'workout': '6k steady', 'km': 6.0, 'timeSec': 1500,
    'spm': 22, 'notes': '', 'likes': {'demo-member': '@T-0'}})
put('challenges/demo-hawaii', {'title': 'Erg to Hawaii', 'emoji': '🌺', 'kind': 'team', 'metric': 'km', 'goal': 4330, 'types': 'erg', 'includeCross': False, 'programs': [], 'start': '@D-28', 'end': '@D+28',
    'optIn': False, 'participants': {}, 'description': 'Together we row from Vancouver across the Pacific to Honolulu. Every erg metre you log moves the club closer.',
    'milestones': 'Jericho Beach | 0\nVictoria | 105\nCape Flattery – open ocean | 215\nHalfway across the Pacific | 2165\nKauaʻi in sight | 4130\nHonolulu, Hawaii | 4330', 'by': 'demo-coach', 'at': '@T-28'})
put('challenges/demo-month', {'title': 'Kilometre King & Queen', 'emoji': '👑', 'kind': 'leaderboard', 'metric': 'km', 'types': 'all', 'start': '@D-14', 'end': '@D+16', 'programs': [], 'optIn': False, 'participants': {},
    'description': 'Most kilometres this month – erg and water both count.', 'by': 'demo-coach', 'at': '@T-14'})

eights = [k for k, b in BOATS.items() if b['seats'] == 8][:1]; quads = [k for k, b in BOATS.items() if b['seats'] == 4][:2]
put('regattas/demo-head', {'name': 'Head of the Lake (demo)', 'location': 'Burnaby Lake', 'status': 'entered', 'start': '@D+12', 'end': '@D+12', 'awayFrom': '@D+11', 'awayTo': '@D+13',
    'entryDeadline': '@D+5', 'link': '', 'notes': 'Made-up regatta for the demo.', 'boatIds': eights + quads, 'files': [],
    'entries': [{'id': 'e1', 'no': '12', 'event': 'Masters Mixed 8+', 'day': '@D+12', 'time': '09:30', 'rig': '8+', 'crew': [m[0] for m in members[3:11]], 'cox': members[11][0], 'boatId': (eights or [None])[0], 'fee': 120},
                {'id': 'e2', 'no': '27', 'event': 'Masters W 4x', 'day': '@D+12', 'time': '11:00', 'rig': '4x', 'crew': [m[0] for m in members[12:16]], 'cox': None, 'boatId': (quads or [None])[0], 'fee': 80}],
    'pub': {'published': True, 'programs': ['Masters'], 'requiredShifts': 1, 'meet': 'Boathouse, 6:30 am', 'address': 'Burnaby Lake Rowing Pavilion'},
    'shifts': [{'id': 's1', 'kind': 'loadVRC', 'place': 'vrc', 'date': '@D+11', 'start': '17:00', 'end': '19:00', 'need': 6, 'notes': '', 'version': 1}]})
put('boatHolds/demo-head', {'kind': 'regatta', 'name': 'Head of the Lake (demo)', 'boatIds': eights + quads, 'from': '@D+11', 'to': '@D+13'})
put('regattaPublic/demo-head', {'name': 'Head of the Lake (demo)', 'location': 'Burnaby Lake', 'status': 'entered', 'start': '@D+12', 'end': '@D+12', 'pub': {'published': True, 'programs': ['Masters'], 'requiredShifts': 1, 'meet': 'Boathouse, 6:30 am'},
    'shifts': [{'id': 's1', 'kind': 'loadVRC', 'place': 'vrc', 'date': '@D+11', 'start': '17:00', 'end': '19:00', 'need': 6, 'notes': '', 'version': 1}], 'entries': []})
for i, (n, loc, a) in enumerate([('Spring Sprints (demo)', 'Vancouver, WA', 60), ('Western Masters (demo)', 'Burnaby Lake', 150), ('Masters Championships (demo)', 'Victoria', 220)]):
    put(f'regattas/demo-r{i}', {'name': n, 'location': loc, 'status': 'planned', 'start': f'@D+{a}', 'end': f'@D+{a + 1}', 'boatIds': [], 'files': [], 'entries': [], 'notes': ''})

# maintenance teams: singles in pairs, everything else one boat a team
put('appSettings/maintenance', {'season': '@SEASON', 'signupOpen': True, 'rounds': [{'id': 'r1', 'due': '@D-12'}, {'id': 'r2', 'due': '@D+10'}, {'id': 'r3', 'due': '@D+60'}, {'id': 'r4', 'due': '@D+110'}, {'id': 'r5', 'due': '@D+160'}, {'id': 'r6', 'due': '@D+215'}],
    'guidelines': '* Novice and Junior boats are looked after by their program\n* Agree a time with your team and mark the round done here\n* Doing maintenance doesn’t give your crew priority for the boat\n* Found damage? Report it straight away'})
mboats = [(k, b) for k, b in BOATS.items() if b['ownership'] == 'club' and b['status'] != 'retired']
singles = [x for x in mboats if x[1]['seats'] == 1]; others = [x for x in mboats if x[1]['seats'] != 1]
groups = [singles[i:i + 2] for i in range(0, len(singles), 2)] + [[x] for x in others]
masters_pool = [m[0] for m in members if m[4] in ('Masters', 'Intermediate', 'Rec', 'Para')]; random.shuffle(masters_pool)
order = 0; t = 0
for g in groups:
    seats = max(b['seats'] for _, b in g); prog = g[0][1].get('maintenanceProgram') or 'Masters'
    owned = prog in ('Novice', 'Juniors'); spots = 0 if owned else (12 if seats >= 8 else 6 if seats >= 4 else 3)
    crew = [] if owned else [masters_pool.pop() for _ in range(min(len(masters_pool), max(0, spots - random.randint(0, 2))))]
    if not owned and t == 0 and ADMIN not in crew: crew = [ADMIN] + crew[:-1]
    tid = f'demo-t{t}'; t += 1
    put('maintTeams/' + tid, {'season': '@SEASON', 'label': ' + '.join(f"{b['currentRig']} {b['name']}" for _, b in g), 'boatIds': [k for k, _ in g], 'equipment': '', 'program': prog, 'programOwned': owned,
        'secondRiggers': random.random() < .3, 'crew': crew, 'spots': spots, 'unmatched': [], 'order': order}); order += 1
    if random.random() < .8: put(f'maintDone/{tid}_r1', {'teamId': tid, 'round': 'r1', 'date': f'@D-{random.randint(13, 30)}', 'by': 'demo-x', 'memberIds': crew[:2], 'notes': random.choice(['', '', 'Tightened riggers, cleaned tracks', 'Stroke seat wheel worn – watch next round'])})
for i, eq in enumerate(['Blades', 'Safety boats', 'Ergs']):
    crew = [masters_pool.pop() for _ in range(min(len(masters_pool), 4))]
    put(f'maintTeams/demo-e{i}', {'season': '@SEASON', 'label': eq, 'boatIds': [], 'equipment': eq, 'program': 'Masters', 'programOwned': False, 'secondRiggers': False, 'crew': crew, 'spots': 6, 'unmatched': [], 'order': order}); order += 1
put('partsRequests/demo-p1', {'by': 'demo-x', 'memberId': members[5][0], 'boatId': club[0][0], 'equipment': '', 'item': 'Footstretcher heel ties', 'qty': 2, 'urgency': 'soon', 'notes': '', 'status': 'open', 'at': '@T-2'})
put('partsRequests/demo-p2', {'by': 'demo-admin', 'memberId': ADMIN, 'boatId': None, 'equipment': 'Blades', 'item': 'Blade collars', 'qty': 4, 'urgency': 'later', 'notes': 'Size 43mm', 'status': 'ordered', 'at': '@T-6'})

put('issues/demo-i1', {'boatId': club[1][0], 'severity': 'unsafe', 'description': 'Crack near the bow ball – do not row until checked.', 'status': 'open', 'by': 'demo-member', 'reporter': MEMBER, 'at': '@T-1', 'photos': []})
put('issues/demo-i2', {'boatId': club[2][0], 'severity': 'attention', 'description': 'Seat 2 wheel squeaks.', 'status': 'open', 'by': 'demo-coach', 'reporter': COACH, 'at': '@T-4', 'photos': []})
for i in range(8):
    k, b = random.choice(club)
    put(f'maintenance/demo-l{i}', {'boatId': k, 'date': f'@D-{random.randint(3, 60)}', 'program': b.get('maintenanceProgram') or 'Masters', 'crew': ', '.join(m[1] for m in random.sample(members, 2)), 'notes': random.choice(['Round 1 maintenance', 'Replaced heel ties', 'Rigger nuts tightened']), 'completed': True, 'by': 'demo-x', 'at': f'@T-{i + 2}'})
put('feeRules/masters', {'enabled': True, 'noShowFee': 15, 'lateFee': 10, 'lateHours': 12, 'closeMin': 10})
put(f'fees/late_demo_{MEMBER}', {'memberId': MEMBER, 'kind': 'late', 'amount': 10, 'status': 'charged', 'sessionId': 'masters-sat-am', 'date': '@D-6', 'program': 'Masters', 'at': '@T-6'})
for i, (ty, title, st, votes) in enumerate([('feature', 'Show the weather forecast on session pages', 'planned', 7), ('bug', 'Calendar invite shows the wrong time on one phone', 'progress', 3), ('feedback', 'Love the new maintenance teams!', 'new', 5)]):
    put(f'feedback/demo-f{i}', {'type': ty, 'page': 'programs', 'title': title, 'details': 'Made-up example for the demo.', 'by': 'demo-member', 'name': members[2][1], 'votes': {f'v{j}': '@T-1' for j in range(votes)}, 'status': st, 'at': f'@T-{i + 1}'})
for mid in [m[0] for m in members if 'cox' in S['members/' + m[0]]['roles']][:4]:
    put('coxAvail/' + mid, {'offered': True, 'weekly': {'masters-sat-am': True}, 'dates': {}})
put(f'openErg/demo-o1', {'memberId': ADMIN, 'by': 'demo-admin', 'date': '@D+2', 'start': '07:00', 'end': '08:00', 'erg': 3, 'notes': ''})

out = os.path.join(here, '..', 'public', 'demo', 'seed.js')
os.makedirs(os.path.dirname(out), exist_ok=True)
open(out, 'w').write('// Made-up demo data – generated by tools/make_demo_seed.py. Every person here is invented.\nexport default ' + json.dumps(S, ensure_ascii=False, separators=(',', ':')) + ';\n')
print(len(S), 'documents', os.path.getsize(out) // 1024, 'KB')
