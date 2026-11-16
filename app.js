import { firebaseConfig, FIREBASE_VERSION } from './firebase-config.js';

/* ------------------------------------------------------------------ *
 *  Meal Planner — plan meals, check stock, shop offline.
 *  Data lives in ONE Firestore document (households/home) so both
 *  phones stay in sync. Firestore's offline cache keeps everything
 *  working with no signal; changes sync when signal returns.
 *  With no Firebase config it runs in "demo mode" (this phone only).
 * ------------------------------------------------------------------ */

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DEL = Symbol('delete');
const app = document.getElementById('app');
const tabbar = document.getElementById('tabbar');

let store = null;        // demo or firebase store
let S = null;            // current household data
let meta = {};           // { fromCache, pending, exists }
let unsub = null;
let confirmFn = null;
let saveError = null;   // shown in the header if the server rejects a change
let me = null;          // signed-in person: { uid, email, name, verified }
let hid = null;         // the family space currently open
let onboarding = null;  // { screen: 'loading'|'welcome'|'create'|'invited'|'verify'|'error', ... } while not in a family
let adminData = null;   // admin-only info, loaded when Settings is opened
let isAdminUser = false;

const ls = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };

const ui = {
  tab: ls.get('mp.tab') || 'plan',
  planWeek: null,
  mealsTab: 'meals',
  modal: null,           // { type: 'meal', id } | { type: 'confirm', ... } | { type: 'finish' }
  search: '',
  mealSearch: '',
  hideGot: ls.get('mp.hideGot') === '1',
};

/* ---------------- helpers ---------------- */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rid = () => Math.random().toString(36).slice(2, 9);
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item';
const uniqueId = (base, taken) => { let id = base, n = 2; while (taken && taken[id]) id = `${base}-${n++}`; return id; };
const byName = (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
const tick = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const todayName = DAYS[(new Date().getDay() + 6) % 7];

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2200);
}
function setPath(obj, path, v) {
  const ks = path.split('.'); let o = obj;
  for (let i = 0; i < ks.length - 1; i++) { if (typeof o[ks[i]] !== 'object' || o[ks[i]] === null) o[ks[i]] = {}; o = o[ks[i]]; }
  if (v === DEL) delete o[ks.at(-1)]; else o[ks.at(-1)] = v;
}
function update(changes) { store.update(changes); }

/* ---------------- stores ----------------
 * Both stores expose the same API. The Firebase one is the real thing; the demo one simulates the
 * same server (several families, invites, codes) in this browser so every flow can be tried and tested.
 * Data model:
 *   households/{id}   one family: name, memberEmails[], members{key:{name,email}}, pendingInvites{key:{email,at}},
 *                     createdWithCode, plus the plan itself (meals, ingredients, weeks, aisles, shop)
 *   invites/{email}   a waiting email invite: householdId, householdName, invitedBy, at
 *   inviteCodes/{c}   admin-made, single-use codes for creating a family: usedBy, usedByName, usedAt
 *   starter/current   meals + ingredients + aisles new families can start with (admin publishes)
 */
const keyOf = (email) => String(email).toLowerCase().replace(/[^a-z0-9]/g, '_');
const familyErr = (msg) => Object.assign(new Error(msg), { friendly: msg });
const CODE_WORDS = ['PLUM', 'FIG', 'PEAR', 'LIME', 'KIWI', 'MINT', 'SAGE', 'BEAN', 'CORN', 'LEEK', 'PEA', 'OAT', 'RYE', 'NUT', 'BAY', 'DILL', 'KALE', 'YAM', 'DATE', 'CHIVE'];
function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const r = crypto.getRandomValues(new Uint32Array(6));
  return `${CODE_WORDS[r[0] % CODE_WORDS.length]}-${[1, 2, 3, 4, 5].map((i) => chars[r[i] % chars.length]).join('')}`;
}
function starterFrom(d) {
  return {
    ingredients: d.ingredients || {}, meals: Object.fromEntries(Object.entries(d.meals || {}).map(([id, m]) => [id, { name: m.name, ings: m.ings || {} }])),
    aisles: d.aisles || [], updatedAt: Date.now(),
    mealCount: Object.keys(d.meals || {}).length, ingCount: Object.keys(d.ingredients || {}).length,
  };
}
function newFamilyData(name, me, starter) {
  const base = emptyData();
  if (starter) { base.ingredients = starter.ingredients || {}; base.meals = starter.meals || {}; if (starter.aisles?.length) base.aisles = starter.aisles; }
  return { ...base, name, memberEmails: [me.email], members: { [keyOf(me.email)]: { name: me.name, email: me.email } }, pendingInvites: {}, createdAt: Date.now() };
}

function demoStore() {
  const params = new URLSearchParams(location.search);
  const email = (params.get('as') || 'will@demo.test').toLowerCase();
  const KEY = 'mp.fakedb';
  const load = () => { try { return JSON.parse(ls.get(KEY)) || null; } catch { return null; } };
  let db = load() || { households: {}, invites: {}, codes: {}, starter: null };
  const save = () => { ls.set(KEY, JSON.stringify(db)); emit(); };
  const user = { uid: keyOf(email), email, name: email.split('@')[0].replace(/^./, (c) => c.toUpperCase()), verified: true };
  const isAdminUser = email.startsWith('will');
  let current = null, cb = null, errCb = null;
  function emit() {
    if (!cb || !current) return;
    const h = db.households[current];
    if (h && !h.memberEmails.includes(email)) return errCb?.({ code: 'permission-denied' });
    cb(h ? structuredClone(h) : null, { exists: !!h });
  }
  addEventListener('storage', (e) => { if (e.key === KEY) { db = load() || db; emit(); } });
  const tick0 = () => new Promise((r) => setTimeout(r, 0));
  return {
    kind: 'demo',
    me: () => user,
    async findFamily() {
      await tick0();
      const cached = ls.get(`mp.hid:${user.uid}`);
      if (cached && db.households[cached]?.memberEmails.includes(email)) return cached;
      return Object.keys(db.households).find((id) => db.households[id].memberEmails.includes(email)) || null;
    },
    async getInvite() { await tick0(); return db.invites[email] || null; },
    async starterInfo() { await tick0(); return db.starter ? { mealCount: db.starter.mealCount, ingCount: db.starter.ingCount, updatedAt: db.starter.updatedAt } : null; },
    async createFamily({ name, code, starter }) {
      await tick0();
      if (!isAdminUser) {
        const c = db.codes[code];
        if (!c) throw familyErr('That invite code isn’t right. Check it with Will.');
        if (c.usedBy) throw familyErr('That invite code has already been used.');
      }
      const id = 'f' + rid();
      db.households[id] = { ...newFamilyData(name, user, starter ? db.starter : null), createdWithCode: code || null };
      if (code && db.codes[code]) Object.assign(db.codes[code], { usedBy: id, usedByName: name, usedAt: Date.now() });
      save(); return id;
    },
    async joinFamily(inv) {
      await tick0();
      const h = db.households[inv.householdId];
      if (!h) throw familyErr('That family space no longer exists.');
      if (!h.memberEmails.includes(email)) h.memberEmails.push(email);
      h.members[keyOf(email)] = { name: user.name, email };
      delete h.pendingInvites[keyOf(email)]; delete db.invites[email];
      save(); return inv.householdId;
    },
    async declineInvite() { delete db.invites[email]; save(); },
    async invite(to) {
      await tick0();
      if (db.invites[to]) throw familyErr(`${to} already has an invite waiting.`);
      const h = db.households[current];
      if (h.memberEmails.includes(to)) throw familyErr(`${to} is already in this family.`);
      db.invites[to] = { householdId: current, householdName: h.name, invitedBy: user.name, at: Date.now() };
      h.pendingInvites[keyOf(to)] = { email: to, at: Date.now() }; save();
    },
    async cancelInvite(to) { delete db.invites[to]; delete db.households[current].pendingInvites[keyOf(to)]; save(); },
    async removeMember(who) {
      const h = db.households[current];
      h.memberEmails = h.memberEmails.filter((e) => e !== who); delete h.members[keyOf(who)];
      const id = current;
      if (!h.memberEmails.length) delete db.households[id];
      save();
    },
    async isAdmin() { return isAdminUser; },
    async admin() {
      await tick0();
      return {
        codes: Object.entries(db.codes).map(([code, c]) => ({ code, ...c })).sort((a, b) => b.createdAt - a.createdAt),
        starter: db.starter && { mealCount: db.starter.mealCount, ingCount: db.starter.ingCount, updatedAt: db.starter.updatedAt },
        families: Object.entries(db.households).map(([id, h]) => ({ id, name: h.name, count: h.memberEmails.length })),
      };
    },
    async newCode() { const code = makeCode(); db.codes[code] = { usedBy: null, createdAt: Date.now() }; save(); return code; },
    async deleteCode(code) { delete db.codes[code]; save(); },
    async publishStarter(d) { db.starter = starterFrom(d); save(); },
    open(id) { current = id; },
    close() { current = null; },
    start(fn, onErr) { cb = fn; errCb = onErr; setTimeout(emit, 0); return () => { cb = null; }; },
    update(changes) { const h = db.households[current]; for (const [p, v] of Object.entries(changes)) setPath(h, p, v); save(); },
    signOut() { location.search = ''; },
  };
}

async function firebaseStore() {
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
  let ref = null;
  const H = (id) => fs.doc(db, 'households', id);
  const D = (...p) => fs.doc(db, ...p);
  const meNow = () => {
    const u = auth.currentUser; if (!u) return null;
    const email = (u.email || '').toLowerCase();
    return { uid: u.uid, email, name: u.displayName || email.split('@')[0], verified: u.emailVerified };
  };
  const toFs = (changes) => {
    const u = {};
    for (const [p, v] of Object.entries(changes)) u[p] = v === DEL ? fs.deleteField() : v;
    return u;
  };
  return {
    kind: 'firebase',
    auth,
    me: meNow,
    onAuth: (fn) => fa.onAuthStateChanged(auth, fn),
    signIn: (e, p) => fa.signInWithEmailAndPassword(auth, e, p),
    signUp: async (e, p) => { const c = await fa.createUserWithEmailAndPassword(auth, e, p); await fa.sendEmailVerification(c.user).catch(() => {}); },
    reset: (e) => fa.sendPasswordResetEmail(auth, e),
    sendVerification: () => fa.sendEmailVerification(auth.currentUser),
    async reloadUser() { await auth.currentUser.reload(); await auth.currentUser.getIdToken(true); return meNow(); },
    async google() {
      const provider = new fa.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      // Popup only: the redirect flow breaks on iPhones when the app isn't hosted on Firebase's own domain
      await fa.signInWithPopup(auth, provider);
    },
    signOut: () => fa.signOut(auth),

    /** Which family is this person in? Cached id first (works offline), then ask the server. */
    async findFamily() {
      const me = meNow();
      const cached = ls.get(`mp.hid:${me.uid}`);
      if (cached) return cached;   // the snapshot listener notices if they've since been removed
      try {
        const res = await fs.getDocs(fs.query(fs.collection(db, 'households'), fs.where('memberEmails', 'array-contains', me.email), fs.limit(1)));
        if (!res.empty) return res.docs[0].id;
      } catch (e) { if (e.code !== 'permission-denied') throw e; }
      // One-off: the original plan from before family spaces. Its owners add themselves to it.
      try {
        const legacy = await fs.getDoc(H('home'));
        if (legacy.exists()) {
          await fs.updateDoc(H('home'), {
            name: legacy.data().name || 'The Parslows',
            memberEmails: fs.arrayUnion(me.email),
            [`members.${keyOf(me.email)}`]: { name: me.name, email: me.email },
          });
          return 'home';
        }
      } catch { /* not one of its owners */ }
      return null;
    },
    async getInvite() {
      const snap = await fs.getDoc(D('invites', meNow().email));
      return snap.exists() ? snap.data() : null;
    },
    async starterInfo() {
      const s = await fs.getDoc(D('starter', 'current'));
      return s.exists() ? { mealCount: s.data().mealCount, ingCount: s.data().ingCount, updatedAt: s.data().updatedAt } : null;
    },
    async createFamily({ name, code, starter }) {
      const me = meNow();
      const newRef = fs.doc(fs.collection(db, 'households'));
      let st = null;
      if (starter) { const s = await fs.getDoc(D('starter', 'current')); st = s.exists() ? s.data() : null; }
      const data = { ...newFamilyData(name, me, st), createdWithCode: code || '' };
      if (!code) { await fs.setDoc(newRef, data); return newRef.id; }   // admin only
      const codeRef = D('inviteCodes', code);
      await fs.runTransaction(db, async (tx) => {
        const c = await tx.get(codeRef).catch(() => null);
        if (!c || !c.exists()) throw familyErr('That invite code isn’t right. Check it with Will.');
        if (c.data().usedBy) throw familyErr('That invite code has already been used.');
        tx.set(newRef, data);
        tx.update(codeRef, { usedBy: newRef.id, usedByName: name, usedAt: Date.now() });
      });
      return newRef.id;
    },
    async joinFamily(inv) {
      const me = meNow();
      const batch = fs.writeBatch(db);
      batch.update(H(inv.householdId), {
        memberEmails: fs.arrayUnion(me.email),
        [`members.${keyOf(me.email)}`]: { name: me.name, email: me.email },
        [`pendingInvites.${keyOf(me.email)}`]: fs.deleteField(),
      });
      batch.delete(D('invites', me.email));
      await batch.commit();
      return inv.householdId;
    },
    declineInvite: () => fs.deleteDoc(D('invites', meNow().email)),
    async invite(to) {
      if (S.memberEmails.includes(to)) throw familyErr(`${to} is already in this family.`);
      try {
        await fs.setDoc(D('invites', to), { householdId: ref.id, householdName: S.name || 'our family', invitedBy: meNow().name, at: Date.now() });
      } catch (e) {
        throw familyErr(e.code === 'permission-denied' ? `${to} already has an invite waiting from another family.` : `Couldn't send the invite: ${e.code || e.message}`);
      }
      await fs.updateDoc(ref, { [`pendingInvites.${keyOf(to)}`]: { email: to, at: Date.now() } });
    },
    async cancelInvite(to) {
      await fs.deleteDoc(D('invites', to)).catch(() => {});
      await fs.updateDoc(ref, { [`pendingInvites.${keyOf(to)}`]: fs.deleteField() });
    },
    async removeMember(who) {
      if (S.memberEmails.length === 1 && S.memberEmails[0] === who) return fs.deleteDoc(ref);   // last one out
      await fs.updateDoc(ref, { memberEmails: fs.arrayRemove(who), [`members.${keyOf(who)}`]: fs.deleteField() });
    },
    async isAdmin() { try { await fs.getDoc(D('admin', 'check')); return true; } catch { return false; } },
    async admin() {
      const [codes, st, fams] = await Promise.all([
        fs.getDocs(fs.collection(db, 'inviteCodes')),
        fs.getDoc(D('starter', 'current')),
        fs.getDocs(fs.collection(db, 'households')),
      ]);
      return {
        codes: codes.docs.map((d) => ({ code: d.id, ...d.data() })).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)),
        starter: st.exists() ? { mealCount: st.data().mealCount, ingCount: st.data().ingCount, updatedAt: st.data().updatedAt } : null,
        families: fams.docs.map((d) => ({ id: d.id, name: d.data().name || d.id, count: (d.data().memberEmails || []).length })),
      };
    },
    async newCode() { const code = makeCode(); await fs.setDoc(D('inviteCodes', code), { usedBy: null, createdAt: Date.now() }); return code; },
    deleteCode: (code) => fs.deleteDoc(D('inviteCodes', code)),
    publishStarter: (d) => fs.setDoc(D('starter', 'current'), starterFrom(d)),

    open(id) { ref = H(id); },
    close() { ref = null; },
    start(fn, onErr) {
      return fs.onSnapshot(ref, { includeMetadataChanges: true }, (snap) => {
        fn(snap.exists() ? snap.data() : null, { exists: snap.exists(), fromCache: snap.metadata.fromCache, pending: snap.metadata.hasPendingWrites });
      }, onErr);
    },
    // Not awaited: when offline, Firestore applies the change locally at once and queues it.
    update(changes) {
      fs.updateDoc(ref, toFs(changes)).then(() => { if (saveError) { saveError = null; render(); } }).catch((e) => {
        console.error('Save failed', e);
        saveError = e.code || e.message; render();
      });
    },
  };
}

function emptyData() {
  return {
    ingredients: {}, meals: {}, weeks: { 1: { days: {}, daily: {} } },
    aisles: ['Fruit & Veg', 'Meat', 'Fish', 'Dairy', 'Carbs', 'Sauces', 'Breakfast', 'Other'],
    shop: { week: '1', stock: {}, got: {}, extras: {} },
  };
}

/* ---------------- derived data ---------------- */
function normalize(d) {
  d.ingredients ||= {}; d.meals ||= {}; d.weeks ||= {}; d.aisles ||= ['Other'];
  d.shop ||= {}; d.shop.stock ||= {}; d.shop.got ||= {}; d.shop.extras ||= {};
  if (!Object.keys(d.weeks).length) d.weeks['1'] = { days: {}, daily: {} };
  for (const w of Object.values(d.weeks)) { w.days ||= {}; w.daily ||= {}; w.once ||= {}; }
  for (const m of Object.values(d.meals)) m.ings ||= {};
  if (!d.weeks[d.shop.week]) d.shop.week = weekIds(d)[0];
  return d;
}
const weekIds = (d = S) => Object.keys(d.weeks).sort((a, b) => Number(a) - Number(b));
const mealList = () => Object.entries(S.meals).map(([id, m]) => ({ id, ...m })).sort(byName);
const aisleOrder = () => {
  const order = [...S.aisles];
  for (const i of Object.values(S.ingredients)) if (!order.includes(i.aisle || 'Other')) order.push(i.aisle || 'Other');
  for (const x of Object.values(S.shop.extras)) if (!order.includes(x.aisle || 'Other')) order.push(x.aisle || 'Other');
  return order;
};
const FULL_DAY = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' };
/** Meal actually planned for a day: a "just this time" change (weeks.N.once) overrides the regular plan (weeks.N.days) */
function dayMeal(w, d) { const wk = S.weeks[w]; return wk && d in wk.once ? wk.once[d] : wk?.days[d] || ''; }
const mealName = (id) => (id && S.meals[id]?.name) || 'nothing planned';
function weekMealIds(w) {
  const wk = S.weeks[w]; if (!wk) return [];
  // Fixed order (Mon→Sun, then every-day meals A–Z): Firestore doesn't keep map keys in a stable order
  const daily = Object.keys(wk.daily).sort((a, b) => (S.meals[a]?.name || '').localeCompare(S.meals[b]?.name || ''));
  return [...DAYS.map((d) => dayMeal(w, d)).filter(Boolean), ...daily].filter((id) => S.meals[id]);
}
function weeksUsing(mealId) {
  return weekIds().filter((w) => weekMealIds(w).includes(mealId));
}
/** Map ingredientId -> Set of meal names that need it, for a week */
function neededFor(w) {
  const map = new Map();
  for (const mid of weekMealIds(w)) {
    for (const iid of Object.keys(S.meals[mid].ings)) {
      if (!S.ingredients[iid]) continue;
      if (!map.has(iid)) map.set(iid, new Set());
      map.get(iid).add(S.meals[mid].name);
    }
  }
  return map;
}
function shoppingItems() {
  const items = [];
  for (const [iid, meals] of neededFor(S.shop.week)) {
    if (S.shop.stock[iid]) continue;
    const i = S.ingredients[iid];
    items.push({ id: iid, name: i.name, aisle: i.aisle || 'Other', sub: [...meals].join(', ') });
  }
  for (const [xid, x] of Object.entries(S.shop.extras)) items.push({ id: xid, name: x.name, aisle: x.aisle || 'Other', extra: true });
  return items;
}
function groupByAisle(items) {
  const groups = new Map(aisleOrder().map((a) => [a, []]));
  for (const it of items) groups.get(it.aisle)?.push(it) ?? groups.set(it.aisle, [it]);
  for (const list of groups.values()) list.sort(byName);
  return [...groups].filter(([, list]) => list.length);
}

/* ---------------- render ---------------- */
function syncBadge() {
  if (store?.kind === 'demo') return '<span class="sync demo">Demo · this phone only</span>';
  if (saveError) return `<span class="sync error" title="${esc(saveError)}">Not saved: ${esc(saveError.replace('permission-denied', 'no permission'))}</span>`;
  if (!navigator.onLine) return '<span class="sync offline">Offline · saved on phone</span>';
  if (meta.pending) return '<span class="sync pending">Syncing…</span>';
  if (meta.fromCache) return '<span class="sync offline">Saved on phone</span>';
  return '<span class="sync">Synced ✓</span>';
}
const header = (title, sub) => `<header class="top"><div><h1>${title}</h1>${sub ? `<p>${sub}</p>` : ''}</div>${syncBadge()}</header>`;

function render() {
  // Keep focus, typed text and caret across re-renders (e.g. when the other phone syncs a change)
  const a = document.activeElement;
  const keep = a && a.id && app.contains(a) && a.matches('input') ? { id: a.id, value: a.value, s: a.selectionStart, e: a.selectionEnd } : null;
  const sheetScroll = app.querySelector('.sheet')?.scrollTop;

  if (onboarding) { app.innerHTML = renderOnboarding(); tabbar.hidden = true; return; }
  if (!S) { app.innerHTML = renderNoData(); tabbar.hidden = true; return; }
  const views = { plan: renderPlan, meals: renderMeals, stock: renderStock, shop: renderShop };
  app.innerHTML = (views[ui.tab] || renderPlan)() + renderModal();
  tabbar.hidden = false;
  tabbar.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === ui.tab));
  const left = shoppingItems().filter((i) => !S.shop.got[i.id]).length;
  const badge = document.getElementById('shop-badge');
  badge.hidden = !left; badge.textContent = left;

  if (keep) {
    const el = document.getElementById(keep.id);
    if (el) { if (!['ing-search', 'meal-search'].includes(keep.id)) el.value = keep.value; el.focus({ preventScroll: true }); try { el.setSelectionRange(keep.s, keep.e); } catch {} }
  }
  const sheet = app.querySelector('.sheet');
  if (sheet && sheetScroll != null) sheet.scrollTop = sheetScroll;
}

function renderNoData() {
  return `<div class="splash"><div class="spinner"></div><p><b>Connecting…</b><br>The first time on a phone it needs signal to download your plan.<br>After that it works offline.</p></div>`;
}

/* ---- Family onboarding (signed in, not in a family yet) ---- */
const logoImg = '<img class="logo" src="icons/icon-192.png" alt="" style="width:56px;height:56px;border-radius:14px;display:block">';
function renderOnboarding() {
  const o = onboarding;
  const signedInAs = `<p class="lead">Signed in as ${esc(me?.email)}</p>`;
  const signOut = '<button class="btn ghost" data-action="sign-out-now">Sign out</button>';
  if (o.screen === 'loading') return '<div class="splash"><div class="spinner"></div><p>Finding your family space…</p></div>';
  if (o.screen === 'error') {
    return `<div class="onb">${logoImg}<h1>Can't reach the app</h1>
      <p class="lead">${navigator.onLine ? `Something went wrong (${esc(o.msg)}).` : 'Your phone is offline. The first time you sign in, it needs signal to find your family space.'}</p>
      <button class="btn primary" data-action="retry-family">Try again</button>${signOut}</div>`;
  }
  if (o.screen === 'verify') {
    return `<div class="onb">${logoImg}<h1>Check your email</h1>
      <p class="lead">We've sent a link to <b>${esc(me?.email)}</b>. Tap it to confirm it's your address, then come back here.</p>
      <button class="btn primary" data-action="verified">I've confirmed it</button>
      <button class="btn secondary" data-action="resend-verify">Send the email again</button>${signOut}</div>`;
  }
  if (o.screen === 'invited') {
    const inv = o.invite;
    return `<div class="onb">${logoImg}<h1>You're invited</h1>${signedInAs}
      <div class="card pad">
        <p class="note" style="padding:0">${esc(inv.invitedBy || 'Someone')} added you to</p>
        <p class="famname">${esc(inv.householdName)}</p>
        <p class="lead" style="margin:0">You'll share the same meals, plan and shopping list.</p>
        <button class="btn primary" data-action="join-family" ${o.busy ? 'disabled' : ''}>${o.busy ? 'Joining…' : `Join ${esc(inv.householdName)}`}</button>
        ${o.error ? `<p class="formerr">${esc(o.error)}</p>` : ''}
      </div>
      <button class="btn ghost" data-action="decline-invite">Not for me, decline</button>${signOut}</div>`;
  }
  if (o.screen === 'create') {
    const st = o.starter;
    const radio = (id, title, desc, on) => `<label class="choice ${on ? 'on' : ''}" for="start-${id}"><input type="radio" name="start" id="start-${id}" value="${id}" ${on ? 'checked' : ''}><span><b>${title}</b><span>${desc}</span></span></label>`;
    return `<form class="onb" data-action="create-family">
      <button type="button" class="back" data-action="onb-welcome">‹ Back</button>
      <h1>Create your family space</h1>
      <label class="fl" for="fam-new-name">Family name</label>
      <input class="search" id="fam-new-name" name="name" placeholder="e.g. The Smiths" autocomplete="off" value="${esc(o.name || '')}" required>
      ${isAdminUser ? '' : `<label class="fl" for="fam-code">Invite code</label>
      <input class="search code" id="fam-code" name="code" placeholder="e.g. PLUM-7K2Q9" autocomplete="off" autocapitalize="characters" value="${esc(o.code || '')}" required>
      <p class="note">Will gives you this. Each code works once.</p>`}
      ${st ? `<p class="fl">Start with</p>
      ${radio('starter', 'Starter meals', `${st.mealCount} meals and ${st.ingCount} ingredients from Will &amp; Tessa’s planner. Edit or delete any of them.`, o.start !== 'blank')}
      ${radio('blank', 'A blank space', 'Add your own meals and ingredients from scratch.', o.start === 'blank')}` : ''}
      <p class="note">Your weekly plan, stock check and shopping list start empty either way.</p>
      ${o.error ? `<p class="formerr">${esc(o.error)}</p>` : ''}
      <button class="btn primary" ${o.busy ? 'disabled' : ''}>${o.busy ? 'Creating…' : 'Create family space'}</button>
    </form>`;
  }
  // welcome
  return `<div class="onb">${logoImg}<h1>Welcome to Meal Planner</h1>${signedInAs}
    <div class="card pad"><h2>Start a family space</h2>
      <p class="lead" style="margin:0">Your own meals, plan, stock check and shopping list, shared with the people you invite.${isAdminUser ? '' : ' You’ll need an invite code from Will.'}</p>
      <button class="btn primary" data-action="onb-create">Create a family space</button></div>
    <div class="card pad"><h2>Joining your partner’s space?</h2>
      <p class="lead" style="margin:0">Ask them to invite <b>${esc(me?.email)}</b> from Settings → Family, then tap below.</p>
      <button class="btn secondary" data-action="check-invite" ${o.checking ? 'disabled' : ''}>${o.checking ? 'Checking…' : 'Check for my invite'}</button>
      ${o.noInvite ? '<p class="note" style="padding:0">No invite yet for this email address.</p>' : ''}</div>
    ${signOut}</div>`;
}

/* ---- Plan ---- */
function renderPlan() {
  const weeks = weekIds();
  const w = weeks.includes(ui.planWeek) ? ui.planWeek : (ui.planWeek = S.shop.week);
  const wk = S.weeks[w];
  const meals = mealList();
  const opts = (sel) => `<option value="">— Nothing planned —</option>` +
    meals.map((m) => `<option value="${esc(m.id)}" ${m.id === sel ? 'selected' : ''}>${esc(m.name)}</option>`).join('');
  const daily = Object.keys(wk.daily).filter((id) => S.meals[id]);
  return `${header('Meal plan', `${weeks.length}-week rotation · shopping for week ${esc(S.shop.week)}`)}
    <div class="seg">
      ${weeks.map((id) => `<button class="${id === w ? 'on' : ''}" data-action="plan-week" data-week="${id}">Week ${id}${id === S.shop.week ? '<span class="dot" title="Current shop"></span>' : ''}</button>`).join('')}
      <button data-action="add-week" aria-label="Add a week">+ Week</button>
    </div>
    ${w === S.shop.week
      ? `<button class="btn primary" data-action="tab" data-tab="stock">Do the stock check for week ${w} →</button>`
      : `<button class="btn secondary" data-action="shop-week" data-week="${w}">Shop for week ${w} next</button>`}
    <div class="card">
      ${DAYS.map((d) => {
        const once = d in wk.once; const eff = dayMeal(w, d);
        return `<div class="day ${d === todayName && w === S.shop.week ? 'today' : ''}"><span class="dname">${d}</span>
        <div class="daysel"><select class="pretty ${eff ? '' : 'empty'} ${once ? 'oneoff' : ''}" data-action="set-day" data-week="${w}" data-day="${d}" aria-label="${FULL_DAY[d]}">${opts(eff)}</select>
        ${once ? `<div class="once"><span>This time only · usually ${esc(mealName(wk.days[d]))}</span><button type="button" data-action="undo-once" data-week="${w}" data-day="${d}">Undo</button></div>` : ''}</div></div>`;
      }).join('')}
    </div>
    <div class="card">
      <h3>Every day this week</h3>
      <div class="chips">
        ${daily.map((id) => `<button class="chip" data-action="rm-daily" data-week="${w}" data-id="${esc(id)}">${esc(S.meals[id].name)} <span class="x">×</span></button>`).join('')}
        <span class="chip add">+ Add<select data-action="add-daily" data-week="${w}" aria-label="Add an every-day meal"><option value="">Add</option>${meals.filter((m) => !wk.daily[m.id]).map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('')}</select></span>
      </div>
    </div>
    ${weeks.length > 1 ? `<button class="btn ghost danger" data-action="del-week" data-week="${w}">Delete week ${w}</button>` : ''}`;
}

/* ---- Meals / Ingredients / Settings ---- */
function renderMeals() {
  const tabs = [['meals', 'Meals'], ['ings', 'Ingredients'], ['settings', 'Settings']];
  const seg = `<div class="seg">${tabs.map(([k, l]) => `<button class="${ui.mealsTab === k ? 'on' : ''}" data-action="meals-tab" data-k="${k}">${l}</button>`).join('')}</div>`;
  if (ui.mealsTab === 'ings') return header('Ingredients', `${Object.keys(S.ingredients).length} ingredients`) + seg + renderIngredients();
  if (ui.mealsTab === 'settings') return header('Settings', esc(S.name || '')) + seg + renderFamily() + renderAdmin() + renderSettings();
  const meals = mealList();
  return `${header('Meals', `${meals.length} meals`)}${seg}
    <div class="addbar">
      <input type="search" id="meal-search" placeholder="Search meals or ingredients" autocomplete="off" value="${esc(ui.mealSearch)}">
      <button type="button" data-action="new-meal" style="background:var(--green)">+ New</button>
    </div>
    <div id="meal-list">${renderMealList()}</div>`;
}

function renderMealList() {
  const q = ui.mealSearch.trim().toLowerCase();
  const all = mealList();
  const rows = all.map((m) => {
    const ings = Object.keys(m.ings).filter((i) => S.ingredients[i]).map((i) => S.ingredients[i].name);
    const byIng = q && !m.name.toLowerCase().includes(q) ? ings.filter((n) => n.toLowerCase().includes(q)) : [];
    return { ...m, n: ings.length, byIng, hit: !q || m.name.toLowerCase().includes(q) || byIng.length };
  }).filter((m) => m.hit);
  const list = rows.length ? `<div class="card">${rows.map((m) => {
    const ws = weeksUsing(m.id);
    const sub = m.byIng.length ? `uses ${m.byIng.join(', ')}` : `${m.n} ingredient${m.n === 1 ? '' : 's'}${ws.length ? ` · week ${ws.join(', ')}` : ' · not planned'}`;
    return `<button class="row" data-action="open-meal" data-id="${esc(m.id)}"><span class="main"><span class="name">${esc(m.name)}</span>
      <span class="sub">${esc(sub)}</span></span><span class="chev">›</span></button>`;
  }).join('')}</div>` : '';
  if (!all.length) return '<div class="card empty">No meals yet. Tap <b style="display:inline;font-size:inherit">+ New</b> to add one.</div>';
  if (!rows.length) return `<div class="card empty"><b>No meals match “${esc(ui.mealSearch.trim())}”</b><button class="btn secondary" data-action="new-meal">Create “${esc(ui.mealSearch.trim())}” as a new meal</button></div>`;
  return list;
}

const aisleSelect = (id, sel, action, extra = '') => `<select class="pretty" id="${id}" ${action ? `data-action="${action}"` : ''} ${extra}>${aisleOrder().map((a) => `<option ${a === sel ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select>`;

function renderIngredients() {
  const items = Object.entries(S.ingredients).map(([id, i]) => ({ id, name: i.name, aisle: i.aisle || 'Other' }));
  return `<form class="card formcard" data-action="add-ing">
      <div class="line"><input class="field" id="new-ing" name="name" placeholder="New ingredient" autocomplete="off"></div>
      <div class="line">${aisleSelect('new-ing-aisle', 'Other', '', 'name="aisle"')}<button class="btn primary" style="width:auto;margin:0">Add</button></div>
    </form>
    ${groupByAisle(items).map(([aisle, list]) => `<div class="card"><h3>${esc(aisle)} <span class="count">${list.length}</span></h3>
      ${list.map((i) => `<div class="ing-row"><input class="field" id="ing-name-${esc(i.id)}" data-action="rename-ing" data-id="${esc(i.id)}" value="${esc(i.name)}" aria-label="Name">
        ${aisleSelect(`ing-aisle-${esc(i.id)}`, i.aisle, 'set-aisle', `data-id="${esc(i.id)}" aria-label="Aisle"`)}
        <button class="iconbtn" data-action="del-ing" data-id="${esc(i.id)}" aria-label="Delete ${esc(i.name)}">✕</button></div>`).join('')}
    </div>`).join('')}`;
}

function renderSettings() {
  const order = aisleOrder();
  const used = (a) => Object.values(S.ingredients).filter((i) => (i.aisle || 'Other') === a).length;
  return `<p class="sect">Aisles</p><div class="card"><h3>Aisle order</h3>
      ${order.map((a, idx) => `<div class="ing-row"><input class="field" id="aisle-${idx}" data-action="rename-aisle" data-old="${esc(a)}" value="${esc(a)}" aria-label="Aisle name">
        <span class="note">${used(a)}</span>
        <button class="iconbtn" data-action="aisle-up" data-i="${idx}" ${idx === 0 ? 'disabled' : ''} aria-label="Move up">↑</button>
        <button class="iconbtn" data-action="aisle-down" data-i="${idx}" ${idx === order.length - 1 ? 'disabled' : ''} aria-label="Move down">↓</button>
        <button class="iconbtn" data-action="del-aisle" data-i="${idx}" ${used(a) ? 'disabled' : ''} aria-label="Delete aisle">✕</button></div>`).join('')}
    </div>
    <form class="addbar" data-action="add-aisle"><input id="new-aisle" name="name" placeholder="New aisle (e.g. Frozen)" autocomplete="off"><button>Add</button></form>
    <p class="note" style="margin-bottom:16px">Put aisles in the order you walk round the shop. The shopping list follows this order. An aisle can only be deleted once no ingredients use it.</p>
    <p class="sect">Account</p>
    <button class="btn secondary" data-action="backup">Download a backup</button>
    <p class="note">Signed in as ${esc(me?.email)}${store.kind === 'demo' ? ' (demo: saved in this browser only)' : ''}</p>
    <button class="btn ghost" data-action="sign-out">Sign out</button>`;
}

function renderFamily() {
  const emails = S.memberEmails || [];
  const members = emails.map((e) => ({ email: e, name: S.members?.[keyOf(e)]?.name || e.split('@')[0] }));
  const pending = Object.values(S.pendingInvites || {}).sort((a, b) => a.at - b.at);
  return `<p class="sect">Family</p>
    <div class="card pad">
      <label class="fl" for="fam-name">Family name</label>
      <input class="search" id="fam-name" data-action="rename-family" value="${esc(S.name || '')}" autocomplete="off" style="margin:0">
      <div>${members.map((m) => `<div class="member"><span class="avatar">${esc(m.name.charAt(0).toUpperCase())}</span>
        <span class="main"><b>${esc(m.name)}</b><span>${esc(m.email)}</span></span>
        ${m.email === me.email ? '<span class="note" style="padding:0">You</span>' : `<button class="linkbtn danger" data-action="remove-member" data-email="${esc(m.email)}">Remove</button>`}</div>`).join('')}</div>
    </div>
    <form class="card pad" data-action="invite">
      <label class="fl" for="invite-email">Invite someone</label>
      <div class="addbar" style="margin:0"><input type="email" id="invite-email" name="email" placeholder="Their Gmail address" autocomplete="off" autocapitalize="none" required><button style="background:var(--green)">Invite</button></div>
      ${pending.map((p) => `<div class="pending"><span>${esc(p.email)} · invited, not joined yet</span><button type="button" class="linkbtn" data-action="cancel-invite" data-email="${esc(p.email)}">Cancel</button></div>`).join('')}
      <p class="note" style="padding:0">They sign in with Google using that address and join with one tap.</p>
    </form>
    <button class="btn ghost danger" data-action="leave-family">Leave this family</button>`;
}

function renderAdmin() {
  if (!isAdminUser) return '';
  const a = adminData;
  if (!a) return '<p class="sect">Admin · only you can see this</p><div class="card empty">Loading…</div>';
  const fmt = (t) => t ? new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '';
  return `<p class="sect">Admin · only you can see this</p>
    <div class="card pad"><h2>Invite codes for new families</h2>
      ${a.codes.length ? a.codes.map((c) => `<div class="coderow ${c.usedBy ? 'used' : ''}"><b>${esc(c.code)}</b>
        <span>${c.usedBy ? `Used by ${esc(c.usedByName || 'a family')}` : 'Not used yet'}</span>
        ${c.usedBy ? '' : `<button class="linkbtn" data-action="copy-code" data-code="${esc(c.code)}">Copy</button><button class="linkbtn danger" data-action="del-code" data-code="${esc(c.code)}" aria-label="Delete code ${esc(c.code)}">✕</button>`}</div>`).join('') : '<p class="note" style="padding:0">No codes yet.</p>'}
      <button class="btn secondary" data-action="new-code" style="margin:0">New invite code</button></div>
    <div class="card pad"><h2>Starter meals</h2>
      <p class="lead" style="margin:0">New families can start with a copy of your meals and ingredients. They never see your plan or shopping list.</p>
      <p class="note" style="padding:0">${a.starter ? `Last updated ${fmt(a.starter.updatedAt)} · ${a.starter.mealCount} meals · ${a.starter.ingCount} ingredients` : 'Not shared yet: new families can only start blank.'}</p>
      <button class="btn primary" data-action="publish-starter" style="margin:0">${a.starter ? 'Update starter set from my meals' : 'Share my meals as the starter set'}</button></div>
    <div class="card pad"><h2>Family spaces</h2>
      <p class="lead" style="margin:0">${a.families.map((f) => `${esc(f.name)}${f.id === hid ? ' (you)' : ''} · ${f.count} member${f.count === 1 ? '' : 's'}`).join('<br>')}</p></div>`;
}

/* ---- Stock check ---- */
function renderStock() {
  const w = S.shop.week;
  const need = neededFor(w);
  const items = [...need].map(([id, meals]) => ({ id, name: S.ingredients[id].name, aisle: S.ingredients[id].aisle || 'Other', sub: [...meals].join(', ') }));
  const have = items.filter((i) => S.shop.stock[i.id]).length;
  const toBuy = shoppingItems().length;
  const weekSel = `<div class="seg">${weekIds().map((id) => `<button class="${id === w ? 'on' : ''}" data-action="shop-week" data-week="${id}">Week ${id}</button>`).join('')}</div>`;
  if (!items.length) {
    return header('Stock check', `Week ${w}`) + weekSel + `<div class="card empty"><b>Nothing planned for week ${w}</b>Add some meals to the plan first.<button class="btn primary" data-action="tab" data-tab="plan">Go to the plan</button></div>`;
  }
  return `${header('Stock check', `Week ${w} · tap anything you've already got`)}
    ${weekSel}
    <div class="stat"><div class="need"><b>${items.length - have}</b><span>to buy</span></div><div class="have"><b>${have}</b><span>in the cupboard</span></div></div>
    ${groupByAisle(items).map(([aisle, list]) => `<div class="card"><h3>${esc(aisle)}</h3>
      ${list.map((i) => { const h = !!S.shop.stock[i.id]; return `<button class="row ${h ? 'have' : ''}" data-action="toggle-stock" data-id="${esc(i.id)}" aria-pressed="${h}">
        <span class="main"><span class="name">${esc(i.name)}</span><span class="sub">${esc(i.sub)}</span></span><span class="pill">${h ? (S.shop.stock[i.id] === 'bought' ? 'Bought' : 'Got it') : 'Need'}</span></button>`; }).join('')}
    </div>`).join('')}
    <button class="btn primary" data-action="tab" data-tab="shop">See shopping list (${toBuy}) →</button>
    ${have ? '<button class="btn ghost" data-action="reset-stock">Reset stock check</button>' : ''}`;
}

/* ---- Shopping list ---- */
function renderShop() {
  const items = shoppingItems();
  const got = items.filter((i) => S.shop.got[i.id]).length;
  const pct = items.length ? Math.round((got / items.length) * 100) : 0;
  const visible = ui.hideGot ? items.filter((i) => !S.shop.got[i.id]) : items;
  const names = Object.values(S.ingredients).map((i) => i.name).sort();
  const list = items.length && got === items.length
    ? `<div class="card done-banner"><b>All done 🎉</b><span class="note">Everything's in the trolley. Tap “Done shopping” below.</span></div>`
    : groupByAisle(visible).map(([aisle, list]) => {
        const left = list.filter((i) => !S.shop.got[i.id]).length;
        return `<div class="card"><h3>${esc(aisle)} <span class="count">${left ? `${left} left` : 'done'}</span></h3>
        ${list.map((i) => { const g = !!S.shop.got[i.id]; return `<div class="row item ${g ? 'got' : ''}" data-action="toggle-got" data-id="${esc(i.id)}" role="checkbox" aria-checked="${g}" tabindex="0">
          <span class="tick">${tick}</span><span class="main"><span class="name">${esc(i.name)}${i.extra ? '<span class="extra-tag">extra</span>' : ''}</span>${i.sub ? `<span class="sub">${esc(i.sub)}</span>` : ''}</span>
          ${i.extra ? `<button class="rm" data-action="rm-extra" data-id="${esc(i.id)}" aria-label="Remove ${esc(i.name)}">×</button>` : ''}</div>`; }).join('')}
      </div>`; }).join('');
  return `${header('Shopping list', `Week ${esc(S.shop.week)} · ${items.length} item${items.length === 1 ? '' : 's'}`)}
    <form class="addbar" data-action="add-extra"><input id="new-extra" name="name" list="ing-names" placeholder="Add something else…" autocomplete="off" enterkeyhint="done"><button>Add</button></form>
    <datalist id="ing-names">${names.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
    ${items.length ? `<div class="progress"><i style="width:${pct}%"></i></div>
      <div class="progress-label"><span>${got} of ${items.length} in the trolley</span><button data-action="hide-got">${ui.hideGot ? 'Show ticked' : 'Hide ticked'}</button></div>` : ''}
    ${items.length ? list : `<div class="card empty"><b>Nothing to buy</b>Do the stock check, or add extras above.<button class="btn secondary" data-action="tab" data-tab="stock">Go to stock check</button></div>`}
    ${got ? `<button class="btn primary" data-action="shop-done">Done shopping · ${got} bought</button>
      <p class="note" style="margin:-4px 4px 14px">Ticked items count as in stock, so they won't be on the list next time you shop this week.</p>` : ''}
    ${items.length || Object.keys(S.shop.stock).length ? '<button class="btn secondary" data-action="finish">Start next week…</button>' : ''}`;
}

/* ---- Bottom sheets ---- */
function renderModal() {
  const m = ui.modal; if (!m) { renderModal.last = null; return ''; }
  let body = '';
  if (m.type === 'meal') {
    const meal = S.meals[m.id]; if (!meal) { ui.modal = null; return ''; }
    const sel = Object.keys(meal.ings).filter((i) => S.ingredients[i]).map((id) => ({ id, ...S.ingredients[id] })).sort(byName);
    body = `<div class="sheet-head"><input class="title-input" id="meal-name" data-action="rename-meal" data-id="${esc(m.id)}" value="${esc(meal.name)}" aria-label="Meal name"><button class="done" data-action="close-modal">Done</button></div>
      <div class="chips" style="padding:0 0 12px">${sel.length ? sel.map((i) => `<button class="chip" data-action="toggle-meal-ing" data-id="${esc(i.id)}">${esc(i.name)} <span class="x">×</span></button>`).join('') : '<span class="note">No ingredients yet. Tick some below.</span>'}</div>
      <input type="search" class="search" id="ing-search" placeholder="Find or add an ingredient" autocomplete="off" value="${esc(ui.search)}">
      <div id="ing-picker">${renderPicker(m.id)}</div>
      <button class="btn ghost danger" data-action="del-meal" data-id="${esc(m.id)}">Delete this meal</button>`;
  } else if (m.type === 'day-change') {
    const usual = S.weeks[m.w]?.days[m.d] || '';
    body = `<h2>${FULL_DAY[m.d]}, week ${esc(m.w)}</h2>
      <p class="lead">${esc(mealName(dayMeal(m.w, m.d)))} → <b style="color:var(--ink)">${esc(mealName(m.to))}</b></p>
      <button class="btn primary" data-action="day-once">Just this time</button>
      <p class="note" style="margin:-4px 4px 14px">Goes back to ${esc(mealName(usual))} after you finish the week ${esc(m.w)} shop.</p>
      <button class="btn secondary" data-action="day-always">Every time week ${esc(m.w)} comes round</button>
      <button class="btn ghost" data-action="close-modal">Cancel</button>`;
  } else if (m.type === 'new-meal') {
    body = `<form data-action="add-meal"><h2>New meal</h2>
      <input class="search" id="new-meal-name" name="name" placeholder="Meal name, e.g. Lasagne" autocomplete="off" value="${esc(m.name || '')}" enterkeyhint="done">
      <button class="btn primary">Create and add ingredients</button>
      <button type="button" class="btn ghost" data-action="close-modal">Cancel</button></form>`;
  } else if (m.type === 'confirm') {
    body = `<h2>${esc(m.title)}</h2><p class="lead">${esc(m.text)}</p>
      <button class="btn primary ${m.danger ? 'danger-bg' : ''}" data-action="confirm-ok" ${m.danger ? 'style="background:var(--tomato)"' : ''}>${esc(m.ok)}</button>
      <button class="btn ghost" data-action="close-modal">Cancel</button>`;
  } else if (m.type === 'finish') {
    const weeks = weekIds(); const next = weeks[(weeks.indexOf(S.shop.week) + 1) % weeks.length];
    body = `<h2>Start next week?</h2><p class="lead">This clears the ticks, the stock check, any extras and this week's one-off meal changes, ready for the next week.</p>
      <label class="day" style="border:0;padding:0 0 16px"><span class="note" style="flex:none">Next shop is for</span>
      <select class="pretty" id="next-week">${weeks.map((w) => `<option value="${w}" ${w === next ? 'selected' : ''}>Week ${w}</option>`).join('')}</select></label>
      <button class="btn primary" data-action="finish-ok">Start next week</button>
      <button class="btn ghost" data-action="close-modal">Not yet</button>`;
  }
  const fresh = renderModal.last !== m; renderModal.last = m;   // animate only when first opened
  return `<div class="sheet-back ${fresh ? 'anim' : ''}" data-action="close-modal"></div><div class="sheet ${fresh ? 'anim' : ''} ${m.type === 'meal' ? 'tall' : ''}" role="dialog" aria-modal="true"><div class="grab"></div>${body}</div>`;
}

function renderPicker(mealId) {
  const meal = S.meals[mealId];
  const q = ui.search.trim().toLowerCase();
  const all = Object.entries(S.ingredients).map(([id, i]) => ({ id, name: i.name, aisle: i.aisle || 'Other' }));
  const hits = q ? all.filter((i) => i.name.toLowerCase().includes(q)) : all;
  const exact = all.some((i) => i.name.toLowerCase() === q);
  const add = q && !exact ? `<p class="note" style="margin:4px 4px 6px">${hits.length ? 'Not what you meant?' : 'Not on your list yet.'}</p><div class="card newing"><span class="main" style="flex:1;min-width:0"><b>New: “${esc(ui.search.trim())}”</b></span>
      ${aisleSelect('new-meal-ing-aisle', 'Other', '', 'style="flex:0 0 120px"')}<button data-action="add-ing-to-meal" data-id="${esc(mealId)}">Add</button></div>` : '';
  return groupByAisle(hits).map(([aisle, list]) => `<div class="card"><h3>${esc(aisle)}</h3>
    ${list.map((i) => { const on = !!meal.ings[i.id]; return `<button class="row pick ${on ? 'on' : ''}" data-action="toggle-meal-ing" data-id="${esc(i.id)}" aria-pressed="${on}"><span class="box">${tick}</span><span class="main"><span class="name">${esc(i.name)}</span></span></button>`; }).join('')}
  </div>`).join('') + add;
}

function renderSignIn(msg = '', mode = 'in') {
  tabbar.hidden = true;
  app.innerHTML = `<form class="signin" data-action="${mode === 'up' ? 'sign-up' : 'sign-in'}">
    <img class="logo" src="icons/icon-192.png" alt="">
    <h1>Meal Planner</h1>
    <p>${mode === 'up' ? 'Create your account. Use the email address listed in the setup.' : 'Sign in once on each phone. It stays signed in, even offline.'}</p>
    ${mode === 'in' ? `<button type="button" class="btn primary" data-action="google"><svg width="20" height="20" viewBox="0 0 48 48" style="background:#fff;border-radius:50%;padding:2px"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.1C12.5 13.6 17.8 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-17.1z"/><path fill="#FBBC05" d="M10.6 28.6A14.6 14.6 0 0 1 9.5 24c0-1.6.3-3.2.8-4.6l-7.9-6.1A24 24 0 0 0 0 24c0 3.9.9 7.5 2.7 10.7l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.8 2.3-8.5 2.3-6.2 0-11.5-4.1-13.4-9.8l-7.9 6.1C6.6 42.6 14.6 48 24 48z"/></svg>Continue with Google</button>
    <p class="note" style="margin:6px 0 14px">or use email and password</p>` : ''}
    <input type="email" name="email" placeholder="Email" autocomplete="username" required>
    <input type="password" name="password" placeholder="Password" autocomplete="${mode === 'up' ? 'new-password' : 'current-password'}" minlength="6" required>
    <div class="err">${esc(msg)}</div>
    <button class="btn primary">${mode === 'up' ? 'Create account' : 'Sign in'}</button>
    <button type="button" class="btn ghost" data-action="${mode === 'up' ? 'show-sign-in' : 'show-sign-up'}">${mode === 'up' ? 'I already have an account' : 'First time? Create an account'}</button>
    ${mode === 'in' ? '<button type="button" class="btn ghost" data-action="forgot">Forgot password</button>' : ''}
  </form>`;
}

/* ---------------- actions ---------------- */
function openConfirm(title, text, ok, fn, danger = true) { ui.modal = { type: 'confirm', title, text, ok, danger }; confirmFn = fn; render(); }
function closeModal() { ui.modal = null; ui.search = ''; confirmFn = null; render(); }
function addIngredient(name, aisle) {
  const existing = Object.entries(S.ingredients).find(([, i]) => i.name.toLowerCase() === name.toLowerCase());
  if (existing) return existing[0];
  const id = uniqueId(slug(name), S.ingredients);
  update({ [`ingredients.${id}`]: { name, aisle: aisle || 'Other' } });
  return id;
}

const click = {
  tab(el) { ui.tab = el.dataset.tab; ls.set('mp.tab', ui.tab); ui.modal = null; render(); scrollTo(0, 0); if (ui.tab === 'meals' && ui.mealsTab === 'settings') loadAdmin(); },
  'plan-week'(el) { ui.planWeek = el.dataset.week; render(); },
  'add-week'() {
    const id = String(Math.max(0, ...weekIds().map(Number)) + 1);
    update({ [`weeks.${id}`]: { days: {}, daily: {} } }); ui.planWeek = id; toast(`Week ${id} added`);
  },
  'del-week'(el) {
    const w = el.dataset.week;
    openConfirm(`Delete week ${w}?`, 'Its meals are removed from the plan. The meals themselves are kept.', 'Delete week', () => {
      const ch = { [`weeks.${w}`]: DEL };
      if (S.shop.week === w) ch['shop.week'] = weekIds().find((x) => x !== w);
      ui.planWeek = null; update(ch);
    });
  },
  'rm-daily'(el) { update({ [`weeks.${el.dataset.week}.daily.${el.dataset.id}`]: DEL }); },
  'shop-week'(el) {
    if (el.dataset.week === S.shop.week) return;
    const w = el.dataset.week;
    const go = () => { update({ 'shop.week': w, 'shop.stock': {}, 'shop.got': {} }); ui.planWeek = w; toast(`Shopping for week ${w}`); };
    if (Object.keys(S.shop.stock).length || Object.keys(S.shop.got).length) {
      openConfirm(`Switch to week ${w}?`, 'This clears the current stock check and ticks. Extras you added are kept.', 'Switch week', go, false);
    } else go();
  },
  'meals-tab'(el) { ui.mealsTab = el.dataset.k; render(); if (ui.mealsTab === 'settings') loadAdmin(); },
  'new-meal'() {
    const q = ui.mealSearch.trim();
    const matches = q && mealList().some((m) => m.name.toLowerCase().includes(q.toLowerCase()));
    ui.modal = { type: 'new-meal', name: matches ? '' : q.charAt(0).toUpperCase() + q.slice(1) }; render();
    const input = document.getElementById('new-meal-name');   // focus inside the tap so the iPhone keyboard opens
    input?.focus(); input?.setSelectionRange(input.value.length, input.value.length);
  },
  'open-meal'(el) { ui.modal = { type: 'meal', id: el.dataset.id }; ui.search = ''; render(); },
  'close-modal'() { closeModal(); },
  'day-once'() {
    const { w, d, to } = ui.modal; closeModal();
    update({ [`weeks.${w}.once.${d}`]: to });
    toast(`${FULL_DAY[d]}: ${mealName(to)}, just this time`);
  },
  'day-always'() {
    const { w, d, to } = ui.modal; closeModal();
    update({ [`weeks.${w}.days.${d}`]: to || DEL, [`weeks.${w}.once.${d}`]: DEL });
    toast(`Week ${w} plan updated`);
  },
  'undo-once'(el) { update({ [`weeks.${el.dataset.week}.once.${el.dataset.day}`]: DEL }); },
  'confirm-ok'() { const fn = confirmFn; closeModal(); fn && fn(); },
  'toggle-meal-ing'(el) {
    const mid = ui.modal?.id; if (!mid) return;
    const on = !!S.meals[mid].ings[el.dataset.id];
    const fromSearch = !!ui.search && el.closest('#ing-picker');
    if (fromSearch) ui.search = '';
    update({ [`meals.${mid}.ings.${el.dataset.id}`]: on ? DEL : true });
    if (fromSearch) { render(); if (!on) toast(`${S.ingredients[el.dataset.id]?.name} ticked`); }
  },
  'add-ing-to-meal'(el) {
    const name = ui.search.trim(); if (!name) return;
    const aisle = document.getElementById('new-meal-ing-aisle').value;
    const iid = addIngredient(name, aisle);
    ui.search = '';
    update({ [`meals.${el.dataset.id}.ings.${iid}`]: true });
    toast(`${name} added`);
  },
  'del-meal'(el) {
    const id = el.dataset.id; const name = S.meals[id].name;
    openConfirm(`Delete ${name}?`, 'It will also be removed from any week it is planned in.', 'Delete meal', () => {
      const ch = { [`meals.${id}`]: DEL };
      for (const w of weekIds()) {
        for (const [d, mid] of Object.entries(S.weeks[w].days)) if (mid === id) ch[`weeks.${w}.days.${d}`] = DEL;
        if (S.weeks[w].daily[id]) ch[`weeks.${w}.daily.${id}`] = DEL;
        for (const [d, mid] of Object.entries(S.weeks[w].once)) if (mid === id) ch[`weeks.${w}.once.${d}`] = DEL;
      }
      update(ch);
    });
  },
  'del-ing'(el) {
    const id = el.dataset.id; const ing = S.ingredients[id];
    const usedIn = Object.values(S.meals).filter((m) => m.ings[id]).map((m) => m.name);
    openConfirm(`Delete ${ing.name}?`, usedIn.length ? `It's used in ${usedIn.join(', ')}. It will be removed from those meals.` : 'It is not used in any meals.', 'Delete', () => {
      const ch = { [`ingredients.${id}`]: DEL };
      for (const [mid, m] of Object.entries(S.meals)) if (m.ings[id]) ch[`meals.${mid}.ings.${id}`] = DEL;
      if (S.shop.stock[id]) ch[`shop.stock.${id}`] = DEL;
      if (S.shop.got[id]) ch[`shop.got.${id}`] = DEL;
      update(ch);
    });
  },
  'aisle-up'(el) { moveAisle(+el.dataset.i, -1); },
  'aisle-down'(el) { moveAisle(+el.dataset.i, 1); },
  'del-aisle'(el) { const order = aisleOrder(); order.splice(+el.dataset.i, 1); update({ aisles: order }); },
  'toggle-stock'(el) { const id = el.dataset.id; update({ [`shop.stock.${id}`]: S.shop.stock[id] ? DEL : true }); },
  'reset-stock'() { openConfirm('Reset the stock check?', 'Everything goes back to “Need”.', 'Reset', () => update({ 'shop.stock': {} })); },
  'toggle-got'(el) {
    const id = el.dataset.id;
    navigator.vibrate?.(8);
    update({ [`shop.got.${id}`]: S.shop.got[id] ? DEL : true });
  },
  'rm-extra'(el, e) { e.stopPropagation(); update({ [`shop.extras.${el.dataset.id}`]: DEL, [`shop.got.${el.dataset.id}`]: DEL }); },
  'hide-got'() { ui.hideGot = !ui.hideGot; ls.set('mp.hideGot', ui.hideGot ? '1' : '0'); render(); },
  finish() { ui.modal = { type: 'finish' }; render(); },
  // Mid-week shop finished: bought items become "in stock" so the next shop only lists what's still needed
  'shop-done'() {
    const ch = {}; let n = 0;
    for (const id of Object.keys(S.shop.got)) {
      if (S.shop.extras[id]) ch[`shop.extras.${id}`] = DEL;
      else if (S.ingredients[id]) ch[`shop.stock.${id}`] = 'bought';
      ch[`shop.got.${id}`] = DEL; n++;
    }
    if (!n) return;
    update(ch); toast(`${n} item${n === 1 ? '' : 's'} bought · list updated`);
  },
  'finish-ok'() {
    const next = document.getElementById('next-week').value;
    closeModal();
    const done = S.shop.week;
    update({ shop: { week: next, stock: {}, got: {}, extras: {} }, [`weeks.${done}.once`]: {} });
    ui.planWeek = next; toast(`Now shopping for week ${next}`);
  },
  backup() {
    const blob = new Blob([JSON.stringify(S, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = `meal-planner-backup-${new Date().toISOString().slice(0, 10)}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  },
  'sign-out'() { openConfirm('Sign out?', 'You will need signal to sign back in.', 'Sign out', () => click['sign-out-now'](), false); },
  'show-sign-up'() { renderSignIn('', 'up'); },
  /* -- onboarding -- */
  async 'onb-create'() {
    onboarding = { screen: 'create', starter: null }; render();
    try { onboarding.starter = await store.starterInfo(); } catch { /* blank only */ }
    if (onboarding?.screen === 'create') { const keep = readCreateForm(); Object.assign(onboarding, keep); render(); }
  },
  'onb-welcome'() { onboarding = { screen: 'welcome' }; render(); },
  async 'check-invite'() {
    onboarding = { screen: 'welcome', checking: true }; render();
    try {
      const inv = await store.getInvite();
      onboarding = inv ? { screen: 'invited', invite: inv } : { screen: 'welcome', noInvite: true };
    } catch (e) { onboarding = { screen: 'welcome', noInvite: true }; }
    render();
  },
  async 'join-family'() {
    onboarding.busy = true; onboarding.error = null; render();
    try { const name = onboarding.invite.householdName; ui.tab = 'plan'; ui.mealsTab = 'meals'; openFamily(await store.joinFamily(onboarding.invite)); toast(`Welcome to ${name}!`); }
    catch (e) { onboarding.busy = false; onboarding.error = e.friendly || `Couldn't join: ${e.code || e.message}`; render(); }
  },
  'decline-invite'() {
    openConfirm('Decline this invite?', 'They can always invite you again.', 'Decline', async () => {
      await store.declineInvite().catch(() => {}); onboarding = { screen: 'welcome' }; render();
    });
  },
  'retry-family'() { resolveFamily(); },
  async verified() {
    try { me = await store.reloadUser(); } catch {}
    if (me?.verified) resolveFamily(); else toast('Not confirmed yet. Check your inbox (and spam).');
  },
  async 'resend-verify'() { try { await store.sendVerification(); toast('Email sent'); } catch (e) { toast(`Couldn't send: ${e.code || e.message}`); } },
  /* -- family settings -- */
  'remove-member'(el) {
    const who = el.dataset.email; const name = S.members?.[keyOf(who)]?.name || who;
    openConfirm(`Remove ${name}?`, 'They will no longer see this family’s meals or shopping list. You can invite them again later.', 'Remove', () => {
      store.removeMember(who).then(() => toast(`${name} removed`)).catch((e) => toast(`Couldn't remove: ${e.code || e.message}`));
    });
  },
  'leave-family'() {
    const last = (S.memberEmails || []).length <= 1;
    openConfirm('Leave this family?', last ? 'You’re the only member, so this family space and everything in it will be deleted.' : 'You’ll stop seeing this family’s meals and shopping list. Someone can invite you back.', last ? 'Leave and delete' : 'Leave', async () => {
      try { await store.removeMember(me.email); } catch (e) { return toast(`Couldn't leave: ${e.code || e.message}`); }
      leaveFamilyLocally(); resolveFamily();
    });
  },
  async 'cancel-invite'(el) { try { await store.cancelInvite(el.dataset.email); toast('Invite cancelled'); } catch (e) { toast(`Couldn't cancel: ${e.code || e.message}`); } },
  /* -- admin -- */
  async 'new-code'() {
    try { const code = await store.newCode(); await loadAdmin(); toast(`New code: ${code}`); } catch (e) { toast(`Couldn't make a code: ${e.code || e.message}`); }
  },
  async 'copy-code'(el) {
    const code = el.dataset.code;
    try { await navigator.clipboard.writeText(code); toast(`${code} copied`); } catch { toast(code); }
  },
  'del-code'(el) {
    openConfirm(`Delete ${el.dataset.code}?`, 'Nobody will be able to use this code.', 'Delete', async () => { await store.deleteCode(el.dataset.code).catch(() => {}); loadAdmin(); });
  },
  'publish-starter'() {
    const n = Object.keys(S.meals).length, i = Object.keys(S.ingredients).length;
    openConfirm('Update the starter set?', `New families will be able to start with your ${n} meals and ${i} ingredients. Families already set up aren't affected.`, 'Update starter set', async () => {
      try { await store.publishStarter(S); await loadAdmin(); toast('Starter set updated'); } catch (e) { toast(`Couldn't update: ${e.code || e.message}`); }
    }, false);
  },
  'show-sign-in'() { renderSignIn('', 'in'); },
  async google() {
    try { await store.google(); } catch (e) { renderSignIn(friendlyAuth(e)); }
  },
  async forgot() {
    const email = app.querySelector('input[name=email]').value.trim();
    if (!email) return renderSignIn('Type your email first, then tap “Forgot password”.');
    try { await store.reset(email); toast('Password reset email sent'); } catch (e) { renderSignIn(friendlyAuth(e)); }
  },
};

function moveAisle(i, dir) {
  const order = aisleOrder(); const j = i + dir;
  if (j < 0 || j >= order.length) return;
  [order[i], order[j]] = [order[j], order[i]];
  update({ aisles: order });
}

const change = {
  'set-day'(el) {
    const { week: w, day: d } = el.dataset; const to = el.value;
    const wk = S.weeks[w]; const usual = wk.days[d] || '';
    if (to === dayMeal(w, d)) return;
    if (d in wk.once && to === usual) return update({ [`weeks.${w}.once.${d}`]: DEL });   // picked the usual meal again
    ui.modal = { type: 'day-change', w, d, to }; render();
  },
  'add-daily'(el) { if (el.value) update({ [`weeks.${el.dataset.week}.daily.${el.value}`]: true }); },
  'rename-meal'(el) { const v = el.value.trim(); if (v && v !== S.meals[el.dataset.id]?.name) update({ [`meals.${el.dataset.id}.name`]: v }); },
  'rename-ing'(el) { const v = el.value.trim(); if (v && v !== S.ingredients[el.dataset.id]?.name) update({ [`ingredients.${el.dataset.id}.name`]: v }); else el.value = S.ingredients[el.dataset.id]?.name || ''; },
  'rename-family'(el) { const v = el.value.trim(); if (v && v !== S.name) update({ name: v }); else el.value = S.name || ''; },
  'set-aisle'(el) { update({ [`ingredients.${el.dataset.id}.aisle`]: el.value }); },
  'rename-aisle'(el) {
    const from = el.dataset.old, to = el.value.trim();
    if (!to || to === from) { el.value = from; return; }
    const ch = { aisles: aisleOrder().map((a) => (a === from ? to : a)) };
    for (const [id, i] of Object.entries(S.ingredients)) if ((i.aisle || 'Other') === from) ch[`ingredients.${id}.aisle`] = to;
    for (const [id, x] of Object.entries(S.shop.extras)) if ((x.aisle || 'Other') === from) ch[`shop.extras.${id}.aisle`] = to;
    update(ch);
  },
};

function readCreateForm() {
  const f = document.querySelector('form[data-action=create-family]'); if (!f) return {};
  return { name: f.name?.value || '', code: f.code?.value || '', start: f.querySelector('input[name=start]:checked')?.value || 'starter' };
}
const submit = {
  async 'create-family'(form) {
    Object.assign(onboarding, readCreateForm());
    const name = onboarding.name.trim(); const code = isAdminUser ? '' : onboarding.code.trim().toUpperCase().replace(/\s+/g, '');
    if (!name) return;
    onboarding.busy = true; onboarding.error = null; render();
    try {
      const id = await store.createFamily({ name, code, starter: !!onboarding.starter && onboarding.start !== 'blank' });
      ui.tab = 'plan'; ui.mealsTab = 'meals'; openFamily(id); toast(`${name} is ready`);
    } catch (e) { onboarding.busy = false; onboarding.error = e.friendly || `Couldn't create it: ${e.code || e.message}`; render(); }
  },
  async invite(form) {
    const to = form.email.value.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return toast('That doesn’t look like an email address');
    form.email.blur();
    try { await store.invite(to); const el = document.getElementById('invite-email'); if (el) el.value = ''; toast(`Invite sent to ${to}`); }
    catch (e) { toast(e.friendly || `Couldn't invite: ${e.code || e.message}`); }
  },
  'add-meal'(form) {
    const name = form.name.value.trim(); if (!name) return;
    const existing = mealList().find((m) => m.name.toLowerCase() === name.toLowerCase());
    ui.mealSearch = ''; ui.search = '';
    if (existing) { ui.modal = { type: 'meal', id: existing.id }; render(); return toast(`${existing.name} already exists`); }
    const id = uniqueId(slug(name), S.meals);
    update({ [`meals.${id}`]: { name, ings: {} } });
    ui.modal = { type: 'meal', id }; render();
  },
  'add-ing'(form) {
    const name = form.name.value.trim(); if (!name) return;
    if (Object.values(S.ingredients).some((i) => i.name.toLowerCase() === name.toLowerCase())) return toast(`${name} is already on the list`);
    form.name.value = '';
    addIngredient(name, form.aisle.value); toast(`${name} added`);
  },
  'add-aisle'(form) {
    const name = form.name.value.trim(); if (!name) return;
    if (aisleOrder().includes(name)) return toast('That aisle already exists');
    form.name.value = '';
    update({ aisles: [...aisleOrder(), name] });
  },
  'add-extra'(form) {
    const name = form.name.value.trim(); if (!name) return;
    const known = Object.values(S.ingredients).find((i) => i.name.toLowerCase() === name.toLowerCase());
    form.name.value = '';
    update({ [`shop.extras.x${rid()}`]: { name: known ? known.name : name, aisle: known ? known.aisle || 'Other' : 'Other' } });
  },
  async 'sign-in'(form) {
    try { await store.signIn(form.email.value.trim(), form.password.value); } catch (e) { renderSignIn(friendlyAuth(e)); }
  },
  async 'sign-up'(form) {
    try { await store.signUp(form.email.value.trim(), form.password.value); } catch (e) { renderSignIn(friendlyAuth(e), 'up'); }
  },
};

function friendlyAuth(e) {
  const c = e?.code || '';
  if (c.includes('popup-blocked') || c.includes('operation-not-supported')) return 'This browser blocked the Google sign-in window. Open the link in Safari or Chrome itself (not inside another app), or use email and password.';
  if (c.includes('popup-closed') || c.includes('cancelled')) return 'Google sign-in was cancelled.';
  if (c.includes('unauthorized-domain')) return 'This web address needs adding to Firebase’s authorised domains (setup step 3.5).';
  if (c.includes('network')) return 'No signal. Signing in needs the internet the first time.';
  if (c.includes('invalid-credential') || c.includes('wrong-password') || c.includes('user-not-found')) return 'Email or password not recognised.';
  if (c.includes('email-already-in-use')) return 'That email already has an account. Sign in instead.';
  if (c.includes('weak-password')) return 'Password needs at least 6 characters.';
  return e?.message || 'Something went wrong.';
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || el.tagName === 'SELECT' || el.tagName === 'INPUT' || el.tagName === 'FORM') return;
  const fn = click[el.dataset.action]; if (fn) { e.preventDefault(); fn(el, e); }
});
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role=checkbox][data-action]')) { e.preventDefault(); click[e.target.dataset.action]?.(e.target, e); }
});
document.addEventListener('change', (e) => {
  if (e.target.name === 'start' && onboarding?.screen === 'create') { Object.assign(onboarding, readCreateForm()); render(); return; }
  const el = e.target; const fn = el.dataset?.action && change[el.dataset.action]; if (fn) fn(el);
});
document.addEventListener('submit', (e) => {
  const form = e.target.closest('form[data-action]'); if (!form) return;
  e.preventDefault(); submit[form.dataset.action]?.(form);
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'meal-search') {
    ui.mealSearch = e.target.value;
    const box = document.getElementById('meal-list');
    if (box) box.innerHTML = renderMealList();
  }
  if (e.target.id === 'ing-search') {
    ui.search = e.target.value;
    const box = document.getElementById('ing-picker');
    if (box && ui.modal?.type === 'meal') box.innerHTML = renderPicker(ui.modal.id);
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('input[data-action^="rename"]')) e.target.blur();
  if (e.key === 'Escape' && ui.modal) closeModal();
  if (e.key === 'Enter' && e.target.id === 'meal-search') e.target.blur();
  if (e.key === 'Enter' && e.target.id === 'ing-search' && ui.modal?.type === 'meal') {
    e.preventDefault();
    const rows = document.querySelectorAll('#ing-picker [data-action=toggle-meal-ing]');
    if (rows.length === 1) click['toggle-meal-ing'](rows[0]);
    else if (!rows.length && ui.search.trim()) click['add-ing-to-meal'](document.querySelector('[data-action=add-ing-to-meal]'));
  }
});
addEventListener('online', () => S && render());
addEventListener('offline', () => S && render());

/* ---------------- boot ---------------- */
async function loadAdmin() {
  if (!isAdminUser) return;
  try { adminData = await store.admin(); } catch (e) { console.warn('admin', e); }
  if (ui.tab === 'meals' && ui.mealsTab === 'settings') render();
}
function leaveFamilyLocally() {
  unsub?.(); unsub = null; store.close();
  if (me) { try { localStorage.removeItem(`mp.hid:${me.uid}`); } catch {} }
  hid = null; S = null; ui.modal = null; ui.planWeek = null;
}
function openFamily(id) {
  hid = id; ls.set(`mp.hid:${me.uid}`, id);
  onboarding = null; store.open(id); startData();
}
/** Find this person's family (or invite) and open it. */
async function resolveFamily() {
  me = store.me();
  if (!me) return;
  if (!me.verified) { onboarding = { screen: 'verify' }; return render(); }
  onboarding = { screen: 'loading' }; render();
  isAdminUser = ls.get(`mp.admin:${me.uid}`) === '1';
  store.isAdmin().then((v) => { isAdminUser = v; ls.set(`mp.admin:${me.uid}`, v ? '1' : '0'); if (v && ui.mealsTab === 'settings') loadAdmin(); render(); }).catch(() => {});
  try {
    const id = await store.findFamily();
    if (id) return openFamily(id);
    const inv = await store.getInvite();
    onboarding = inv ? { screen: 'invited', invite: inv } : { screen: 'welcome' };
  } catch (e) {
    console.error(e);
    onboarding = { screen: 'error', msg: e.code || e.message };
  }
  render();
}
function startData() {
  unsub?.();
  let ensured = false;
  unsub = store.start((data, m) => {
    meta = m;
    if (!data && !m.fromCache) { leaveFamilyLocally(); return resolveFamily(); }   // family deleted
    S = data ? normalize(data) : null;
    // Keep my own name/email on the member list up to date
    if (S && !m.fromCache && !ensured) {
      ensured = true;
      const k = keyOf(me.email);
      if (!S.members?.[k]?.name) update({ [`members.${k}`]: { name: me.name, email: me.email } });
    }
    render();
  }, (err) => {
    if (err.code === 'permission-denied') { leaveFamilyLocally(); toast('You’re no longer in that family space'); return resolveFamily(); }
    app.innerHTML = `<div class="card empty"><b>Can't open the plan</b>${esc(err.message)}<button class="btn secondary" data-action="sign-out-now">Sign out</button></div>`;
  });
}
click['sign-out-now'] = () => { leaveFamilyLocally(); onboarding = null; store.signOut(); };

async function boot() {
  const params = new URLSearchParams(location.search);
  if (!firebaseConfig || params.has('demo')) { store = demoStore(); resolveFamily(); return; }
  try { store = await firebaseStore(); }
  catch (e) {
    console.error(e);
    app.innerHTML = `<div class="card empty"><b>Couldn't start</b>The app needs signal the very first time it opens on a phone, to download what it needs for offline use. Try again with signal.<button class="btn primary" onclick="location.reload()">Try again</button></div>`;
    return;
  }
  store.onAuth((user) => {
    if (user) resolveFamily();
    else { leaveFamilyLocally(); onboarding = null; me = null; renderSignIn(); }
  });
}

/* ---------------- updates ----------------
 * When a new version has been published, the service worker downloads it in the background.
 * Once it's ready we show a banner with a Reload button (no surprise reloads mid-shop). */
function showUpdateBanner() {
  if (document.getElementById('update-banner')) return;
  const el = document.createElement('div');
  el.id = 'update-banner';
  el.innerHTML = '<span><b>Update ready</b>A new version of the app has downloaded.</span><button type="button">Reload</button>';
  el.querySelector('button').addEventListener('click', () => location.reload());
  document.body.appendChild(el);
}
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  const hadController = !!navigator.serviceWorker.controller;   // false on the very first visit: nothing to update
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) showUpdateBanner(); });
  navigator.serviceWorker.register('sw.js').then((reg) => {
    // Home-screen apps can stay open for days: check for updates whenever the app is brought back to the front
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && navigator.onLine) reg.update().catch(() => {}); });
  }).catch(() => {});
}
boot();
