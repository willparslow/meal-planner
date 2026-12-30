// The notification sender. Shared, identical in every app: settings are in config.js,
// and what to say is in notify.js. Deploy: see SETUP.md, "Notifications".
const { onDocumentUpdated } = require('firebase-functions/v2/firestore');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { setGlobalOptions, logger } = require('firebase-functions/v2');
const admin = require('firebase-admin');
const cfg = require('./config');
const { notificationsFor, remindersFor } = require('./notify');
const { sendNotes, localTime } = require('./send');

admin.initializeApp();
setGlobalOptions({ region: cfg.REGION, maxInstances: 3, memory: '256MiB' });
const db = () => admin.firestore();

// When a space changes: tell the people in it (shared) or its owner (personal, e.g. from another device)
if (cfg.ACTIVITY) {
  exports.spaceChanged = onDocumentUpdated(`${cfg.COLLECTION}/{id}`, async (event) => {
    const before = event.data?.before?.data();
    const after = event.data?.after?.data();
    const notes = notificationsFor(before, after);
    if (!notes.length) return;
    const id = event.params.id;
    const subs = await db().collection('pushTokens').where('spaceId', '==', id).get();
    if (subs.empty) return;
    const memberEmails = cfg.SPACE === 'shared' ? new Set(after.memberEmails || []) : null;
    const delivered = await sendNotes(subs.docs, notes, { appUrl: cfg.APP_URL, memberEmails });
    logger.info(`Space ${id}: ${notes.length} notification(s), ${delivered} delivered`);
  });
}

// Once an hour: ask notify.js whether anyone is due a reminder, in their own time zone
if (cfg.REMINDERS) {
  exports.hourlyReminders = onSchedule({ schedule: '0 * * * *', timeZone: cfg.TIME_ZONE }, async () => {
    const subs = await db().collection('pushTokens').get();
    const bySpace = new Map();
    for (const doc of subs.docs) {
      const id = doc.data().spaceId; if (!id) continue;
      if (!bySpace.has(id)) bySpace.set(id, []);
      bySpace.get(id).push(doc);
    }
    let delivered = 0;
    for (const [id, docs] of bySpace) {
      const snap = await db().collection(cfg.COLLECTION).doc(id).get();
      if (!snap.exists) continue;
      const space = snap.data();
      const memberEmails = cfg.SPACE === 'shared' ? new Set(space.memberEmails || []) : null;
      for (const doc of docs) {
        const notes = remindersFor(space, doc.data(), localTime(doc.data().tz));
        if (notes.length) delivered += await sendNotes([doc], notes, { appUrl: cfg.APP_URL, memberEmails });
      }
    }
    logger.info(`Reminders: ${delivered} delivered`);
  });
}

// An app can add functions of its own in extra.js
if (require('node:fs').existsSync(`${__dirname}/extra.js`)) Object.assign(exports, require('./extra'));
