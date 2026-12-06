// Sends notifications to people's phones and forgets phones that have gone away.
// Shared, identical in every app.
const { logger } = require('firebase-functions/v2');
const admin = require('firebase-admin');

/**
 * @param subs   pushTokens documents (QueryDocumentSnapshots) of the people who could get these
 * @param notes  from notify.js
 * @param opts   { appUrl, memberEmails?: Set } memberEmails skips people who've left a shared space
 */
async function sendNotes(subs, notes, { appUrl, memberEmails = null }) {
  const sends = [];
  for (const doc of subs) {
    const sub = doc.data();
    if (memberEmails && !memberEmails.has(sub.email)) continue;   // left the space
    for (const n of notes) {
      if (sub.prefs && sub.prefs[n.type] === false) continue;    // switched that topic off
      if (n.to === 'others' && n.exceptKey && n.exceptKey === sub.key) continue;
      for (const token of sub.tokens || []) sends.push({ doc, token, n });
    }
  }
  if (!sends.length) return 0;

  const results = await Promise.allSettled(sends.map(({ token, n }) => admin.messaging().send({
    token,
    // Data only: the app's service worker shows it (title, body, which notification to replace)
    data: { title: n.title, body: n.body || '', tag: n.tag || '', url: appUrl },
    webpush: { headers: { Urgency: 'high', TTL: String(6 * 60 * 60) } },
  })));

  // Forget phones that have uninstalled the app or turned notifications off
  const dead = new Map();
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') return;
    const code = r.reason?.errorInfo?.code || r.reason?.code || '';
    if (code.includes('registration-token-not-registered') || code.includes('invalid-registration-token') || code.includes('invalid-argument')) {
      const { doc, token } = sends[i];
      if (!dead.has(doc.id)) dead.set(doc.id, { ref: doc.ref, tokens: [] });
      dead.get(doc.id).tokens.push(token);
    } else {
      logger.warn('Push failed', code || r.reason?.message);
    }
  });
  await Promise.all([...dead.values()].map(({ ref, tokens }) => ref.update({ tokens: admin.firestore.FieldValue.arrayRemove(...tokens) })));
  return results.filter((r) => r.status === 'fulfilled').length;
}

/** The hour, weekday and date in a time zone, for reminders */
function localTime(tz, now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: tz || 'Europe/London', hour: 'numeric', hourCycle: 'h23', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now).map((p) => [p.type, p.value]));
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  return { hour: Number(parts.hour), weekday, date: `${parts.year}-${parts.month}-${parts.day}` };
}

module.exports = { sendNotes, localTime };
