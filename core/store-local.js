// Local mode: everything saved on this phone only, no sign-in. Used when firebaseConfig is null,
// or with ?local in the address. Offers the same methods as core/store-firebase.js, so the
// rest of the app doesn't know the difference. Shared, identical in every app.
//
// Trying the shared features on one computer: open two tabs, one with ?local and one with
// ?local&as=sam@test, and invite sam@test from the first. Both tabs share one pretend database.
import { APP } from '../app.config.js';
import { ls, keyOf, firstName, cap, appErr, setPath, makeCode, rid } from './util.js';

export function localStore() {
  const params = new URLSearchParams(location.search);
  const asParam = params.get('as');
  const email = (asParam || 'me@this.phone').toLowerCase();
  const user = { uid: keyOf(email), email, key: keyOf(email), name: firstName(cap(email.split('@')[0])), photo: null, verified: true };
  const admin = !asParam;   // the first person on the phone plays the admin
  const shared = APP.space === 'shared';
  const KEY = 'localdb';
  const load = () => { try { return JSON.parse(ls.get(KEY)) || null; } catch { return null; } };
  let db = load() || { spaces: {}, invites: {}, codes: {} };
  let current = null, cb = null, errCb = null;
  const save = () => { ls.set(KEY, JSON.stringify(db)); emit(); };
  function emit() {
    if (!cb || !current) return;
    const s = db.spaces[current];
    if (s && shared && !s.memberEmails.includes(email)) return errCb?.({ code: 'permission-denied' });
    cb(s ? structuredClone(s) : null, { exists: !!s, fromCache: false, pending: false });
  }
  addEventListener('storage', (e) => { if (e.key === `${APP.prefix}.${KEY}`) { db = load() || db; emit(); } });
  const later = () => new Promise((r) => setTimeout(r, 0));

  return {
    kind: 'local',
    me: () => user,
    onAuth: (fn) => setTimeout(() => fn(user), 0),
    signOut() { location.search = ''; },

    async findSpace() {
      await later();
      if (!shared) return db.spaces[user.uid] ? user.uid : null;
      return Object.keys(db.spaces).find((id) => db.spaces[id].memberEmails.includes(email)) || null;
    },
    async createSpace({ name, code, data }) {
      await later();
      if (!shared) {
        if (code && db.codes[code]) Object.assign(db.codes[code], { usedBy: user.uid, usedByName: user.name, usedAt: Date.now() });
        db.spaces[user.uid] = { ...data, name: user.name, email, joinedWith: code || '', createdAt: Date.now() };
        save(); return user.uid;
      }
      if (code && !admin) {
        const c = db.codes[code];
        if (!c) throw appErr(`That invite code isn’t right. Check it with ${APP.adminName}.`);
        if (c.usedBy) throw appErr('That invite code has already been used.');
      }
      const id = 's' + rid();
      db.spaces[id] = {
        ...data, name, memberEmails: [email], members: { [user.key]: { name: user.name, email, joined: Date.now() } },
        pendingInvites: {}, createdWithCode: code || '', createdAt: Date.now(),
      };
      if (code && db.codes[code]) Object.assign(db.codes[code], { usedBy: id, usedByName: name, usedAt: Date.now() });
      save(); return id;
    },
    open(id) { current = id; },
    close() { current = null; },
    start(fn, onErr) { cb = fn; errCb = onErr; setTimeout(emit, 0); return () => { cb = null; }; },
    update(changes) { const s = db.spaces[current]; if (!s) return; for (const [p, v] of Object.entries(changes)) setPath(s, p, v); save(); },
    async deleteSpace() { delete db.spaces[current]; save(); },

    async getEmailInvite() { await later(); return db.invites[email] || null; },
    async joinSpace(inv) {
      await later();
      const s = db.spaces[inv.spaceId];
      if (!s) throw appErr(`That ${APP.spaceWord} no longer exists.`);
      if (!s.memberEmails.includes(email)) s.memberEmails.push(email);
      s.members[user.key] = { name: user.name, email, joined: Date.now() };
      delete s.pendingInvites[user.key]; delete db.invites[email];
      save(); return inv.spaceId;
    },
    async declineInvite() { delete db.invites[email]; save(); },
    async invite(to) {
      await later();
      const s = db.spaces[current];
      if (s.memberEmails.includes(to)) throw appErr(`${to} is already in this ${APP.spaceWord}.`);
      if (db.invites[to]) throw appErr(`${to} already has an invite waiting.`);
      db.invites[to] = { spaceId: current, spaceName: s.name, invitedBy: user.name, at: Date.now() };
      s.pendingInvites[keyOf(to)] = { email: to, at: Date.now() }; save();
    },
    async cancelInvite(to) { delete db.invites[to]; delete db.spaces[current].pendingInvites[keyOf(to)]; save(); },
    async removeMember(who) {
      const s = db.spaces[current];
      s.memberEmails = s.memberEmails.filter((e) => e !== who); delete s.members[keyOf(who)];
      if (!s.memberEmails.length) delete db.spaces[current];
      save();
    },

    async isAdmin() { return admin; },
    async adminInfo() {
      await later();
      return {
        codes: Object.entries(db.codes).map(([code, c]) => ({ code, ...c })).sort((a, b) => b.createdAt - a.createdAt),
        spaces: Object.entries(db.spaces).map(([id, s]) => ({ id, name: s.name, count: (s.memberEmails || []).length })),
      };
    },
    async newCode() { const code = makeCode(); db.codes[code] = { usedBy: null, createdAt: Date.now() }; save(); return code; },
    async deleteCode(code) { delete db.codes[code]; save(); },

    async starterInfo() { await later(); return db.starter ? { updatedAt: db.starter.updatedAt, doc: db.starter } : null; },
    async getStarter() { await later(); return db.starter || null; },
    async publishStarter(doc) { db.starter = { ...doc, updatedAt: Date.now() }; save(); },

    async getCodeInvite(code) { await later(); return db.codes[code] || null; },
    async makeInvite() { const code = makeCode().replace('-', ''); db.codes[code] = { by: user.uid, byName: user.name, usedBy: null, createdAt: Date.now() }; save(); return code; },
    async myInvites() { return Object.entries(db.codes).filter(([, c]) => c.by === user.uid).map(([code, c]) => ({ code, ...c })); },
    async cancelCodeInvite(code) { delete db.codes[code]; save(); },

    pushAvailable: () => false,
  };
}
