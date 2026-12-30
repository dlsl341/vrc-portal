# VRC Rowing Portal – project guide

Member portal for the Vancouver Rowing Club: **Programs** (weekly sessions, boat/erg booking),
**Fleet** (boats, rigging, status, damage, maintenance) and **Members** (directory, profiles,
history). Built with Claude in Nov 2026 as a claude.ai artifact, then moved to Firebase.
The person who commissions changes is a club volunteer, not a developer: explain changes in plain
language, and keep the "propose → preview link → merge" workflow.

## Architecture
- **No build step.** `public/index.html` is the whole app (HTML + CSS + one `<script type="module">`).
  Firebase SDK v10 is loaded from gstatic in `public/js/firebase-adapter.js`.
- **`public/js/firebase-adapter.js`** implements a small backend interface the app was written
  against (from the claude.ai version): `claude.use('db' | 'user' | 'assets' | 'downloads')`.
  Keep the app talking to that interface; put Firebase specifics in the adapter. It also renders the
  sign-in screen (Google + email link) and first-run "Make me the owner" setup.
  - `db`: Firestore-shaped wrapper (`doc(path)`, `collection(path)`, `onSnapshot`, `set`, `update`…);
    errors are mapped to `invalid_argument` (permission), `unavailable`, `quota_exceeded`.
  - `user`: `canEdit()` = admin, `can('data.write')` = linked member or admin, `id()` = Firebase uid.
  - `assets.upload()` returns the Storage **download URL as the id**; the app stores it and shows it
    via `blobUrl(id)`.
- `public/js/config.js` – Firebase web config (not secret) and club constants.
- `firestore.rules`, `storage.rules` – the real access control. **Tests:** `tests/firestore.rules.test.js`.
- `.github/workflows/deploy.yml` – PRs: rule tests + preview channel link. `main`: tests → deploy
  hosting + Firestore rules + Storage rules + functions. Secrets: `FIREBASE_SERVICE_ACCOUNT`, `C2_CLIENT_SECRET`.

- **Admin page** (`#admin`, nav item shown to admins only, red badge = pending profile requests): requests
  to approve/decline, club admins roster, shortcuts. The Members page links there when requests wait.

- **Results page** (`#results`): members log erg/on-water results (km + time primary; split /500m and
  ~watts computed), filter by program/type/period, a top-km board, and ♥ likes (Home note “♥ N likes on your <workout>” via `homeLikesHtml`/`newLikes` – likes from others newer than
  `memberPrefs/{uid}.likesSeen` (≤14 days); "Got it" or opening the only liked result (`#results-<id>`, shown on top as `.res-focus`)
  sets likesSeen; no messages sent). **Privacy** (`memberPrefs.hideRank` / `hideResults`, Edit my details → Privacy): `rankHidden(mid)` drops a member from
  `lbRows`, the top-km board and `chBoard` names (team totals keep them); `resHidden(mid)` filters `resultsList` (Results list,
  member cards, profile → "keeps their results private") and challenge Latest pieces; hideResults implies rankHidden. Self, coaches
  (`isCoach`) and admins see all (`privSeeAll`), with a 🔒 `privTag`. UI-only – results stay readable under the rules. "Log result" also
  appears on your own booking once a session has started. Rules: own results only; others may only
  add/remove their own key in `likes`. **Cross-training** (`machine` bike/skierg/multierg/…, see `isCross`) is
  listed but excluded from km/time totals, member-card km, the top-km board and leaderboards.
  Distances are stored in km; cards show < 2 km in metres (`fmtDist`); the log form has a km/m toggle
  (`formKm`, last choice remembered in localStorage `vrcDistUnit`).

- **Attendance**: coaches (members with the `coach` role, set by an admin under Edit member → Roles)
  and admins get "✓ Check in athletes" on a session sheet from the day of the session. Present / Late /
  No-show per booked person, walk-ins, "mark the rest present". Stored in `attendance/{sessionId}_{YYYYMMDD}`
  `{sessionId, date, marks{memberId: present|late|absent}}`. Shown as ✓/⏱/✗ on the sheet and as an
  Attendance section + badges on member profiles; walk-ins count as sessions.

- **Leaderboard** (`#leaderboard`, linked from Results and the Programs schedule): one or more programs
  (`S.lbProgs` = list of names, or 'all'; chips toggle, "All programs" resets), rank by
  Kilometres / Time (from `results`, by `program`), Sessions (every session taken part in, from `allActs()`:
  past bookings not cancelled/no-show, walk-ins, open erg (counted for the member's own programs), imported history) or Best 2k erg (2.000 km erg results); period + erg/water filters; podium for top 3.

- **Club challenges** (Training ▾ Club challenges, `#challenges`, detail `#challenge-<id>`; tab bar Training): coaches +
  admins build challenges (`challenges/{id}`: title, emoji, kind team|leaderboard|personal, metric km|min|pieces, goal,
  start, end, types erg|water|all, includeCross, programs[] (names; empty = all), optIn + participants{memberId}, description,
  milestones "Place | distance" per line). Progress is computed in the browser from `results` (incl. Concept2 imports) –
  nothing separate to log (`chResults`/`chVal`/`chBoard`). Detail page: tiles (total vs goal, this week, rowers, you), a
  journey track SVG with milestones for team goals (`chTrack`), leaderboard (this week / whole challenge, program
  filter, mini bars for personal goals), program standings (tap → rowers), latest pieces, "+ Log a piece", Join/Leave
  when optIn. Templates in `CH_TEMPLATES` (Erg to Hawaii 4,330 km – modelled on keeprowing.filetrack.com, monthly
  km leaderboard, 100 km club, show-up challenge). Rules: coaches/admins write; members only their own participants key.
- **Scheduled maintenance** (Maintenance tab, `maintJobs`): admins schedule a boat + task + time + crew.
  The form suggests free slots (07:00–21:00, avoiding every on-water session ±30 min, the boat's bookings
  and other jobs) and shows a day timeline + clash warnings ("Schedule anyway" to override). A scheduled
  boat is hidden from booking during overlapping sessions. Members join/leave with "I can help"; crew add it
  to their calendar (reuses the booking calendar helpers) and can mark it done (also writes a `maintenance`
  log). Admins get "Email crew" (mailto with calendar links).

- **Open erg** (`#openerg`, "+ Open erg" on Programs): members book an erg (30 min – 2 h, 06:00–21:30, up to
  6 days ahead) in slots with no scheduled erg session; lowest free erg, 18 kept for Para. `openErg`
  (memberId, by, date, start, end, erg, notes). Calendar invite; "Log result" afterwards (result
  `bookingId: 'oe_<id>'`); counts in member history as "Open erg". Rules: own bookings only.
- **Erg waitlist** (`waitlist/{sid}_{YYYYMMDD}_{memberId}` {sessionId, date, memberId, group, by, t ms, at}): on an erg session
  with erg blocks, a member whose block (or the session) is full gets "Join the <group> waitlist" – one line per group
  (Masters / Intermediate …). Session page shows "You're #N" + a Waitlist panel (admins can remove); Home lists it.
  Trigger `ergWaitlistPromote` (bookings written: erg booking deleted/emptied before start, class not cancelled) gives the
  erg to the first in that erg's group (after `ergOpenTime` anyone waiting, never an `only` block), creates the booking
  (`fromWaitlist:true`), deletes the entry and emails them (`waitlistEmail`). Pure logic in `functions/waitlist.js`
  (tests/waitlist.test.mjs). Rules: own entry only, `t` within 5 min of server time (can't jump the line), no updates.
  No automatic promotion at noon itself (would need a scheduler) – after noon waiters can grab any free erg.
- **No-show / late-cancel fees** (Admin page → "No-show & late-cancel fees"; `feeRules/{programId}` {enabled, noShowFee,
  lateFee, lateHours (default 12), closeMin (default 10)}). Server (`functions/index.js`, pure logic `functions/fees.js`,
  tests/fees.test.mjs): `feeOnCancel` (bookings, with auth context) – a member removing **themselves** inside the late
  window gets `fees/late_{sid}_{YYYYMMDD}_{mid}` status `pending` + `snapshot` of who was booked; admins removing people
  never charge. `feeSweepEvery10` (Cloud Scheduler, every 10 min): once class closes (start + closeMin) settles pending
  late fees (waived if a newcomer took a place – one newcomer per cancel, earliest first – or they booked back in; all
  waived if the class was cancelled) and charges no-shows = booked but not marked present/late in `attendance`; no
  attendance → nobody charged, `feeRuns/{sid}_{YYYYMMDD}.noAttendance` (flagged in report). `feeOnAttendance` waives a
  no-show when the coach later checks them in. `feeEmails` emails the member on charged / removed. `feeWeeklyReport`
  Sunday 20:00 UTC-7 (`Etc/GMT+7`) BCCs admins (opt-out `memberPrefs/{uid}.feeReports=false`) with a CSV; "Email me this
  report now" = `feeReports/request`. Rules: admins write feeRules and may only change fee status (waive / re-apply);
  members read their own fees. Session page shows the policy line; cancel/leave warn when it would be late.
  Scheduled functions need the deploy service account to have **Cloud Scheduler Admin**.
- **Regattas** (`#regattas`, Fleet ▾ Regattas `[data-reg]`; planning = admins + Regatta committee + Dockmaster, everyone else
  gets the member view – see slice 2 below; Coming up (all future regattas) sits left of the calendar): a year
  calendar (12 mini months, coloured days per regatta, click an empty day to add one there) + cards (Coming up / Earlier).
  `regattas/{id}` (admin-only: name, location, status planned|entered|done|cancelled, start, end, awayFrom/awayTo (default
  start−1 / end+1), link, notes, boatIds[], files[{name,url,size,type,at,by}]). Saving also writes the public
  `boatHolds/{id}` {kind:'regatta', name, boatIds, from, to}; `boatHeld(bid,d)` hides those boats from booking (same
  places as `boatInMaint`) and fleet cards show "🏁 Away / Going away" (next 21 days). Existing bookings that clash are
  listed on the form and the card (⚠ count) – not cancelled. Uploads go to Storage `docs/<id>/<name>` (pdf, office,
  csv, images ≤ 20 MB; adapter `upload(blob,{folder:'docs',name})`). "Add to calendar" downloads an all-day .ics.
- **Regatta planning (Phase 3, slice 1)**: `Regatta committee` role (`roles` includes `regatta`; rules `isRegattaCommittee()`)
  sees/edits regattas like admins (`canRegatta()`, nav `[data-reg]`). Cards open `#regatta-<id>` with tabs Overview /
  Entries / Reports / Costs. `regattas/{id}.entries[]` {id, no, event, day, time, rig, crew[] bow→stroke, cox, boatId,
  oars (set name), fee, notes}; "📋 Paste entries" reads tab/| rows (Event# | Event | Day | Time | Class | Boat | Crew |
  Cox | Oars | Fee) matching names. Saving an entry adds its boat to `boatIds` + `boatHolds`. `entryIssues`: empty seats,
  no boat, rig not possible, boat not available, boat/rower clashes (on-water window = race −before/+after min,
  `regattas.settings`), re-rig between consecutive uses. Reports: `bladePeaks` (peak simultaneous sculls pairs and sweep
  bow/stroke side – seat parity, seat 1 = bow – and per oar set, + spares), `loadList` (riggers = seats × per-seat
  setting, extra riggers for other rig styles), printable allocation + loading checklist (`regPrint`, print CSS
  `.print-area`), CSV. Costs: entry fees (from entries; actual total scales), cost lines est/actual, transport split
  equally or by races; per-person CSV. Server `emailOnBoatHold` emails crews already booked in a boat that goes away.
- **Regatta planning, slice 2 (people)**: committee tabs People / Shifts / Info pack. `regattas.pub` {published, programs
  (recommend to), requiredShifts (default 1), sessions "name | date | start | end" lines, meet, address (→ Google Maps
  link), directions, coxMeet{date,time,place}, videos (lines), album, notes}; `regattas.recommended{memberId: note|true}`;
  `regattas.shifts[]` {id, kind (SHIFT_KINDS loadVRC|unloadVenue|loadVenue|unloadVRC|rigging|driver|helper|other), place
  vrc|venue, date, start, end, need, notes, version, history[{at,by,from,to}]} – editing time/place bumps version.
  Server `regattaMirror` copies published regattas to `regattaPublic/{id}` (no fees/costs/files; unpublished → deleted)
  and on shift time/place change re-sends invites (same UID, higher SEQUENCE; removed shift → CANCEL + signup deleted).
  `shiftSignups/{rid}_{shiftId}_{memberId}` {by uid, kind self|group|sub, subFor} → `shiftSignupInvite` emails an .ics
  (nodemailer `icalEvent`, `functions/ics.js`, tests/ics.test.mjs); a sub counts toward `subFor`'s required shifts.
  `regattaInterest/{rid}_{memberId}` {level yes|maybe|no, events, spectator}; `driverApprovals/{memberId}` {status
  pending|approved|declined, note} – driver shifts need approval (UI). Attendees = entry crews + "Going"; People tab
  lists who has fewer shifts than required (nobody is blocked). `regattaReminders` (daily 08:00 UTC-7): entry deadline
  in 7 / 2 days → admins + members with the regatta role; shift tomorrow → everyone signed up. Members (nav Fleet ▾
  Regattas, `[data-reg]` shown to all linked members) get `viewMemberRegattas` / `viewMemberRegatta`.
- **Regatta planning, slice 3 (equipment)**: crew categories from `memberPrefs.gender` (W/M/X) + `birthYear` (profile +
  member form) → `crewCat` (W / M / Mix; Masters band by average rower age in the race year, `MASTERS_BANDS` A 27 … M 89;
  warns on invalid mixed (`appSettings/regatta.mixedRule` half|any, `coxCounts`), gender vs event name, or band too young
  for the event letter). Tabs "Trailer & checklist" (`regattas.trailers[]` {id,name,racks,driver,boats[]} from club
  `appSettings/regatta.trailers`, checklist copied from the club template, private gear list, 🖨 load list by trailer)
  and "Dockmaster" (`dockItems`: boats, oar sets, blades, spare riggers, private gear → `regattas.dock{key:{out,back}}`).
  `privateGear/{id}` {regattaId, memberId, by, item, qty, notes} – members add their own from the member regatta page.
  Role `dockmaster` = same rights as the committee. Fleet page has a "📅 Boats away" 12-week timeline from `boatHolds`.
- **Ergs** (`#ergs`, Fleet ▾ Ergs): numbers 1–18 by default (`ERG_DEFAULT`) + `ergs/{n}` {number, model, serial, notes, status active|retired,
  addedAt, retiredAt, retiredWhy} (admins write, all read). Broken = open `issues` {kind:'erg', erg:n, severity 'unsafe' (out of order) |
  'attention' (still usable), location = problem from `ERG_PROBLEMS`}. `ergsOut()` (broken ∪ retired) filters `ergChoices` (wraps `ergChoicesAll`)
  and `oeErgsFree` (now `activeErgs()`); `ergOutLine()` on erg session pages + Open erg; global `[data-ergrep]` → `ergIssueForm`; `ergDrawer`,
  `ergMachineForm`, `ergRetireForm`, `ergFixForm`. Server: `ergsOutOfUse()`, `ergOutMoves` (issue → out of order) / `ergRetireMoves` (retired) →
  `moveOffErg`: session bookings moved by `movesOffBroken` (own block → unreserved → after open time any non-"only"; edit note → crew email via
  `emailOnBookingEdit`), open erg by `openErgMoves` (+ email); `ergWaitlistPromote` never hands out an erg out of use; `emailAdminsOnIssue`
  handles ergs (`issueEmail({erg})`). Pure logic + tests in functions/waitlist.js. Change log covers `issues` + `ergs`.
- **Boat photos** (Fleet → admin "📷 Boat photos"): boats have `manufacturer` (shown as **Make**) + optional `model`, `photo`
  (own photo URL), `photoCredit`. Shared photos in `boatModels/{bmKey(make,model,seats)}` {make, model, seats, photo, credit}
  (key = slugs `make_model|any_seats`; admins write). `boatPhoto(b)`: own photo → make+model+seats → make+seats (any model)
  → none, then `boatOutline(rig,seats)` draws an original top-view SVG (riggers per seat, cox circle for +). Shown only in
  the boat drawer (`.bph.big`) – the user preferred Fleet cards without pictures. Never scrape builder images – admins upload their own / permitted ones.
- **Maintenance teams** (Maintenance page, above scheduled jobs; replaced the "2026/27 Boat Maintenance" sheet):
  `appSettings/maintenance` {season, rounds[{id r1…, due}], guidelines}; `maintTeams/{id}` {season, label, boatIds[], equipment,
  program, programOwned (Novice/Juniors – coaches mark done), crew[memberIds], secondRiggers, unmatched[], order};
  `maintDone/{teamId}_{roundId}` {teamId, round, date, by uid, memberIds, notes} (crew / program coaches / admins; also
  writes a `maintenance` log per boat). `partsRequests` {by, memberId, boatId|equipment, item, qty, urgency, status
  open|ordered|done} – role `inventory` (Inventory team) + admins see/update; trigger `partsRequestEmail`. Server
  `maintReminders` (daily 08:10 UTC-7, pure logic `functions/maintenance.js`, tests/maintenance.test.mjs): 7 days before
  + 3 days overdue. Admin "📋 Paste roster" = `parseRoster` (TSV from Excel/Sheets with quoted multi-line cells, carries
  merged cells down, finds header by "Crew" + "Due …", fuzzy boats `bestMatch`, people `matchPerson` – same last part,
  first-name typo only if ≥5 letters; optional "add the people not found as new members"). Overdue → admin Home alert.
  **Sign-ups (no spreadsheet after season 1):** `appSettings/maintenance.signupOpen`; team `spots` (`defSpots`: 3 for 1x pair/2x,
  6 for 4, 12 for 8; admins backfill missing spots once); members Join/Leave (rules: only own id in `crew`, keys crew/updatedAt,
  join needs signupOpen + size ≤ spots, never programOwned). Admin fold-out: members without a team (`needsTeam` = has
  current non-Novice/Junior programs, on no team) with Assign selects; boats without a team → `boatTeamsCreate`.
  "Start next season…" (`nextSeasonForm`) copies teams (+ crews optional) to a new season, due dates +364 days.
- **Developer feedback** (`#feedback`, top nav "Feedback" + ☰ Club ▸ "Developer feedback", `[data-fb]`): members report
  🐞 bugs / 💡 feature requests / 💬 feedback (`feedback/{id}`: type, page (prefilled from `S.prevView`), title, details,
  steps, expected, photos (≤3: `photoField(3,…)` + `enablePhotoField(3)` thumbnail picker – adds up, × removes, toast when over the limit; `uploadPhotos`), device + portal version auto-added, by, name, votes{uid}, status
  new|planned|progress|hold|done|wont, adminNote, exportedAt). Everyone reads and ▲ +1s (own key only); authors edit/delete
  while "new"; admins set status/reply. Admin tools: tick items (or "Select all shown") → **📋 Copy for Claude** /
  **⬇ Download .md** (`fbClaudeText`: a self-contained brief pointing at this repo + CLAUDE.md, marks `exportedAt`).
  Admin page toggle hides the tab from members (`appSettings/features.feedback=false`; read via `feat()`); admins
  always see it.
- **Help & how-to** (`#help`, `#help-<id>`; round **?** button in the header next to My profile, ☰ Club ▸ "Help & how-to",
  "? Help" on Home): guides live in **`public/help/articles.md`** (format in its header comment: `## id | Title |
  audience | page`, audience all|coach|committee|admin filtered by role, page = view key for "Help for <page you came
  from>" via `S.prevView`), rendered by `mdLite` with search. "What's new" reads `public/changelog.json`, rewritten by the
  deploy job from the GitHub releases (PR titles – so write PR titles members can understand).
- **Coxswains** (`#coxswains` tab, `coxAvail/{memberId}`: offered, weekly{sessionId:true}, dates{"<sid>_<YYYYMMDD>": yes|no}):
  a coxswain = Cox role OR member ticked "I can cox" on their profile (`offered`). They mark availability per
  on-water session for the next 2 weeks (+ "Every week"). Booking form's cox seat lists available coxswains
  first (`coxOpts`); session sheets show a cox bar; the tab shows boats needing a cox and who's available.
  Profiles show a Coxswain section. Rules: own doc, admins any.
- **Concept2 Logbook** (see `docs/CONCEPT2.md`): "Connect Concept2" on My profile → OAuth (read-only) →
  server function `functions/index.js` (`/c2/*` via Hosting rewrite) imports results as `results/c2_<id>`
  (`source:'concept2'`) and follows webhooks. Tokens in `c2Tokens`/`c2Users` are server-only. Client
  secret = GitHub secret `C2_CLIENT_SECRET`, written to `functions/.env` at deploy.
  **Catch-up** `c2Catchup` (every 3 h): `importSince(uid, 3 days)` for every `c2Tokens` doc → `c2Links.lastAuto` / `lastError` (My profile ⚠
  "reconnect"), totals in `c2Status/state` {lastRun, connected, ok, fail, added, lastWebhook, webhooks, lastWebhookOk} (admin-read; Admin page
  `c2AdminHtml`). The webhook now parses `req.rawBody` when the body wasn't parsed as JSON and logs every message to c2Status.

- **Member emails** (see `docs/EMAIL.md`): Firestore triggers in `functions/index.js` send a welcome email on
  approval (`accounts/{uid}` created) and a decline note (`claims/{uid}` → rejected) over SMTP (nodemailer;
  GitHub secrets SMTP_HOST/PORT/USER/PASS, MAIL_FROM). Once-only via `mailLog/{key}` (admins can read;
  Admin page lists recent emails). Unconfigured = skipped. **Damage reports** (`issues/{id}` created) email all
  admins + owner in one BCC'd message (⚠ UNSAFE in the subject for unsafe boats, photos included); an admin
  opts out with the Admin-page toggle (`memberPrefs/{uid}.issueEmails = false`).

- **Cancelling a class**: coaches + admins get "Cancel class" / "Reinstate class" on a session page (today or later).
  Reason code (air/wind/lightning/holiday/other → `CANCEL_REASONS`), notes, "email the N signed up". Stored on
  `occurrences/{sid_YYYYMMDD}` (cancelled, reasonCode, reason, cancelNotes, cancelledBy/At, notify, notified,
  notifyReinstate, reinstateNotes/At). Trigger `emailOnCancel` BCCs everyone booked (crew + cox). Coaches may
  only write those fields (rules); "Edit this date" no longer cancels and merges instead of overwriting.

- **Home dashboard** (`#home`, the default page; brand link + first nav/tab item): greeting + quick actions,
  **urgent** notes only above the tiles (cancelled-booking heads-up, admin `urgentAdm` = boats with an open unsafe issue),
  everything else in one `.home-alerts` block under the charts, above the coach-schedule note and Coming up (admin alerts, coach notes, likes) – the stats are the hero, tiles (rowing km this week vs same point last week, sessions,
  month vs last month, time), "this week by day" + weekly/monthly 12-period trend (`columnChart`, single
  series SVG with hover tooltips; rowing only via `kmOf`/`isCross`), and Coming up (bookings incl. cox,
  open erg, maintenance crews). `[hidden]` is forced to display:none globally.

- **Versions**: each live deploy is `v1.<GitHub run number>`, stamped into `public/version.json` (version, sha,
  date, title = PR title) by the deploy job and recorded as a GitHub release (tag = version). Shown in the
  footer and on the Admin page ("Portal version"). Previews show "preview #<PR>". Roll back by
  redeploying a release tag or Firebase Hosting → Release history.
- **PCOC card** (profile section `pcocHtml`/`bindPcoc`, shown when `canSeePrivate`): `memberPrivate[mKey(id)].pcoc` {url, type, name, cardNo,
  uploadedAt, by, checkedBy, checkedByName, checkedAt}. Self or admins upload (image shrunk by `shrinkPhoto`, or PDF ≤10 MB) via adapter
  `upload(blob,{folder:'private'})` → Storage `private/<uploader uid>/<id>_<name>` (storage.rules: only that uid reads/deletes directly;
  others see it through the stored download link). **Approval is admin-only**: "✓ Approve PCOC" sets `members.pcoc=true` + `pcocDate`
  (members/ is admin-write in rules) and stamps the card checkedBy/At; "Withdraw approval" undoes both; a new upload clears the stamp
  (status stays). `pcocState` shows Approved / Waiting; `pcocPending()` = cards without a stamp → admin Home note with names.
- **Member number**: `memberPrivate.memberNo` (self + admins). Admins edit it (duplicate check); members
  see it read-only; optional on join requests (`claims.memberNo`, copied on approval, ✓/✗ vs file); admins
  can search the directory by it.
- **Invitations** (`invites/{token}` {memberId, email, by, byName, at, expiresAt (+14 d), status pending|used, usedBy/At,
  mailError}; admin-only): "+ Add member" has "Email an invitation" (ticked by default, needs the email field); unlinked
  member profiles get "✉ Invite to the portal / Resend invitation" + status line. Trigger `inviteOnCreate` emails
  `SITE/?invite=<token>` (`inviteEmail`). An inline script in `<head>` moves `?invite=` into localStorage `vrcInvite`
  (the sign-in screen then says "You've been invited"); once signed in, the guest app writes its own
  `claims/{uid}` {type:'invite', invite, status:'pending'} and `inviteRedeem` links the account exactly like
  `approveClaim` (members.linkedUser, accounts {via:'invite'}, moves memberPrivate/Prefs, admins if siteAdmin), marks the
  invite used and deletes the claim; problems → claim `status:'invite_failed'` + `inviteError` (guest sees it, falls back
  to "Find your profile"). Fallback: a normal "This is me" request for a member with a pending invite to the same
  sign-in email is linked automatically. No admin "new request" email or welcome email for invite links.
- **Program registrations / seasons** (seasons run 1 Oct – 30 Sep, label "2026/27"; `SEASON_START`, `seasonOf`,
  `seasonRange` in the app and `functions/membership.js`, tests/membership.test.mjs): `registrations/{memberId_2026-27_prog}`
  {memberId, program, season, start, end, paidThrough?, endedOn?, endReason, by} – admin write, member reads own.
  Server `registrationSync` / `registrationsNightly` (03:15 UTC-7) / `registrationsOnRequest` (`regJobs/request`) write the
  member summary onto `members/{id}`: `regs[]` {program, season, from, to = earliest of end/paidThrough/endedOn, end,
  paidThrough, ended}, **`programs` = currently registered programs** (no longer edited by hand), `bookableFrom/Until`.
  Rules `registeredOn(date)` gate bookings create/join, openErg and waitlist (members without the field yet = allowed).
  App: `regOk(mid,d)` hides booking/join/reserve/waitlist and shows `regNote`; crew pickers mark "(not registered)".
  Ending early (`endedOn`) → server cancels the member's bookings/open erg/waitlist after that date (pre-writes a waived
  fee so no late-cancel fee) and emails them (`regEndedEmail`). Paid-through lapse only blocks new bookings. Member
  `level` (Novice/Intermediate/Masters…) is separate from registrations. UI: profile "Membership" (self + admins; admins
  + Register / Edit / +1 quarter / End early), Admin page "Program registrations" (season switch, counts, payments due,
  not-renewed list, bulk register, one-time "Register current members for <season>", ↻ recalculate); + Add member and
  join-request approval register new members.
  **One program at a time**: `LEVELS` Junior < Novice < Intermediate < Masters (`lvlRank`, `highestProg`); programs
  outside the ladder (Rec, Para) run independently and **win** if registered; registering in
  another program ends overlapping ones the day before (`moved:true` → no email) or removes ones not yet started;
  migration / approvals use the highest program; Admin page offers "Keep the highest" for duplicates. `levelOf(m)` =
  `m.level` or the highest program on file (current or past regs), editable under Edit member.
  **Profile Membership** = stacked `.mreg` rows (phone-friendly, no table). One program per season: `bySea` flag (⚠ "In N
  programs" + "Keep X" deletes the others), per-reg **Remove** (`regRemoveForm`, deletes – for mistakes; End early keeps
  the record), regForm `#regWarn` when another same-season program exists. `registerMember` deletes an overlapping reg
  that would be left with ≤1 day; `regReplaced` (endedOn ≤ start) rows are hidden, with "Remove them" / Admin "Tidy".
- **Slack messages** (see `docs/SLACK.md`): `memberPrefs/{uid}.notify` email|slack|both (My profile → "How the portal
  reaches you", shown to members only once `slackStatus/state.ok`; admins always). `sendOnce` routes every recipient
  (`functions/slack.js` `route`, tests/slack.test.mjs): Slack DM via bot token (GitHub secret `SLACK_BOT_TOKEN` →
  functions/.env), found by portal email (`users.lookupByEmail` → `slackLinks/{uid}` server-only, readable by self);
  invites/attachments keep the email; failed DMs fall back to email; no token = email only. `slackOnPref` links + says
  hello on change; `slackJobs` {kind test|status, by} → `slackJob` (test DM / `auth.test` → `slackStatus/state`).
  Admin page "Slack messages" section. Not configured yet – the club's Slack credentials come later.
- **👁 View as** (admins; Admin page section + "View as" on a member profile): `startViewAs(mid)` swaps `S.me` to the
  member's uid (or `va_<mid>` if unlinked), `S.isAdmin` to theirs, `myMemberId()` returns `S.va.mid`, and replaces `S.db`
  with `readOnlyDb()` (set/update/delete/add reject `{code:'viewas'}` → `guarded` toasts "View only"); uploads
  (`assetsNs`) and `c2Call` are off. Blue `#vabar` + Exit (`stopViewAs` restores `S.va.real`). Each use logged to
  `viewAsLog` (admins create own, read; no edits). `subDoc` now keeps several docs per key (needed for the member's
  c2Links/slackLinks). Data is the admin's, so rule-level denials aren't simulated.
- **Arrange crews** (session page, `canManage` + on-water + today or later → `#cbOpen`): local draft `S.cb` (`cbInit`: boats from
  bookings, pool = no-boat sign-ups + checked-in walk-ins, `src` labels; `orig`/`nb`/`known` for the save diff). Tap-to-place
  (`cbPut` swaps, `cbToPool`, `cbSetRig`, `cbRemoveBoat`, `cbAddBoat`); tags `personTags` (sides P/S/Sc/Cox – demo "Both" = P+S –, level,
  `memberPrefs.gender`); coxes `cbCoxes` (available first, sorted by `pastCox`). `cbSuggest`: out-of-service boats → `BA.altBoats` or crew
  re-seated; fill open seats (sweep seat side by `seatSide`: stroke = port, alternating); then `build` 8s (M, W, mixed – only with a free
  cox) → 4s (coxed when a cox is free) → 2x/2- → 1x (Sculling + Intermediate/Masters); most experienced at stroke (`expRank`). No weight
  or shoe-size fit (weights are private). `cbSave`: deletes/updates/adds bookings with `editStamp` (→ `emailOnBookingEdit` messages
  crews); people taken out of a boat keep a no-boat booking. Home `coachHomeHtml` (coach's programs, next 7 days).
- **Weather** (`wxLine`, `loadWx`, `wxFor`): Open-Meteo hourly forecast (no key) for the boathouse, fetched in UTC and converted with
  `tzOffsetMin`; on on-water session pages for everyone (≤15 days ahead) and short on Home coaching rows; ⚠ at gusts ≥30 / wind ≥20 km/h.
- **Coach-managed bookings**: `members.coachPrograms` = program **ids** (Edit member → "Coaches these programs", only kept
  with the coach role). `canManage(sid)` = admin or coach of the session's program – replaces `canAdmin()` across the
  session page, `memberOpts`, `bookingForm`, `ergSignup`/`ergForm` (not "Edit this date / Edit session", not join).
  Rules `coachesSession(sid)` allow booking create/update (same sessionId)/delete. Changing or cancelling someone
  else's booking (`needsReason`) requires a reason → `editedBy/editedByName/editNote/editedAt` (shown via `editedLine`);
  cancel first writes `cancelNote/cancelledBy/cancelledByName/cancelledAt` then deletes. Trigger `emailOnBookingEdit`
  messages the crew (minus the editor) via `bookingChangedEmail`. Cancel-class / check-in stay for any coach.
  Managers bypass the sign-up window (`canBook` uses `canManage`) and keep "Book a boat" even when already in a boat. **Coach boat edits**:
  any coach (`isCoach`) gets "Rig & notes" (`coachBoatForm`: currentRig among `rigs`, notes) + "Change status" in the boat drawer; rules let
  coaches update only currentRig/notes/status/statusNote/updatedAt, never retire or touch retired boats.
- **Boat goes out of service** (status → dnr/repair): server `emailOnBoatOut` (boats updated, usable → out) messages the crew of every
  booking not yet started (skips cancelled classes) via `boatOutEmail`, listing `altBoats` (shared **`public/js/boatalt.js` =
  `functions/boatalt.js`**, tests/boatalt.test.mjs: same rig, available, not booked that session / away / in maintenance; rigged-that-way first).
  Session sheet `outBoatHtml`: ⚠ callout + "Switch to" buttons (`data-swapboat`, booker/captain/managers; managers stamp an edit note) or
  "ask X or a coach"; Home Coming up flags it.
- **Demo portal** (`…web.app/?demo`, help guide "demo"): an inline `<head>` script sees `?demo`, sets `window.__DEMO` and
  `document.write`s an **import map** that points the 4 gstatic Firebase URLs at `public/demo/firebase-*.js` – the same app
  then runs on an in-browser database (`demo/firebase-firestore.js`, kept in localStorage `vrcDemoStore`, reseeded after 2
  days, when seed.js changes (hash in `vrcDemoSeed`) or with ↺ Reset `window.__demoReset`) seeded from `public/demo/seed.js`. Seed = **made-up people only**, built by
  `python3 tools/make_demo_seed.py` from `tools/demo-base.json` (programs, sessions, fleet). Dates are tokens resolved at
  load (`@D-3`, `@T-3`, `@W-1:5` week/weekday, `@K…` in ids, `@SEASON/@SID/@SS/@SE`) so the demo always looks current.
  Sign-in = demo admin / coach / member (`localStorage vrcDemoRole`, purple bar in `vaBar()`); no server functions run
  (no emails, Slack, Concept2, waitlist promotion). Regenerate the seed when a feature adds new collections.
- **Calendar auto-sync** (My profile → Calendar select `calMode` → `memberPrefs.calSync` true + `calPrompt`): server triggers in
  `functions/index.js` – `calSyncBooking` (bookings written; `calTargets` in `functions/calsync.js`: everyone in the boat with
  calSync gets a REQUEST when anything they'd see changes – session/date/boat/rig/erg/crew/cox/notes – people who left or a
  deleted/emptied booking get CANCEL), `calSyncClass` (occurrence cancelled → CANCEL, reinstated → REQUEST), `calSyncOpenErg`.
  Emailed via `sendOnce` + `calInviteEmail` with `icalEvent` (`shiftIcs`), UID = the manual "Add to calendar" UID
  (`<bookingId>@vrc-rowing-portal`, `oe-<id>@…`), SEQUENCE = event time in seconds, mail key per CloudEvent id. Event names
  (`eventTitle`, client `sessEventTitle` – keep in step): erg "Erg Session N: <type>" (N = `slotNumber`, order by start among
  the program's active same-type sessions that weekday), water "On Water: <boat>", open erg "Open Erg"; types in
  `sessionTypes/{programId}` {days{"0".."6"}, updatedAt, by} – admins + coaches of the program (`canSessionTypes`, rules),
  edited from the erg session page ("Set session type", `sessionTypesForm`). With calSync on, booking/cancel/open-erg skip the
  calendar pop-ups. Tests: tests/calsync.test.mjs + rules test.
- **Weekly workouts** (`#workouts`, Training ▾ Weekly workouts; program chips scroll sideways on phones (`.chips.scroll`, `chipsShowOn`); Home shows compact `<details class="ww-mini">` rows at the bottom, under Coming up – program · title · "See workout", open state kept in `S.wwOpen` – via `homeWorkoutsHtml`): `weeklyWorkouts/{programId}_{Monday}`
  {programId, week (Monday, `weekStartOf`), title, body (rendered by `coachText` – keeps line breaks, -/•/– bullets, autolinks, **bold** only; also used for coach feedback), links[{label,url}], by, byName, at, updatedAt, notify,
  notifiedAt/notifiedCount (server)}. Found by fields (`wwFind`), not id. Write: admins + coaches of the program (`canSessionTypes`,
  rules). Server `weeklyWorkoutNotify` messages members whose `programs` contains the program name once (`ww_<id>_<mid>`),
  opt-out `memberPrefs.workoutMsgs=false` (profile tick box).
- **Coach feedback** (`#coachfb`, `#coachfb-<id>` highlights one; Training ▾ Coach feedback): `coachNotes/{id}` {kind
  crew|result|member, memberIds[] (who it's for – rules: only they + coaches + admins read; members subscribe with
  `where('memberIds','array-contains',me)`, started in `render()` once members/roles load, `S._cnSub`), bookingId?, resultId?,
  sessionId?, date, boatId?, programId?, text, links[], clips[{url,name,size,type}], by, byMember, byName, at, notify}. Buttons
  `💬 Feedback` on session-sheet bookings (`bookingNotesHtml`, from the session day) and results (`resultNotesHtml`); global
  click handler for `data-cn*` / `data-ww*`. Videos: links (YouTube/Vimeo embedded by `videoEmbed`) or ≤3 clips ≤100 MB uploaded
  via adapter `upload(file,{folder:'clips'})` → Storage `clips/<id>/<name>` (storage.rules: video/*, <100 MB). Server
  `coachNoteNotify` messages each person (not the author) once (`cn_<id>_<mid>`) with a link to the note.
- **Coach schedule** (`#coaching`, Programs ▾ Coach schedule `[data-cs]`, shown when `appSettings/features.coachSchedule === true`
  (Admin page toggle `#csTog`) to admins + members with the coach role). Shared pure logic **`public/js/coachsched.js` = `functions/coachsched.js`**
  (must be identical – tests/coachsched.test.mjs checks; the app imports it as `CS`): `occurrences`, `availOf`, `scheduleIssues`
  (nocoach ≤48 h – not when a coach name is typed on the session/occurrence, `namedCoach`, clash, away-but-assigned, open sub <24 h), `needsReminder`. Data: `coachSlots/{sid_YYYYMMDD}` {sessionId, date,
  programId, coach} (members read – `coachOf` shows the slot's coach when on; coaches may only add/remove themselves, admins any),
  `coachAvail/{memberId}` {dates{key: yes|no}, away[{from,to,note}]}, `subRequests` {slotId, sessionId, date, programId, from, to
  any|memberId, note, status open→accepted (by a coach of the program)→taken|stale, cancelled}. Server: `coachSubAsked` (messages the
  asked coach / all coaches of the program), `coachSubTaken` (transaction moves the slot if the requester still holds it),
  `coachScheduleDaily` 08:20 UTC-7 (admin digest of new issues, once each via mailLog `csiss_*`, opt-out `memberPrefs.coachEmails=false`;
  Thursdays `csrem_<week>_<mid>` reminders). Home `csHomeHtml`. Client subs start in `render()` (`S._csSlots`, `S._csStaff`).
  **Several coaches per date**: `CS.coachesFor` = that date's coachSlots `coaches[]` (older docs `coach`), else the session's usual coaches
  `CS.defaultCoaches` = `sessions.coachIds[]` (older `coachId`) minus those past `sessions.coachUntil{mid: date}`; `isDefaultCoach` → "every week".
  App: `dateCoaches`, `sessDefaults`, `csSetCoaches` (full doc write, no merge), `coachChecks` (program coaches + "Add a coach from another program"
  fold-out), `csAssignForm` (admins; "Make these the usual coaches"), `csWeeklyForm` (a coach's own "Every week…" + optional end date; also
  adds them to already-changed future dates). Rules: coaches change only themselves in coachSlots.coaches (`onlyMeChanged` vs the slot or the
  session's defaults) and in sessions.coachIds/coachUntil; sub requests need the asker in `dateCoaches`. Server: `coachAwayRemove`
  (coachAvail written → `CS.awayRemovals` → slot without them, by:'away'; nobody left → `subRequests/away_<key>_<mid>` {auto:true} →
  `coachSubAsked` asks the program's coaches), `coachSubTaken` uses `CS.subHandOver` (auto: only while nobody else stepped in). Issues: nocoach
  72 h ahead (`nocoachHours`), away/clash per coach; admin digest lines link to the session. Coached sessions show in the weekly schedule's
  "My programs" (`coachProgs`), `iCoachOn` → "🧢 Coaching" on cards, and Home Coming up (kind 'coach'). Typed names (`sessions.coach`,
  `occurrences.coach`) are legacy: "typed name"; admins match them in `csTypedHtml` (`csMatch`). Past rows dimmed; "No coach yet" filter `S.csGap`.
- **Safety fleet** (on-water sessions; shared logic in coachsched.js): drivers = the date's coaches (coach boats) + safety drivers
  (`CS.safetyFor`: coachSlots `safety[]` if set, else `sessions.safetyIds`); **every driver needs an approved PCOC** (`members.pcoc`, `pcocMap`).
  Rules per program `programs.safetyRules {minCoaches, boatsPerCoach, boatsPerLaunch, safetyBoat}` (Edit program → "Safety on the water";
  empty = `CS.SAFETY_DEFAULTS` by program name – best estimates). `CS.boatsOut` (boats booked + people without a boat ÷ 4), `staffNeeds`,
  `coverCheck` → problems coaches|cover|safetyboat|pcoc; `coverIssues` (≤72 h) join `csIssues` and the server digest. App: `fleetHtml` (session
  page: needs, coach/safety boats, ⚠, "🛟 I'll drive safety" for coaches + PCOC holders, admin `safetyForm` with "usual safety drivers"),
  `fleetPills` on Coach schedule rows. All coachSlots writes go through `slotWrite` (keeps the other list; null = back to the usual; deletes
  an empty doc); server writes merge. Rules: coachSlots `coaches` – coaches of the program change only themselves; `safety` – coaches or
  `hasPcoc()` members change only themselves; a list that was set can't be dropped; `sessions.safetyIds` admin-only.
- **Staff attendance** (`#staff`, admin-only, linked from the Admin page): `CS.staffLog` (shared, tested) = coach/safety rows from
  the Coach schedule per date that ran (`coachesFor`/`safetyFor`; typed legacy coach names as memberId null) + cox rows from bookings minus
  check-in no-shows; cancelled classes skipped; hours = session start→end (`sessionHours`). Page `viewStaff`/`bindStaff` (`S.sp`: period
  chips/dates, role + program filters), loads that period's coachSlots on demand, per-person table, CSVs `spCsv('summary'|'all')` (member
  number + email from memberPrivate). Corrections: admins can page the Coach schedule back 8 weeks (`csLoadOld` → `S.cslotsOld`, merged by
  `slotsAll()`), "Correct coaches" (`csAssignForm`) / "Correct safety fleet" on past dates. Usual coaches apply to past dates too.
- **Install the app** (manifest.webmanifest + icons; `<head>` iOS meta tags and an inline script that keeps `beforeinstallprompt` in
  `window.__bip`): `installOffer()` (not standalone and: prompt available, iOS, or a phone/tablet) → Home card `installCardHtml` (notes block,
  "Not now" = localStorage `vrcInstallHide`), ☰ Club `a[data-install]`, My profile button. `installFlow()`: native prompt when `__bip`,
  else iOS Safari / other-browser step-by-step modal. `trackSeen` stores `seen.app` when running standalone → usage logs tile + 📲 pill.
- **Usage & message logs** (`#logs`, `#logs-msg`; admin-only page linked from the Admin page): `trackSeen()` (from `render()` and on
  `visibilitychange`; a **visit** = opening the portal or returning after ≥30 min, per device – localStorage `vrcVisit_<uid>`; not in View as)
  writes `seen/{uid}` {uid, memberId, first, last, device, browser, devices{dev: lastIso}, visits} and
  `usageDays/{YYYY-MM-DD}` {date, users{uid: {phone|tablet|desktop: count}}} (old days: a device string = 1 visit; `uVisits`/`uDevs`) (rules: own entry only, admins read; tests). `loadLogs()` fetches 90 days of
  usageDays, all seen and 30 days of `mailLog` on demand. Tabs: Usage (adoption tiles, daily chart, devices, by program, features, member list
  with filters) and Messages (`msgKind` from `kind`/key prefix, `msgStatus` incl. stuck >15 min, filters). `sendOnce` now stores `kind`, `n`
  and logs `mailLog/skip_<key>` {status:'skipped'} when neither SMTP nor Slack is set up. Demo seeds made-up visits + messages
  (`@Y-n` id token = date). Demo/ui-fake `setDoc` merge is now deep, like Firestore.
- **Change log** (Usage & logs → 📝 Changes, `#logs-changes`, `logsChgHtml`): server triggers `logSessions/logOccurrences/logCoachSlots/logBookings/
  logMembers/logRegistrations/logBoats/logAdmins/logPrograms` (`onDocumentWrittenWithAuthContext`, who = auth uid → member name, else "Portal
  (automatic)") → `changeLog/{eventId}` {at, col, docId, area sessions|bookings|members|boats|admin, action, text, sessionId?, date?, memberId?,
  boatId?, by, byName, auto}. Wording in **`functions/changelog.js` `describeChange`** (pure, tests/changelog.test.mjs; null = nothing worth
  listing – timestamps, server bookkeeping, nightly member sync). Names looked up per id (`clContext`, 10-min cache). Rules: admins read, nobody writes.
  The logs page loads 30 days (≤3000). Add a new collection to `LOGGED` + an exported trigger + a describeChange branch.
- **Join-request email**: trigger `emailAdminsOnClaim` (claims → pending) BCCs admins; opt-out
  `memberPrefs/{uid}.claimEmails = false` (Admin-page toggle).

## Roles (enforced in firestore.rules)
- **signed in, not linked**: reads `members` only (to find themselves), writes own `claims/{uid}`,
  `profiles/{uid}`. The app shows only the "Find your member profile" screen (`S.guest`).
- **member**: `accounts/{uid} = {memberId}` exists (written by an admin when approving a claim).
- **admin**: `admins/{uid}` exists, or `config/settings.ownerUid == uid` (owner).
- Bookings: create with yourself in crew/cox; booker (`createdBy`/`captain`) or admin edits/cancels;
  others may only change `crew/cox/open/updatedAt` to join an **open** seat or leave. Leaving never
  deletes – empty bookings are filtered out in the UI.

## Data model (Firestore collections)
`boats` · `members` (displayName, level, programs[] (server: current registrations), regs[], bookableFrom/Until, status active|review|inactive, linkedUser, siteAdmin…) ·
`memberPrefs/{uid or memberId}` (sides, experience, bio, photo, calPrompt, calSync – public to members) ·
`memberPrivate/{uid or memberId}` (email, phone, emergency, weightKg, medical – self + admins) ·
`claims/{uid}` · `accounts/{uid}` · `invites/{token}` · `registrations` · `regJobs` · `admins/{uid}` · `profiles/{uid}` · `config/settings` ·
`programs` (name, color, opensDays, boatRequired, pcocAllowed) ·
`sessions` (programId, weekday 0=Mon, start/end "HH:MM", type water|erg, capacity, eligible[] program names, coach, safety, season, active) ·
`occurrences/{sessionId_YYYYMMDD}` (per-date cancel/coach/capacity overrides) ·
`bookings` (sessionId, date, boatId, rig, crew[] seat order bow→stroke with nulls for open seats, cox, erg, open, crewMix, pcoc, captain, createdBy) ·
`results` (memberId, by uid, date, type erg|water, machine?, program, sessionId?, bookingId?, workout, km, timeSec, watts?, cals?, spm?, hr?, notes, likes{uid:iso}) ·
`openErg` (memberId, by, date, start, end, erg, notes) · `coxAvail/{memberId}` · `waitlist` · `feeRules` · `fees` · `feeRuns` · `feeReports` ·
`regattas` · `boatHolds` · `regattaPublic` · `regattaInterest` · `shiftSignups` · `driverApprovals` · `privateGear` · `appSettings/regatta` · `feedback` · `challenges` · `appSettings/features` · `weeklyWorkouts` · `coachNotes` · `coachSlots` · `coachAvail` · `subRequests` · `sessionTypes` ·
`maintJobs` (boatId, task, date, start, end, crew[], crewNeeded, notes, status scheduled|done|cancelled) ·
`activity` (imported pre-portal history) · `crews` (designated crews) · `issues` · `maintenance` · `events`.
Private/prefs docs are keyed by **member id** until the member links an account, then moved to the **uid** (see `approveClaim`, `unlinkForm`, `mergeForm`).

## Decisions worth knowing
- Member programs are stored by **name** (`'Masters'`), sessions' `eligible[]` too; renaming a program updates both.
- Masters erg nights have **two waves** (sessions `masters-*-erg` and `masters-*-erg-2`), 18 ergs.
  **Erg numbers are reserved by program** (session field `ergGroups`, default for masters erg sessions
  `Masters 1-11; Intermediate 12-17; Para 18 only`; `only` = block never opens to others): members get the lowest free erg in their own block; the
  other blocks open to everyone at `ergOpenTime` (default 12:00 = noon) on the day. Admins can override.
  Enforced in the app, not in firestore.rules.
- **BC is on permanent UTC-7 since Nov 2026**; `tzOffsetMin()` hard-codes −420 after 2026-03-08 so
  calendar invites are right even on devices with stale time-zone data.
- Sign-ups open `program.opensDays` (default 6) days before and close at session start; admins bypass.
- **On-water limit per rower per week** (Mon–Sun): `appSettings/booking.waterPerWeek` (Admin page "On-water limit", default 3, 0 = none),
  per-program override `programs.waterPerWeek` (Edit program; null = club default) → `waterLimit(sid)`; `waterCount` = water bookings the member
  rows in (crew, not cox), cancelled classes excluded; `waterFull` hides Book/Join for members and blocks `bookingForm` for any crew
  member over it unless `canManage`. App-only (not in firestore.rules).
- Novice: `boatRequired: false` (coach assigns). PCOC off for Intermediate/Novice/Para/Juniors.
- Calendar invites: `.ics` download + Google/Outlook links, provider chosen from the member's email.
- Rigs: **sculling** = rig contains `x` (1x 2x 4x 4x+ 8x+), **sweep** = otherwise (2- 2+ 4- 4+ 8+) → `rigStyle`,
  `styleTag`. Fleet cards colour rig chips (blue sculling / amber sweep) + a tag for the current rig; Fleet has a
  Sculling/Sweep filter (by current rig); booking rig choices read "4x · Sculling"; re-rig hints name the switch.
- **Search picker** (phones): every `<select>` in the modal with >12 options, plus crew/cox seat selects, is swapped by
  `enhanceSelects` (run by `openModal` + a MutationObserver on `#mbox`) for a `.ssbtn` that opens `#picker` – full-screen
  on ≤700px, search box (accent-insensitive, all words must match option text + optgroup label), optgroup headings,
  boat filters (options carry `data-seats/rigs/cur/lmin/lmax`; Seats · Rig (Any/Sculling/Sweep) + Cox (Any/Coxed/No cox), combined with AND on the same rig (`F.type` = e.g. 'sweep coxed'; `rigIs` checks every word) · tick boxes (`.chip.tog`, ✓ box when on): "Rigged that way now" · "Fits my weight" from `memberPrivate.weightKg`; saved in localStorage `vrcBoatFilter`; the chosen type pre-selects a matching rig via `S._pkType` in `drawRig`), and suggestions on top (`pickSuggest`: boats you used lately; you + people you row with). The real
  `<select>` stays (`.ss-native`, hidden) so forms read it as before; choosing dispatches `change`.
- **Speed (Dec 2026 check):** snapshot listeners call `renderSoon()` (one `render()` per animation frame + bumps
  `S._dv`), not `render()` – ~45 listeners used to redraw the page 45× at start-up (Members page froze ~30 s at phone
  speed). `allActs()` is cached per `S._dv` with a per-member index (`S._acts.by`, used by `memberActs`); walk-ins use a
  sessionId|date → people map. Anything that changes S.bookings/activity/openErg/attendance must go through a listener
  (or bump `S._dv`). `sub(col,key,optional,shape)` can shape the query – mailLog (50) and viewAsLog (20) load only the
  newest. Firestore uses `persistentLocalCache` (IndexedDB, multi-tab) in the adapter – listeners pass `includeMetadataChanges: true` so the server's "nothing changed" confirmation reaches `sub()` and `S.loaded` (otherwise the "Connection is slow" banner shows after 10 s); `signOutAll` terminates and clears
  it. The demo / ui-fake shims export no-op versions of those functions.
- **`myMemberId()` is cached** on the `S.members` object + `S.me` (it's called per result in the privacy checks; scanning every member each
  time made Members 13 s / Results 0.45 s with club-sized data). Keep cheap checks (prefs flags) before it in hot filters.
- **Session sheet on phones** (≤700px): `.t.sheet` rows become stacked cards (number · crew, boat, buttons; header and `.hide-s` hidden); `.sgrid` is `minmax(0,1fr)` so it never widens the page; `html{text-size-adjust:100%}` stops iOS from enlarging text.
- Photos are resized client-side (damage ≤1600px JPEG, profile 400px square).

## Working on it
- Branch → commit → push → open a PR. The PR gets a preview link; the user merges to go live.
- **Always tell the user the version number** (e.g. v1.95) once a merged change is live – check the latest GitHub
  release after the deploy finishes, and mention it in the reply.
- **Keep the Help guides current:** any PR that changes what members see (screens, button names, rules, emails) must
  update `public/help/articles.md` in the same PR (add a guide for new features). The PR check "Help guides up to
  date?" warns when `public/index.html` changes without it.
- **Keep the overview deck current:** "VRC Rowers Portal – Overview" is a claude.ai Slides artifact
  (https://claude.ai/artifact/Qu6YjxArGhHTszxgh1rHub, slug `c18848a9-5f71-4521-b766-6851c20d0b12`; files
  `project/deck.json`, `project/deck.css`, `project/slides/<id>.html`). After a **major** change is merged (a new page or
  feature, a security or workflow change – not small fixes), update the matching slide, the "Where it stands today"
  numbers (version, merged PRs, tests, help guides) and "What's next", then tell the user in the same reply as the
  version number. Revise it with list_files/read_file + publish_files (mode patch). Screenshots come from the fake-Firebase
  test setup with **made-up member names** only – never real members. If the Artifact tools aren't available in a
  session, tell the user the deck needs updating.
- Run `npm test` locally if Java + network are available; otherwise CI runs it. Add a rules test for
  any rules change.
- **Regatta roles load late**: committee/dockmaster rights come from `members.roles`, so `render()` subscribes to
  `regattas` once `canRegatta()` is true (`S._regSub`) – don't gate subscriptions on roles at start-up.
- UI smoke tests in previous sessions served `public/` and swapped the gstatic Firebase modules for
  in-memory fakes via Playwright request routing – a quick way to exercise flows without a project.
- **Navigation**: Home first; desktop header groups pages in dropdowns (Programs ▾ Weekly schedule/Open erg/Coxswains/Coach schedule ·
  Training ▾ Results/Leaderboard/Club challenges/Weekly workouts/Coach feedback · Fleet ▾ Shells (`#fleet`)/Issues/Ergs/Maintenance/Regattas · Members · Feedback · Admin; Help = round ? by My profile). The admin role chip hides below 1380px and the nav tightens
  below 1180/1080px so the header fits. ≤1020px: ☰ slide-in
  menu (`#mnav`); desktop dropdowns: one open at a time (mouseenter closes other `.open` groups), `.shut` hides a group's menu after a page is picked until the mouse leaves; ≤700px also a bottom tab bar (Home, Programs, Training, Fleet, Menu). Any `[data-v]` link gets `.on`; badges use `.nb-issues` /
  `.nb-claims`; `[data-admin]` shows for admins. Add a new page to all three places.
- Style: VRC red `#ea3c42` (`--red`), near-black `#231f20`, Libre Baskerville headings, Inter body.

## Open items
- Off-Program (PCOC) sign-out sheet as its own session type (only PCOC-registered members).
- Data clean-up after import: possible duplicates (Missy B/Melissa B, Steph C/G, Elena K/Elana K,
  Colin R/T); Rec program has no members assigned.
