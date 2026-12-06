// The Firebase store: sign-in, the space document, invites and push addresses.
// Shared, identical in every app. The app only ever calls the methods returned below,
// and core/store-local.js offers the same methods for local mode.
//
// How saving works (the pattern from Meal Planner, Scrubber Duckies and Worth It):
//   • One Firestore document per space, listened to with onSnapshot.
//   • Changes are small field updates ({ 'items.abc.done': true }), never the whole document,
//     so two phones editing different things at once both keep their changes.
//   • Firestore's offline cache applies a change on the phone straight away and sends it
//     when there's signal. update() isn't awaited for that reason.
import { firebaseConfig, vapidKey, FIREBASE_VERSION } from '../firebase-config.js';
import { APP } from '../app.config.js';
import { DEL, isInc, incBy, keyOf, firstName, appErr, makeCode, ls } from './util.js';

export async function firebaseStore({ onSaveError } = {}) {
  const base = `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}`;
  const [fbApp, fs, fa] = await Promise.all([
    import(`${base}/firebase-app.js`),
    import(`${base}/firebase-firestore.js`),
    import(`${base}/firebase-auth.js`),
  ]);
  const fapp = fbApp.initializeApp(firebaseConfig);
  const db = fs.initializeFirestore(fapp, {
    // Single-tab mode with forced ownership: the open app always owns the offline cache and sends its own
    // changes. (Multi-tab mode can leave writes queued behind a stale, suspended copy of the page on iPhone.)
    localCache: fs.persistentLocalCache({ tabManager: fs.persistentSingleTabManager({ forceOwnership: true }) }),
  });
  const auth = fa.getAuth(fapp);
  const shared = APP.space === 'shared';
  const COLL = shared ? APP.collection : 'users';
  let ref = null;
  const SP = (id) => fs.doc(db, COLL, id);
  const D = (...p) => fs.doc(db, ...p);
  const meNow = () => {
    const u = auth.currentUser; if (!u) return null;
    const email = (u.email || '').toLowerCase();
    return { uid: u.uid, email, key: keyOf(email), name: firstName(u.displayName || email.split('@')[0]), photo: u.photoURL || null, verified: u.emailVerified };
  };
  const toFs = (changes) => {
    const out = {};
    for (const [p, v] of Object.entries(changes)) out[p] = v === DEL ? fs.deleteField() : isInc(v) ? fs.increment(incBy(v)) : v;
    return out;
  };

  const store = {
    kind: 'firebase',
    me: meNow,
    onAuth: (fn) => fa.onAuthStateChanged(auth, () => fn(meNow())),

    /* ---------- sign-in ---------- */
    async google() {
      const provider = new fa.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      // Popup only: the redirect flow breaks on iPhones when the app isn't hosted on Firebase's own domain
      await fa.signInWithPopup(auth, provider);
    },
    signIn: (e, p) => fa.signInWithEmailAndPassword(auth, e, p),
    signUp: async (e, p) => { const c = await fa.createUserWithEmailAndPassword(auth, e, p); await fa.sendEmailVerification(c.user).catch(() => {}); },
    reset: (e) => fa.sendPasswordResetEmail(auth, e),
    sendVerification: () => fa.sendEmailVerification(auth.currentUser),
    async reloadUser() { await auth.currentUser.reload(); await auth.currentUser.getIdToken(true); return meNow(); },
    signOut: () => fa.signOut(auth),

    /* ---------- the space document ---------- */
    /** Which space is this person in? Cached id first (works offline), then ask the server. */
    async findSpace() {
      const me = meNow();
      if (!shared) {
        const snap = await fs.getDoc(SP(me.uid)).catch((e) => { if (e.code === 'unavailable') return null; throw e; });
        if (snap?.exists()) return me.uid;
        return snap ? null : (ls.get(`space:${me.uid}`) || null);   // offline: trust the last answer
      }
      const cached = ls.get(`space:${me.uid}`);
      if (cached) return cached;   // the snapshot listener notices if they've since been removed
      try {
        const res = await fs.getDocs(fs.query(fs.collection(db, COLL), fs.where('memberEmails', 'array-contains', me.email), fs.limit(1)));
        if (!res.empty) return res.docs[0].id;
      } catch (e) { if (e.code !== 'permission-denied') throw e; }
      return null;
    },
    /** Make a new space. Needs signal: when a code is used, a transaction checks it and uses it up. */
    async createSpace({ name, code, data }) {
      const me = meNow();
      if (!shared) {
        const doc = { ...data, name: me.name, email: me.email, joinedWith: code || '', createdAt: Date.now() };
        await fs.runTransaction(db, async (tx) => {
          const u = await tx.get(SP(me.uid));
          if (u.exists()) return;
          if (code) {
            const c = await tx.get(D('invites', code));
            if (!c.exists()) throw appErr('That invite isn’t right. Check it with whoever sent it.');
            if (c.data().usedBy) throw appErr('That invite has already been used. Ask for a fresh one.');
            tx.update(D('invites', code), { usedBy: me.uid, usedByName: me.name, usedAt: Date.now() });
          }
          tx.set(SP(me.uid), doc);
        });
        return me.uid;
      }
      const newRef = fs.doc(fs.collection(db, COLL));
      const doc = {
        ...data, name,
        memberEmails: [me.email],
        members: { [me.key]: { name: me.name, email: me.email, joined: Date.now() } },
        pendingInvites: {},
        createdWithCode: code || '',
        createdAt: Date.now(),
      };
      if (!code) { await fs.setDoc(newRef, doc); return newRef.id; }   // the admin, or joining: 'open'
      const codeRef = D('inviteCodes', code);
      await fs.runTransaction(db, async (tx) => {
        const c = await tx.get(codeRef).catch(() => null);
        if (!c || !c.exists()) throw appErr(`That invite code isn’t right. Check it with ${APP.adminName}.`);
        if (c.data().usedBy) throw appErr('That invite code has already been used.');
        tx.set(newRef, doc);
        tx.update(codeRef, { usedBy: newRef.id, usedByName: name, usedAt: Date.now() });
      });
      return newRef.id;
    },
    open(id) { ref = SP(id); },
    close() { ref = null; },
    start(fn, onErr) {
      return fs.onSnapshot(ref, { includeMetadataChanges: true }, (snap) => {
        fn(snap.exists() ? snap.data() : null, { exists: snap.exists(), fromCache: snap.metadata.fromCache, pending: snap.metadata.hasPendingWrites });
      }, onErr);
    },
    // Not awaited: when offline, Firestore applies the change on the phone at once and queues it.
    update(changes) {
      if (!ref) return;
      fs.updateDoc(ref, toFs(changes)).then(() => onSaveError?.(null)).catch((e) => {
        console.error('Save failed', e);
        onSaveError?.(e.code || e.message);
      });
    },
    async deleteSpace() { if (ref) await fs.deleteDoc(ref); },

    /* ---------- shared spaces: email invites and members ---------- */
    async getEmailInvite() {
      const snap = await fs.getDoc(D('invites', meNow().email));
      return snap.exists() ? snap.data() : null;
    },
    async joinSpace(inv) {
      const me = meNow();
      const batch = fs.writeBatch(db);
      batch.update(SP(inv.spaceId), {
        memberEmails: fs.arrayUnion(me.email),
        [`members.${me.key}`]: { name: me.name, email: me.email, joined: Date.now() },
        [`pendingInvites.${me.key}`]: fs.deleteField(),
      });
      batch.delete(D('invites', me.email));
      await batch.commit();
      return inv.spaceId;
    },
    declineInvite: () => fs.deleteDoc(D('invites', meNow().email)),
    async invite(to, S) {
      if ((S.memberEmails || []).includes(to)) throw appErr(`${to} is already in this ${APP.spaceWord}.`);
      try {
        await fs.setDoc(D('invites', to), { spaceId: ref.id, spaceName: S.name || `our ${APP.spaceWord}`, invitedBy: meNow().name, at: Date.now() });
      } catch (e) {
        throw appErr(e.code === 'permission-denied' ? `${to} already has an invite waiting from somewhere else.` : `Couldn’t send the invite: ${e.code || e.message}`);
      }
      await fs.updateDoc(ref, { [`pendingInvites.${keyOf(to)}`]: { email: to, at: Date.now() } });
    },
    async cancelInvite(to) {
      await fs.deleteDoc(D('invites', to)).catch(() => {});
      await fs.updateDoc(ref, { [`pendingInvites.${keyOf(to)}`]: fs.deleteField() });
    },
    async removeMember(who, S) {
      if (S.memberEmails.length === 1 && S.memberEmails[0] === who) return fs.deleteDoc(ref);   // last one out
      await fs.updateDoc(ref, { memberEmails: fs.arrayRemove(who), [`members.${keyOf(who)}`]: fs.deleteField() });
    },

    /* ---------- the admin (shared, joining: 'admin-codes') ---------- */
    async isAdmin() { try { await fs.getDoc(D('admin', 'check')); return true; } catch { return false; } },
    async adminInfo() {
      const [codes, spaces] = await Promise.all([fs.getDocs(fs.collection(db, 'inviteCodes')), fs.getDocs(fs.collection(db, COLL))]);
      return {
        codes: codes.docs.map((d) => ({ code: d.id, ...d.data() })).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)),
        spaces: spaces.docs.map((d) => ({ id: d.id, name: d.data().name || d.id, count: (d.data().memberEmails || []).length })),
      };
    },
    async newCode() { const code = makeCode(); await fs.setDoc(D('inviteCodes', code), { usedBy: null, createdAt: Date.now() }); return code; },
    deleteCode: (code) => fs.deleteDoc(D('inviteCodes', code)),

    /* ---------- starter list (optional, app.starter) ---------- */
    async starterInfo() { const s = await fs.getDoc(D('starter', 'current')); return s.exists() ? { updatedAt: s.data().updatedAt || 0, doc: s.data() } : null; },
    async getStarter() { const s = await fs.getDoc(D('starter', 'current')); return s.exists() ? s.data() : null; },
    publishStarter: (doc) => fs.setDoc(D('starter', 'current'), { ...doc, updatedAt: Date.now() }),

    /* ---------- personal spaces: invite links (joining: 'user-invites') ---------- */
    async getCodeInvite(code) { const s = await fs.getDoc(D('invites', code)); return s.exists() ? s.data() : null; },
    async makeInvite() {
      const code = makeCode().replace('-', '');
      await fs.setDoc(D('invites', code), { by: auth.currentUser.uid, byName: meNow().name, createdAt: Date.now(), usedBy: null });
      return code;
    },
    async myInvites() {
      const r = await fs.getDocs(fs.query(fs.collection(db, 'invites'), fs.where('by', '==', auth.currentUser.uid)));
      return r.docs.map((d) => ({ code: d.id, ...d.data() })).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    },
    cancelCodeInvite: (code) => fs.deleteDoc(D('invites', code)),

    /* ---------- push notifications (optional module) ---------- */
    pushAvailable: () => !!(APP.push?.enabled && vapidKey),
    async enablePush(prefs, spaceId) {
      const msg = await import(`${base}/firebase-messaging.js`);
      if (!(await msg.isSupported())) throw appErr('This phone or browser can’t do notifications.');
      const reg = await navigator.serviceWorker.ready;
      const token = await msg.getToken(msg.getMessaging(fapp), { vapidKey, serviceWorkerRegistration: reg });
      if (!token) throw appErr('Couldn’t get a notification address for this phone.');
      const me = meNow();
      await fs.setDoc(D('pushTokens', me.uid), {
        spaceId, email: me.email, key: me.key, tokens: fs.arrayUnion(token), prefs,
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/London', updatedAt: Date.now(),
      }, { merge: true });
      return token;
    },
    async disablePush(token) {
      try { const msg = await import(`${base}/firebase-messaging.js`); await msg.deleteToken(msg.getMessaging(fapp)); } catch {}
      if (token) await fs.updateDoc(D('pushTokens', meNow().uid), { tokens: fs.arrayRemove(token) }).catch(() => {});
    },
    async pushPrefs() { const d = await fs.getDoc(D('pushTokens', meNow().uid)).catch(() => null); return d?.exists() ? d.data().prefs || null : null; },
    setPushPrefs: (prefs) => fs.updateDoc(D('pushTokens', meNow().uid), { prefs, updatedAt: Date.now() }),
    /** Notifications follow you to whichever space you're in */
    syncPushSpace(id) { fs.updateDoc(D('pushTokens', meNow().uid), { spaceId: id, updatedAt: Date.now() }).catch(() => {}); },
  };
  return store;
}
