// Member emails (welcome on approval, notice on decline). Pure templates + a tiny SMTP sender.
// Works with any provider that offers SMTP: Gmail (app password), Resend, SendGrid, Mailgun, Postmark…
// Settings (written to functions/.env at deploy from GitHub secrets):
//   SMTP_HOST, SMTP_PORT (465 = SSL, 587 = STARTTLS), SMTP_USER, SMTP_PASS, MAIL_FROM ("VRC Rowing <portal@…>")
const SITE = 'https://vrc-rower-s-portal.web.app';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function frame(title, bodyHtml) {
  return `<!doctype html><html><body style="margin:0;background:#f4f2ef;font-family:Arial,Helvetica,sans-serif;color:#231f20">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f2ef;padding:24px 0"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-top:6px solid #ea3c42;border-radius:6px">
<tr><td style="padding:28px 32px 8px"><div style="font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#c42a30;font-weight:bold">Vancouver Rowing Club</div>
<h1 style="font-family:Georgia,serif;font-size:24px;margin:8px 0 0">${esc(title)}</h1></td></tr>
<tr><td style="padding:12px 32px 28px;font-size:15px;line-height:1.55">${bodyHtml}</td></tr>
<tr><td style="padding:14px 32px;border-top:1px solid #eee;font-size:12px;color:#777">VRC Rowing Portal · <a href="${SITE}" style="color:#c42a30">${SITE.replace('https://', '')}</a></td></tr>
</table></td></tr></table></body></html>`;
}
const button = (href, label) => `<p style="margin:22px 0"><a href="${href}" style="background:#ea3c42;color:#fff;text-decoration:none;padding:12px 22px;border-radius:6px;font-weight:bold;display:inline-block">${esc(label)}</a></p>`;

export function welcomeEmail({ firstName, memberName, programs = [] }) {
  const hi = firstName || (memberName || '').split(' ')[0] || 'there';
  const progs = programs.length ? ` You’re set up for <b>${esc(programs.join(', '))}</b>.` : '';
  const subject = 'You’re in – welcome to the VRC Rowing Portal';
  const html = frame('Welcome to the VRC Rowing Portal', `<p>Hi ${esc(hi)},</p>
<p>Good news – a club admin has approved your request and your portal account is now linked to your member profile${memberName ? ` (<b>${esc(memberName)}</b>)` : ''}.${progs}</p>
<p>You can now:</p><ul style="padding-left:20px;margin:0">
<li>Book sessions, boats and ergs – including open erg time</li><li>Join crews and add sessions to your calendar</li>
<li>Log your results (or connect your Concept2 Logbook) and cheer on clubmates</li><li>Report boat issues and help with maintenance</li></ul>
${button(SITE, 'Open the portal')}
<p style="color:#555">Tip: add the portal to your phone’s home screen for one-tap access. Sign in the same way you did before.</p>
<p>See you on the water!</p>`);
  const text = `Hi ${hi},\n\nA club admin has approved your request and your VRC Rowing Portal account is now linked to your member profile${memberName ? ` (${memberName})` : ''}.${programs.length ? ` You're set up for ${programs.join(', ')}.` : ''}\n\nYou can now book sessions, boats and ergs, join crews, log results (or connect Concept2) and report boat issues.\n\nOpen the portal: ${SITE}\n\nSee you on the water!\nVancouver Rowing Club`;
  return { subject, html, text };
}
export function declinedEmail({ firstName, reason }) {
  const hi = firstName || 'there';
  const subject = 'About your VRC Rowing Portal request';
  const html = frame('About your portal request', `<p>Hi ${esc(hi)},</p>
<p>A club admin wasn’t able to approve your request to link your account to a member profile.</p>
${reason ? `<p style="background:#f7f6f3;border-left:4px solid #ea3c42;padding:10px 14px"><b>Reason:</b> ${esc(reason)}</p>` : ''}
<p>You can sign in again and send a new request – for example choosing a different profile, or “I’m new to the portal”. If you think this is a mistake, please contact the club.</p>
${button(SITE, 'Open the portal')}`);
  const text = `Hi ${hi},\n\nA club admin wasn't able to approve your request to link your account to a member profile.${reason ? `\nReason: ${reason}` : ''}\n\nYou can sign in again and send a new request at ${SITE}. If you think this is a mistake, please contact the club.\n\nVancouver Rowing Club`;
  return { subject, html, text };
}
export function smtpSettings(env = process.env) {
  // SMTP_USER may be left out when it's the same address as MAIL_FROM (e.g. a Gmail account sending as itself)
  const fromAddr = ((env.MAIL_FROM || '').match(/<([^>]+)>/) || [, env.MAIL_FROM || ''])[1].trim();
  const host = env.SMTP_HOST, user = (env.SMTP_USER || '').trim() || (validEmail(fromAddr) ? fromAddr : ''), pass = env.SMTP_PASS;
  if (!host || !user || !pass) return null;
  const port = +(env.SMTP_PORT || 465);
  return { host, port, secure: port === 465, auth: { user, pass }, from: env.MAIL_FROM || `VRC Rowing Portal <${user}>` };
}
export function validEmail(e) { return typeof e === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length < 255; }

const SEV = { cosmetic: 'Cosmetic', attention: 'Needs attention', unsafe: 'Unsafe – do not row' };
export function issueEmail({ boatName, severity, location, description, reporter, photos = [], at, erg }) {
  const sev = erg ? (severity === 'unsafe' ? 'Out of order' : 'Still usable') : (SEV[severity] || severity || 'Reported');
  const unsafe = severity === 'unsafe';
  const subject = erg ? `${unsafe ? '⚠ ' : ''}Broken erg reported – ${boatName} (${sev})` : `${unsafe ? '⚠ UNSAFE: ' : ''}Damage reported – ${boatName || 'a boat'} (${sev})`;
  const link = SITE + '/#issues';
  const rows = [[erg ? 'Erg' : 'Boat', boatName], [erg ? 'Status' : 'Severity', sev], [erg ? 'Problem' : 'Where on the boat', location], ['Reported by', reporter], ['When', at ? at.replace('T', ' ').slice(0, 16) + ' UTC' : '']]
    .filter(([, v]) => v).map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#777;white-space:nowrap">${esc(k)}</td><td style="padding:4px 0"><b>${esc(v)}</b></td></tr>`).join('');
  const pics = photos.filter(u => /^https:\/\//.test(u)).slice(0, 6)
    .map((u, i) => `<a href="${esc(u)}" style="display:inline-block;margin:0 8px 8px 0"><img src="${esc(u)}" alt="Photo ${i + 1}" width="160" style="border-radius:6px;border:1px solid #ddd;max-width:160px"></a>`).join('');
  const html = frame(erg ? (unsafe ? '⚠ Erg out of order' : 'Erg problem reported') : unsafe ? '⚠ Unsafe boat reported' : 'Damage reported', `
${unsafe ? `<p style="background:#fde6e6;border-left:4px solid #c42a30;padding:10px 14px;margin-top:0"><b>${erg ? 'Marked out of order – the portal stops giving out this erg and moves anyone booked on it.' : 'Marked unsafe – the boat is flagged “do not row” in the portal.'}</b></p>` : ''}
<table role="presentation" cellpadding="0" cellspacing="0" style="font-size:15px">${rows}</table>
${description ? `<p style="background:#f7f6f3;border-left:4px solid #ea3c42;padding:10px 14px">${esc(description)}</p>` : ''}
${pics ? `<p style="margin:14px 0 4px;color:#777">Photos</p><div>${pics}</div>` : ''}
${button(link, 'Open Issues in the portal')}
<p style="color:#777;font-size:13px">You’re getting this because you’re a portal admin.</p>`);
  const text = `${unsafe ? 'UNSAFE – the boat is flagged do not row.\n\n' : ''}Damage reported\nBoat: ${boatName || ''}\nSeverity: ${sev}\n${location ? 'Where: ' + location + '\n' : ''}${reporter ? 'Reported by: ' + reporter + '\n' : ''}\n${description || ''}\n${photos.length ? '\nPhotos:\n' + photos.join('\n') + '\n' : ''}\nOpen Issues: ${link}`;
  return { subject, html, text };
}

export const CANCEL_REASONS = { air: 'Air quality', wind: 'Wind', lightning: 'Lightning', holiday: 'Holiday', other: 'Other' };
const fmtHM = t => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return `${(h % 12) || 12}${m ? ':' + String(m).padStart(2, '0') : ''} ${h < 12 ? 'am' : 'pm'}`; };
export function dateLabel(d) { const [y, m, dd] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString('en-CA', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }); }
export function cancelEmail({ title, date, start, end, reasonCode, reason, notes, by, reinstated }) {
  const when = `${dateLabel(date)}${start ? ', ' + fmtHM(start) + (end ? '–' + fmtHM(end) : '') : ''}`;
  const why = CANCEL_REASONS[reasonCode] || reason || '';
  if (reinstated) {
    const subject = `Back on: ${title} – ${dateLabel(date)}`;
    const html = frame('This session is back on', `<p><b>${esc(title)}</b><br>${esc(when)}</p>
<p>The cancellation has been lifted, and your booking stands. See you there!</p>${notes ? `<p style="background:#f7f6f3;border-left:4px solid #2f7d4f;padding:10px 14px">${esc(notes)}</p>` : ''}${button(SITE + '/#programs', 'View the schedule')}`);
    return { subject, html, text: `${title} on ${when} is back on – your booking stands.${notes ? '\n\n' + notes : ''}\n\n${SITE}` };
  }
  const subject = `Cancelled: ${title} – ${dateLabel(date)}${why ? ' (' + why + ')' : ''}`;
  const html = frame('Session cancelled', `<p><b>${esc(title)}</b><br>${esc(when)}</p>
<p style="background:#fde6e6;border-left:4px solid #c42a30;padding:10px 14px;margin:14px 0"><b>Cancelled${why ? ' – ' + esc(why) : ''}.</b>${notes ? '<br>' + esc(notes) : ''}</p>
<p>You were signed up for this session, so we wanted to let you know. Your booking has been cancelled with it – there’s nothing you need to do.</p>
${by ? `<p style="color:#777">Cancelled by ${esc(by)}.</p>` : ''}${button(SITE + '/#programs', 'View the schedule')}`);
  const text = `${title}\n${when}\n\nCANCELLED${why ? ' – ' + why : ''}.${notes ? '\n' + notes : ''}\n\nYou were signed up for this session. Nothing you need to do.${by ? '\nCancelled by ' + by + '.' : ''}\n\n${SITE}`;
  return { subject, html, text };
}

export function claimAdminEmail({ requester, type, memberName, firstName, lastName, programs = [], email, phone, memberNo, note, at }) {
  const who = requester || [firstName, lastName].filter(Boolean).join(' ') || 'Someone';
  const what = type === 'existing' ? `says they are <b>${esc(memberName || 'a member')}</b>` : `is new to the portal: <b>${esc([firstName, lastName].filter(Boolean).join(' '))}</b>${programs.length ? ' · ' + esc(programs.join(', ')) : ''}`;
  const subject = `Join request: ${type === 'existing' ? (memberName || who) : [firstName, lastName].filter(Boolean).join(' ') || who} – please review`;
  const rows = [['Email', email], ['Phone', phone], ['Member number', memberNo], ['Note', note], ['Sent', at ? at.replace('T', ' ').slice(0, 16) + ' UTC' : '']]
    .filter(([, v]) => v).map(([k, v]) => `<tr><td style="padding:3px 12px 3px 0;color:#777;white-space:nowrap">${esc(k)}</td><td style="padding:3px 0">${esc(v)}</td></tr>`).join('');
  const html = frame('New join request', `<p><b>${esc(who)}</b> (signed in) ${what}.</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="font-size:15px">${rows}</table>
${button(SITE + '/#admin', 'Review on the Admin page')}
<p style="color:#777;font-size:13px">Approving links their sign-in to the member profile and sends them a welcome email. You’re getting this because you’re a portal admin – you can switch these emails off on the Admin page.</p>`);
  const text = `${who} (signed in) ${type === 'existing' ? 'says they are ' + (memberName || 'a member') : 'is new to the portal: ' + [firstName, lastName].filter(Boolean).join(' ')}.\n${email ? 'Email: ' + email + '\n' : ''}${phone ? 'Phone: ' + phone + '\n' : ''}${memberNo ? 'Member number: ' + memberNo + '\n' : ''}${note ? 'Note: ' + note + '\n' : ''}\nReview: ${SITE}/#admin`;
  return { subject, html, text };
}

export function waitlistEmail({ firstName, title, date, start, end, erg, link }) {
  const when = `${dateLabel(date)}${start ? ', ' + fmtHM(start) + (end ? '–' + fmtHM(end) : '') : ''}`;
  const subject = `You’re in: erg ${erg} for ${title} – ${dateLabel(date)}`;
  const html = frame('An erg opened up for you', `<p>Hi ${esc(firstName || 'there')},</p>
<p>Good news – someone cancelled, and you were first on the waitlist. You now have <b>erg ${esc(erg)}</b> for:</p>
<p><b>${esc(title)}</b><br>${esc(when)}</p>
<p>If you can no longer make it, please cancel in the portal so the next person on the waitlist gets the erg.</p>
${button(link || SITE + '/#programs', 'View my booking')}`);
  const text = `Hi ${firstName || 'there'},\n\nSomeone cancelled and you were first on the waitlist. You now have erg ${erg} for ${title}, ${when}.\n\nCan't make it? Please cancel in the portal so the next person gets it.\n${link || SITE}`;
  return { subject, html, text };
}

const money = n => '$' + (Math.round((+n || 0) * 100) / 100).toFixed(2);
// A no-show / late-cancel fee was applied to the member
export function feeEmail({ firstName, type, amount, title, date, start, hoursBefore, lateHours, closeMin }) {
  const when = `${dateLabel(date)}${start ? ', ' + fmtHM(start) : ''}`;
  const what = type === 'late' ? 'late-cancellation fee' : 'no-show fee';
  const why = type === 'late'
    ? `You cancelled ${hoursBefore != null ? hoursBefore + ' hours' : 'less than ' + lateHours + ' hours'} before the start, and nobody else took the spot. Cancellations less than ${lateHours} hours before class carry this fee.`
    : `You were booked but weren’t checked in by the coach within ${closeMin} minutes of the start.`;
  const subject = `VRC ${what}: ${title} – ${dateLabel(date)}`;
  const html = frame(`A ${what} of ${money(amount)} was applied`, `<p>Hi ${esc(firstName || 'there')},</p>
<p>A <b>${esc(what)} of ${esc(money(amount))}</b> was applied for:</p>
<p><b>${esc(title)}</b><br>${esc(when)}</p>
<p>${esc(why)}</p>
<p>If you think this is a mistake (for example you were there but weren’t checked in), please speak to your coach or a club admin – they can remove it.</p>
${button(SITE + '/#programs', 'Open the portal')}`);
  const text = `Hi ${firstName || 'there'},\n\nA ${what} of ${money(amount)} was applied for ${title}, ${when}.\n${why}\n\nThink this is a mistake? Speak to your coach or a club admin – they can remove it.\n${SITE}`;
  return { subject, html, text };
}
export function feeWaivedEmail({ firstName, type, amount, title, date }) {
  const what = type === 'late' ? 'late-cancellation fee' : 'no-show fee';
  const subject = `Fee removed: ${title} – ${dateLabel(date)}`;
  const html = frame('Fee removed', `<p>Hi ${esc(firstName || 'there')},</p><p>The <b>${esc(what)} of ${esc(money(amount))}</b> for <b>${esc(title)}</b> on ${esc(dateLabel(date))} has been removed. Nothing more to do.</p>`);
  return { subject, html, text: `Hi ${firstName || 'there'},\n\nThe ${what} of ${money(amount)} for ${title} on ${dateLabel(date)} has been removed. Nothing more to do.` };
}
export function feeReportEmail(r) {
  return { subject: r.title + ` · ${r.count} charged, ${money(r.total)}`, html: frame(r.title, r.html + button(SITE + '/#admin', 'Open the Admin page')), text: r.text + `\n\n${SITE}/#admin`,
    attachments: [{ filename: r.title.replace(/[^\w\- ]+/g, '').replace(/\s+/g, '_') + '.csv', content: r.csv, contentType: 'text/csv' }] };
}

// An admin invited a member to the portal
export function inviteEmail({ firstName, memberName, programs = [], link, inviter, expires }) {
  const hi = firstName || (memberName || '').split(' ')[0] || 'there';
  const subject = 'You’re invited to the VRC Rowing Portal';
  const progs = programs.length ? ` You’re set up for <b>${esc(programs.join(', '))}</b>.` : '';
  const html = frame('You’re invited to the VRC Rowing Portal', `<p>Hi ${esc(hi)},</p>
<p>${inviter ? esc(inviter) + ' has' : 'A club admin has'} invited you to the Vancouver Rowing Club’s rowers portal, where you book sessions, boats and ergs, log your results and see what’s on.${progs}</p>
${button(link, 'Accept invitation')}
<p>Click the button, then sign in with Google or with your email address. Your account is linked to your member profile${memberName ? ` (<b>${esc(memberName)}</b>)` : ''} automatically – no waiting for approval.</p>
<p style="color:#555">The link works once and expires on ${esc(expires)}. Please open it on the phone or computer you’ll use for the portal. Tip: afterwards, add the portal to your home screen for one-tap access.</p>
<p>See you on the water!</p>`);
  const text = `Hi ${hi},\n\n${inviter || 'A club admin'} has invited you to the Vancouver Rowing Club's rowers portal – book sessions, boats and ergs, log results and see what's on.\n\nAccept the invitation: ${link}\n\nSign in with Google or your email address; your account is linked to your member profile${memberName ? ` (${memberName})` : ''} automatically. The link works once and expires on ${expires}.\n\nSee you on the water!\nVancouver Rowing Club`;
  return { subject, html, text };
}

// A boat someone booked is going away to a regatta
export function boatAwayEmail({ firstName, boat, regatta, date, session, from, to, link }) {
  const subject = `Please pick another boat: ${boat} is away at ${regatta}`;
  const html = frame('Your boat is going to a regatta', `<p>Hi ${esc(firstName || 'there')},</p>
<p>You’re booked in <b>${esc(boat)}</b> for <b>${esc(session)}</b> on ${esc(dateLabel(date))}, but that boat will be away at <b>${esc(regatta)}</b> (${esc(dateLabel(from))} – ${esc(dateLabel(to))}).</p>
<p>Please open your booking and choose another boat. Your spot in the session is kept.</p>
${button(link || SITE + '/#programs', 'Change boat')}`);
  return { subject, html, text: `Hi ${firstName || 'there'},\n\nYou're booked in ${boat} for ${session} on ${dateLabel(date)}, but it will be away at ${regatta} (${dateLabel(from)} – ${dateLabel(to)}). Please open your booking and choose another boat – your spot is kept.\n${link || SITE}` };
}

export function boatOutEmail({ boat, status, reason, session, date, start, rig, alts = [], captain, link }) {
  const label = status === 'repair' ? 'in long-term repair' : 'marked Do Not Row';
  const subject = `Please pick another boat: ${boat} is ${status === 'repair' ? 'in repair' : 'Do Not Row'} (${dateLabel(date)})`;
  const list = alts.map(a => `${a.name}${a.rerig ? ` (needs re-rig from ${a.currentRig})` : ''}`);
  const html = frame(`${boat} is out of service`, `<p>Hi there,</p>
<p>You’re booked in <b>${esc(boat)}</b> for <b>${esc(session)}</b> on ${esc(dateLabel(date))}${start ? ' at ' + esc(fmtHM(start)) : ''}, but the boat has been <b>${esc(label)}</b>${reason ? `: ${esc(reason)}` : ''}.</p>
${list.length ? `<p>These ${esc(rig)} boats are still free for that session:</p><ul>${list.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
<p>${captain ? `${esc(captain)} (who made the booking)` : 'Whoever made the booking'} or a coach can switch with one tap on the session page. Your seats are kept.</p>`
    : `<p>No other ${esc(rig)} is free for that session at the moment – please talk to your coach.</p>`}
${button(link || SITE + '/#programs', 'Open the session')}`);
  return { subject, html, text: `${boat} is ${label}${reason ? ': ' + reason : ''}.\nYou're booked in it for ${session} on ${dateLabel(date)}.\n${list.length ? `Free ${rig} boats: ${list.join(', ')}. The booker or a coach can switch on the session page – seats are kept.` : `No other ${rig} is free – talk to your coach.`}\n${link || SITE}` };
}

const hmRange = (a, b) => a ? fmtHM(a) + (b ? '–' + fmtHM(b) : '') : '';
export function shiftEmail({ firstName, kind, regatta, date, start, end, where, notes, method, note, link }) {
  const cancel = method === 'CANCEL';
  const subject = `${cancel ? 'Cancelled: ' : note && /changed/.test(note) ? 'Time changed: ' : ''}${kind} – ${regatta}, ${dateLabel(date)} ${hmRange(start, end)}`;
  const html = frame(cancel ? 'Shift cancelled' : 'Your regatta shift', `<p>Hi ${esc(firstName || 'there')},</p>
${note ? `<p><b>${esc(note)}</b></p>` : ''}
<p><b>${esc(kind)}</b> for <b>${esc(regatta)}</b><br>${esc(dateLabel(date))}, ${esc(hmRange(start, end))} · ${esc(where)}</p>
${notes ? `<p>${esc(notes)}</p>` : ''}
<p style="color:#555">${cancel ? 'It has been removed from your calendar.' : 'The calendar invite is attached – it updates automatically if the time changes.'}</p>
${button(link, 'Open the regatta')}`);
  return { subject, html, text: `Hi ${firstName || 'there'},\n${note ? note + '\n' : ''}\n${kind} for ${regatta}\n${dateLabel(date)}, ${hmRange(start, end)} · ${where}\n${notes || ''}\n${link}` };
}
export function shiftReminderEmail({ kind, regatta, date, start, end, where, notes, link }) {
  const subject = `Tomorrow: ${kind} – ${regatta} ${hmRange(start, end)}`;
  return { subject, html: frame('Your shift is tomorrow', `<p><b>${esc(kind)}</b> for <b>${esc(regatta)}</b><br>${esc(dateLabel(date))}, ${esc(hmRange(start, end))} · ${esc(where)}</p>${notes ? `<p>${esc(notes)}</p>` : ''}<p>Can’t make it? Find a substitute in the portal.</p>${button(link, 'Open the regatta')}`),
    text: `${kind} for ${regatta} – ${dateLabel(date)}, ${hmRange(start, end)} · ${where}\n${notes || ''}\nCan't make it? Find a substitute in the portal: ${link}` };
}
export function deadlineEmail({ regatta, deadline, days, entries, link }) {
  const subject = `Entry deadline in ${days} days: ${regatta} (${dateLabel(deadline)})`;
  return { subject, html: frame('Regatta entry deadline', `<p>Entries for <b>${esc(regatta)}</b> close on <b>${esc(dateLabel(deadline))}</b> – in ${days} days.</p><p>${entries} entr${entries === 1 ? 'y is' : 'ies are'} in the portal so far.</p>${button(link, 'Open the regatta')}`),
    text: `Entries for ${regatta} close on ${dateLabel(deadline)} – in ${days} days. ${entries} entries in the portal so far.\n${link}` };
}

// A member's program registration was ended early
export function regEndedEmail({ firstName, program, season, endedOn, cancelled = [], link }) {
  const subject = `Your ${season} ${program} registration has ended`;
  const list = cancelled.length ? `<p>These bookings after ${esc(dateLabel(endedOn))} have been cancelled (no fee):</p><ul>${cancelled.map(c => `<li>${esc(c)}</li>`).join('')}</ul>` : '';
  const html = frame('Registration ended', `<p>Hi ${esc(firstName || 'there')},</p>
<p>Your registration in <b>${esc(season)} ${esc(program)}</b> ends on <b>${esc(dateLabel(endedOn))}</b>. After that you won’t be able to book this program, but your results and history stay in the portal.</p>${list}
<p>Questions or want to come back? Talk to a club admin.</p>${button(link, 'Open the portal')}`);
  return { subject, html, text: `Hi ${firstName || 'there'},\n\nYour ${season} ${program} registration ends on ${dateLabel(endedOn)}. You can't book this program after that; your results and history stay in the portal.\n${cancelled.length ? 'Cancelled (no fee): ' + cancelled.join('; ') + '\n' : ''}${link}` };
}

// A coach / admin changed or cancelled a crew's boat booking – the crew sees who and why.
export function bookingChangedEmail({ title, date, start, end, boat, crew = [], by, note, cancelled, sid }) {
  const when = `${dateLabel(date)}${start ? ', ' + fmtHM(start) + (end ? '–' + fmtHM(end) : '') : ''}`;
  const subject = `${cancelled ? 'Booking cancelled' : 'Booking changed'} by ${by || 'your coach'}: ${title} – ${dateLabel(date)}`;
  const link = SITE + (sid ? `/#s-${sid}-${String(date).replace(/-/g, '')}` : '/#programs');
  const detail = cancelled ? '' : `<p>${boat ? `Boat: <b>${esc(boat)}</b><br>` : ''}${crew.length ? `Crew: ${esc(crew.join(', '))}` : ''}</p>`;
  const html = frame(cancelled ? 'Your booking was cancelled' : 'Your booking was changed', `<p><b>${esc(title)}</b><br>${esc(when)}</p>
<p style="background:#f7f6f3;border-left:4px solid #2a5d9c;padding:10px 14px;margin:14px 0"><b>${esc(by || 'Your coach')}</b> ${cancelled ? 'cancelled' : 'changed'} this booking${note ? ':<br>' + esc(note) : '.'}</p>
${detail}${button(link, 'See the session')}`);
  const text = `${title}\n${when}\n\n${by || 'Your coach'} ${cancelled ? 'cancelled' : 'changed'} your booking${note ? ': ' + note : '.'}${!cancelled && boat ? '\nBoat: ' + boat : ''}${!cancelled && crew.length ? '\nCrew: ' + crew.join(', ') : ''}\n\n${link}`;
  return { subject, html, text };
}

// Maintenance team reminder: a week before the round is due, or a nudge 3 days after.
export function maintReminderEmail({ label, roundNo, due, late, crew = [], link, guidelines }) {
  const subject = late ? `Maintenance overdue: ${label} (round ${roundNo}, due ${dateLabel(due)})` : `Maintenance due ${dateLabel(due)}: ${label} (round ${roundNo})`;
  const html = frame(late ? 'Boat maintenance is overdue' : 'Boat maintenance is due next week', `<p><b>${esc(label)}</b> – round ${roundNo}, due <b>${esc(dateLabel(due))}</b>.</p>
<p>${late ? 'It hasn’t been marked done yet. If you’ve already done it, please mark it done in the portal so the log is right.' : 'Please agree a time with your team and mark it done in the portal when it’s finished.'}</p>
${crew.length ? `<p>Your team: ${esc(crew.join(', '))}</p>` : ''}
<p>Found damage? Report it straight away with <b>Report damage</b> on the boat. Need parts? Use <b>Request parts</b> on the Maintenance page.</p>
${button(link, 'Open the Maintenance page')}`);
  const text = `${label} – maintenance round ${roundNo}, due ${dateLabel(due)}.\n${late ? 'It hasn’t been marked done yet. If it’s done, please mark it done in the portal.' : 'Please agree a time with your team and mark it done in the portal when finished.'}\n${crew.length ? 'Your team: ' + crew.join(', ') + '\n' : ''}\n${link}`;
  return { subject, html, text };
}
// A member asked the Inventory team for parts.
export function partsEmail({ who, what, item, qty, urgency, notes, link }) {
  const subject = `Parts request${urgency === 'now' ? ' (boat can’t be used)' : ''}: ${item} for ${what}`;
  const urg = { later: 'Can wait', soon: 'Needed soon', now: 'Boat can’t be used until fixed' }[urgency] || urgency || '';
  const html = frame('New parts request', `<p><b>${esc(who)}</b> asked for:</p>
<p style="background:#f7f6f3;border-left:4px solid #ea3c42;padding:10px 14px"><b>${esc(qty ? qty + ' × ' : '')}${esc(item)}</b><br>For: ${esc(what)}${urg ? '<br>' + esc(urg) : ''}${notes ? '<br>' + esc(notes) : ''}</p>${button(link, 'See parts requests')}`);
  const text = `${who} asked for ${qty ? qty + ' × ' : ''}${item}\nFor: ${what}\n${urg}${notes ? '\n' + notes : ''}\n\n${link}`;
  return { subject, html, text };
}

// Automatic calendar invite for a booking (member turned on "Send my bookings to my calendar").
// The .ics rides along as icalEvent so Google / Apple / Outlook add, update or remove the event by themselves.
export function calInviteEmail({ firstName, title, date, start, end, details, method, note, link }) {
  const cancel = method === 'CANCEL';
  const subject = `${cancel ? 'Cancelled: ' : note ? 'Updated: ' : ''}${title} – ${dateLabel(date)}${start ? ' ' + hmRange(start, end) : ''}`;
  const lines = String(details || '').split('\n').filter(l => l && !/^Sign-out sheet:/.test(l));
  const html = frame(cancel ? 'Removed from your calendar' : 'Added to your calendar', `<p>Hi ${esc(firstName || 'there')},</p>
${note ? `<p><b>${esc(note)}</b></p>` : ''}
<p><b>${esc(title)}</b><br>${esc(dateLabel(date))}${start ? ', ' + esc(hmRange(start, end)) : ''}</p>
${lines.length && !cancel ? `<p>${lines.map(esc).join('<br>')}</p>` : ''}
<p style="color:#555">${cancel ? 'This session has been taken off your calendar.' : 'Your calendar adds this by itself and keeps it up to date when the booking changes.'} You can switch this off in My profile → Calendar.</p>
${button(link, 'Open the sign-out sheet')}`);
  return { subject, html, text: `Hi ${firstName || 'there'},\n${note ? note + '\n' : ''}\n${title}\n${dateLabel(date)}${start ? ', ' + hmRange(start, end) : ''}\n${lines.join('\n')}\n${link}\n\nSwitch this off in My profile → Calendar.` };
}

// This week's workout, sent to the members of a program when a coach posts it.
export function weeklyWorkoutEmail({ firstName, program, week, title, body, coach, link }) {
  const subject = `${program} – this week's workout${title ? ': ' + title : ''}`;
  const lines = String(body || '').split('\n');
  const html = frame(`${program} · week of ${dateLabel(week)}`, `<p>Hi ${esc(firstName || 'there')},</p>
<p>${esc(coach || 'Your coach')} posted this week's workout${title ? `: <b>${esc(title)}</b>` : ''}.</p>
${body ? `<div style="background:#f6f4f1;border-radius:8px;padding:12px 14px;white-space:pre-wrap">${lines.map(esc).join('<br>')}</div>` : ''}
${button(link, 'See it in the portal')}
<p style="color:#888;font-size:12px">You get these because you're in ${esc(program)}. Turn them off in My profile → Edit my details.</p>`);
  return { subject, html, text: `Hi ${firstName || 'there'},\n${coach || 'Your coach'} posted this week's workout${title ? ': ' + title : ''}.\n\n${body || ''}\n\n${link}` };
}

// A coach left feedback (and maybe a video) for a rower or a crew.
export function coachNoteEmail({ firstName, coach, context, text, videos, link }) {
  const subject = `${coach || 'Your coach'} left you feedback${videos ? ' (with video)' : ''}`;
  const snippet = String(text || '').slice(0, 1200);
  const html = frame('New coach feedback', `<p>Hi ${esc(firstName || 'there')},</p>
<p><b>${esc(coach || 'Your coach')}</b> left feedback${context ? ` on <b>${esc(context)}</b>` : ''}${videos ? ` with ${videos} video${videos === 1 ? '' : 's'}` : ''}.</p>
${snippet ? `<div style="background:#f6f4f1;border-radius:8px;padding:12px 14px;white-space:pre-wrap">${esc(snippet)}</div>` : ''}
${button(link, videos ? 'Watch and read it in the portal' : 'Read it in the portal')}
<p style="color:#888;font-size:12px">Only you${context && /crew|·/.test(context) ? ', your crew' : ''} and the coaches can see this feedback.</p>`);
  return { subject, html, text: `Hi ${firstName || 'there'},\n${coach || 'Your coach'} left feedback${context ? ' on ' + context : ''}.\n\n${snippet}\n\n${link}` };
}

// Coach schedule messages (sub requests, sub taken, admin digest, weekly reminder).
export function coachSubAskEmail({ firstName, from, what, note, link }) {
  return { subject: `Sub needed: ${what}`, html: frame('Can you coach this session?', `<p>Hi ${esc(firstName || 'there')},</p>
<p><b>${esc(from)}</b> needs a sub for <b>${esc(what)}</b>.</p>${note ? `<p style="color:#555">“${esc(note)}”</p>` : ''}
<p>The first coach to say yes takes the session.</p>${button(link, 'See the request')}`), text: `${from} needs a sub for ${what}.${note ? '\n"' + note + '"' : ''}\n${link}` };
}
export function coachSubTakenEmail({ firstName, taker, what, link }) {
  return { subject: `${taker} is covering ${what}`, html: frame('Your sub is sorted', `<p>Hi ${esc(firstName || 'there')},</p>
<p><b>${esc(taker)}</b> is now coaching <b>${esc(what)}</b>. You're off that session.</p>${button(link, 'Coach schedule')}`), text: `${taker} is now coaching ${what}.\n${link}` };
}
export function coachDigestEmail({ lines, link }) {
  return { subject: `Coach schedule: ${lines.length} thing${lines.length === 1 ? '' : 's'} need${lines.length === 1 ? 's' : ''} attention`,
    html: frame('Coach schedule check', `<p>These need an admin's eye:</p><ul>${lines.map(l => typeof l === 'string' ? `<li>${esc(l)}</li>`
      : `<li>${esc(l.text)}${l.link ? ` – <a href="${esc(l.link)}">assign / open the session</a>` : ''}</li>`).join('')}</ul>${button(link, 'Open the coach schedule')}`),
    text: lines.map(l => typeof l === 'string' ? '- ' + l : `- ${l.text}${l.link ? '\n  ' + l.link : ''}`).join('\n') + '\n\n' + link };
}
export function coachReminderEmail({ firstName, week, link }) {
  return { subject: `Set your coaching for the week of ${dateLabel(week)}`, html: frame('Next week’s coach schedule', `<p>Hi ${esc(firstName || 'there')},</p>
<p>You haven't signed up for any sessions or marked yourself away for the week of <b>${esc(dateLabel(week))}</b> yet.</p>
<p>Open the coach schedule to say which sessions you'll coach, mark when you're available or away, or add away time.</p>${button(link, 'Set my week')}`),
    text: `You haven't set your coaching for the week of ${dateLabel(week)} yet.\n${link}` };
}
