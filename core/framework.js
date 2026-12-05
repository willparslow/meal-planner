// The engine every app shares: start-up, sign-in, finding or making a space, invites,
// the live data listener, rendering, sheets, the Settings tab and the update banner.
// Shared, identical in every app. An app describes itself to startApp() (see app.js)
// and never needs to edit this file. Improvements go into the template, then get copied out.
import { firebaseConfig } from '../firebase-config.js';
import { APP } from '../app.config.js';
import { esc, ls, toast, appLink, keyOf, plural, isIphone } from './util.js';
import { localStore } from './store-local.js';
import { pushSettingsRow, pushSheetHTML, pushActions, pushIsOn } from './push.js';

const SHARED = APP.space === 'shared';
const WORDS = APP.spaceWordPlural || `${APP.spaceWord}s`;   // e.g. 'families', set in app.config.js when adding s is wrong

/** Everything the app may read. ctx.S is the space document; treat it as read-only and change it with update(). */
export const ctx = {
  store: null,      // local or firebase store
  S: null,          // the space document
  me: null,         // { uid, email, key, name, photo, verified }
  meta: {},         // { fromCache, pending }
  spaceId: null,
  saveError: null,
  isAdmin: false,
  ui: { tab: null, sheet: null },
};

let def = null;           // the app's description, from startApp()
let onboarding = null;    // a screen shown while not in a space: { screen, ... }
let signInScreen = null;  // { mode: 'in'|'up', msg } while signed out
let unsub = null;
let confirmFn = null;
let adminData = null;
let invitesData = null;
let $app, $tabbar, $sheet;

/* ================================================================== *
 *  Things the app calls
 * ================================================================== */

/** Change the space document: update({ 'items.abc.done': true, 'items.old': DEL, 'score.will': INC(1) }) */
export function update(changes) { ctx.store?.update(changes); }

export function openSheet(sheet) { ctx.ui.sheet = sheet; paintSheet(true); }
/** Redraw the open sheet in place (no slide-in), e.g. after a + or − inside it */
export function refreshSheet() { paintSheet(false); }
export function closeSheet() { ctx.ui.sheet = null; confirmFn = null; $sheet.innerHTML = ''; }
export function openConfirm(title, text, ok, fn, { danger = true, back = null } = {}) {
  confirmFn = fn; ctx.ui.sheet = { type: 'confirm', title, text, ok, danger, back }; paintSheet(true);
}
/** Copy text; if the phone won't allow it, show it so it can be copied by hand */
export async function copyText(text, done = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(done, 3000); }
  catch { openSheet({ type: 'copy', text }); }
}

/**
 * Start the app.
 * @param {object} app
 * @param {(me) => object} app.newData           the starting document for a new space (your fields only)
 * @param {(d) => object} [app.normalize]         fill in missing fields on a loaded document
 * @param {Object<string, () => string>} app.views HTML for each tab id in APP.tabs (not 'settings')
 * @param {Object<string, (sheet) => string>} [app.sheets] HTML for your own sheet types
 * @param {Object<string, Function>} [app.actions] data-action handlers: (el, event, formData) => void
 * @param {() => string} [app.settings]           your own rows at the top of the Settings tab
 * @param {() => string} [app.headerExtra]        extra HTML under the header title
 * @param {(tab) => [string, string]} [app.pageTitle] the header's title and subtitle for each tab (default: app name)
 * @param {(tab) => number|string} [app.tabBadge]  a small count on a tab, e.g. items left to buy (0 or '' hides it)
 * @param {(S, prev) => void} [app.onData]        runs after each new copy of the document arrives
 * @param {(size) => string} [app.logo]           HTML for the logo ('small' in the header, 'big' on sign-in); default: the app icon
 * @param {() => string} [app.subtitle]           the line under the app name in the header
 * @param {() => boolean} [app.onEscape]          Escape pressed: return true if you handled it (e.g. closed an overlay)
 * @param {object} [app.messages]                 { invite(email, S), code(code) }: the text people copy to invite someone
 * @param {object} [app.starter]                  a list the admin can publish for new spaces to start from (see README)
 *
 * newData(me, { starter, wantsStarter }) gets the published starter document (or null) when the person
 * chose to start from it, so the app can fall back to its own built-in list.
 */
export async function startApp(app) {
  def = { normalize: (d) => d, views: {}, sheets: {}, actions: {}, ...app };
  $app = document.getElementById('app');
  $tabbar = document.getElementById('tabbar');
  $sheet = document.getElementById('sheet');
  const tabIds = APP.tabs.map((t) => t.id);
  ctx.ui.tab = tabIds.includes(ls.get('tab')) ? ls.get('tab') : tabIds[0];
  buildTabbar();
  wireEvents();
  registerUpdates();
  document.title = APP.name;

  const params = new URLSearchParams(location.search);
  if (params.get('invite')) ls.set('pendingInvite', params.get('invite').toUpperCase());
  if (!firebaseConfig || params.has('local') || params.has('demo')) {
    ctx.store = localStore();
  } else {
    try {
      const { firebaseStore } = await import('./store-firebase.js');
      ctx.store = await firebaseStore({ onSaveError: (e) => { if (ctx.saveError !== e) { ctx.saveError = e; render(); } } });
    } catch (e) {
      console.error(e);
      return message('Couldn’t start', `${esc(APP.name)} needs signal the very first time it opens on a phone, to download what it needs for offline use. Try again with signal.`, '<button class="btn primary" onclick="location.reload()">Try again</button>');
    }
  }
  ctx.store.onAuth((user) => {
    if (user) { signInScreen = null; resolveSpace(); }
    else { leaveLocally(); onboarding = null; ctx.me = null; signInScreen = signInScreen || { mode: 'in' }; render(); }
  });
}

/* ================================================================== *
 *  Finding the space
 * ================================================================== */

async function resolveSpace() {
  const me = ctx.me = ctx.store.me();
  if (!me) return;
  if (!me.verified) { onboarding = { screen: 'verify' }; return render(); }
  onboarding = { screen: 'loading' }; render();
  ctx.isAdmin = ls.get(`admin:${me.uid}`) === '1';
  ctx.store.isAdmin().then((v) => { ctx.isAdmin = v; ls.set(`admin:${me.uid}`, v ? '1' : '0'); render(); }).catch(() => {});
  try {
    const id = await ctx.store.findSpace();
    if (id) return openSpace(id);
    if (SHARED) {
      const inv = await ctx.store.getEmailInvite().catch(() => null);
      onboarding = inv ? { screen: 'invited', invite: inv } : { screen: 'welcome' };
    } else {
      const code = ls.get('pendingInvite');
      const inv = code ? await ctx.store.getCodeInvite(code).catch(() => null) : null;
      onboarding = inv && !inv.usedBy ? { screen: 'invited', code, invite: inv } : { screen: 'welcome', badCode: !!code && !inv };
    }
  } catch (e) {
    console.error(e);
    onboarding = { screen: 'error', msg: e.code || e.message };
  }
  render();
}

function firstTab() { ctx.ui.tab = APP.tabs[0].id; ls.set('tab', ctx.ui.tab); }

function openSpace(id) {
  ctx.spaceId = id; ls.set(`space:${ctx.me.uid}`, id); ls.del('pendingInvite');
  if (pushIsOn(ctx)) ctx.store.syncPushSpace?.(id);
  onboarding = null; ctx.store.open(id); startData();
}

function leaveLocally() {
  unsub?.(); unsub = null; ctx.store?.close?.();
  if (ctx.me) ls.del(`space:${ctx.me.uid}`);
  ctx.spaceId = null; ctx.S = null; ctx.ui.sheet = null;
  if ($sheet) $sheet.innerHTML = '';
}

function startData() {
  unsub?.();
  let ensured = false;
  $app.innerHTML = '<div class="splash"><div class="spinner"></div></div>';
  unsub = ctx.store.start((data, m) => {
    ctx.meta = m;
    if (!data && !m.fromCache) { leaveLocally(); return resolveSpace(); }   // the space was deleted
    if (!data) return;
    const prev = ctx.S;
    ctx.S = normalizeAll(data);
    // Keep my name in the member list (shared), once per open, once the server has answered
    if (SHARED && !m.fromCache && !ensured) {
      ensured = true;
      if (!ctx.S.members[ctx.me.key]) update({ [`members.${ctx.me.key}`]: { name: ctx.me.name, email: ctx.me.email, joined: Date.now() } });
    }
    def.onData?.(ctx.S, prev);
    render();
  }, (err) => {
    console.error(err);
    if (err.code === 'permission-denied') { leaveLocally(); toast(`You’re no longer in that ${APP.spaceWord}`); return resolveSpace(); }
    message(`Can’t open the ${APP.spaceWord}`, esc(err.message), '<button class="btn primary" data-action="sign-out-now">Sign out</button>');
  });
}

function normalizeAll(d) {
  if (SHARED) { d.members ||= {}; d.memberEmails ||= []; d.pendingInvites ||= {}; }
  return def.normalize(d) || d;
}

/* ================================================================== *
 *  Rendering
 * ================================================================== */

export function render() {
  if (!ctx.store) return;
  if (signInScreen) return renderSignIn();
  if (onboarding) return renderOnboarding();
  if (!ctx.S) return;
  // Keep focus, typed text and caret across re-renders (e.g. when another phone syncs a change)
  const a = document.activeElement;
  const keep = a && a.id && a.matches('input, textarea') ? { id: a.id, value: a.value, s: a.selectionStart, e: a.selectionEnd } : null;
  $tabbar.hidden = APP.tabs.length < 2;
  for (const b of $tabbar.querySelectorAll('button')) {
    b.setAttribute('aria-current', b.dataset.tab === ctx.ui.tab ? 'page' : 'false');
    const badge = b.querySelector('.badge'), n = def.tabBadge?.(b.dataset.tab);
    badge.hidden = !n; badge.textContent = n || '';
  }
  const view = ctx.ui.tab === 'settings' ? settingsView : (def.views[ctx.ui.tab] || Object.values(def.views)[0]);
  $app.innerHTML = header() + `<main class="view">${view()}</main>`;
  paintSheet(false);
  if (keep) {
    const el = document.getElementById(keep.id);
    if (el) { el.value = keep.value; el.focus(); try { el.setSelectionRange(keep.s, keep.e); } catch {} }
  }
}

/** The status pill: the same five states in every app */
export function syncState() {
  if (ctx.store?.kind === 'local') return { cls: 'local', text: 'On this phone' };
  if (ctx.saveError) return { cls: 'error', text: `Not saving: ${ctx.saveError}` };
  if (!navigator.onLine) return { cls: 'offline', text: 'Offline · saved here' };
  if (ctx.meta.pending) return { cls: 'pending', text: 'Saving…' };
  if (ctx.meta.fromCache) return { cls: 'pending', text: 'Connecting…' };
  return { cls: 'synced', text: 'Synced' };
}
addEventListener('online', () => render());
addEventListener('offline', () => render());

const logo = (size) => def.logo?.(size) ?? `<img class="${size === 'big' ? 'logo-big' : 'logo'}" src="icons/icon-192.png" alt="">`;

function header() {
  const st = syncState();
  const own = def.pageTitle?.(ctx.ui.tab);
  const title = own ? own[0] : esc(APP.name);
  const sub = own ? (own[1] || '') : def.subtitle ? def.subtitle() : SHARED ? esc(ctx.S.name || '') : `Hi ${esc(ctx.me?.name || '')}`;
  return `<header class="top"><div class="brand">${logo('small')}
    <div><h1>${title}</h1>${sub ? `<p>${sub}</p>` : ''}</div>
    <span class="sync ${st.cls}" role="status">${esc(st.text)}</span></div>${def.headerExtra?.() || ''}</header>`;
}

function buildTabbar() {
  $tabbar.innerHTML = APP.tabs.map((t) => `<button data-action="tab" data-tab="${t.id}"><span class="pill">${t.icon}<b class="badge" hidden></b></span><span>${esc(t.label)}</span></button>`).join('');
}

function paintSheet(entering) {
  const s = ctx.ui.sheet;
  if (!s) { $sheet.innerHTML = ''; return; }
  const scroll = $sheet.querySelector('.panel')?.scrollTop;
  const inner = coreSheet(s) ?? def.sheets[s.type]?.(s) ?? '';
  $sheet.innerHTML = `<div class="sheet-bg ${entering ? 'enter' : ''}" data-action="sheet-bg"><div class="panel" role="dialog" aria-modal="true">
    <button class="close" data-action="close-sheet" aria-label="Close">×</button>${inner}</div></div>`;
  if (scroll) $sheet.querySelector('.panel').scrollTop = scroll;
}

function coreSheet(s) {
  if (s.type === 'confirm') {
    return `<h2>${esc(s.title)}</h2><p>${esc(s.text)}</p>
      <div class="col"><button class="btn ${s.danger ? 'danger' : 'primary'}" data-action="confirm-ok">${esc(s.ok)}</button>
      <button class="btn ghost" data-action="${s.back ? 'confirm-back' : 'close-sheet'}">Cancel</button></div>`;
  }
  if (s.type === 'copy') return `<h2>Copy this</h2><p class="hint">Press and hold to copy.</p><textarea class="field" rows="6" readonly>${esc(s.text)}</textarea>`;
  if (s.type === 'notify') return pushSheetHTML(ctx);
  if (s.type === 'admin') return adminSheet();
  return null;
}

function message(title, text, buttons = '') {
  $tabbar.hidden = true; $sheet.innerHTML = '';
  $app.innerHTML = `<div class="signin">${logo('big')}<h1>${title}</h1><p>${text}</p>${buttons}</div>`;
}

/* ---------------- sign-in ---------------- */
const GOOGLE_G = '<svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true" style="background:#fff;border-radius:50%;padding:2px"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.1C12.5 13.6 17.8 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-17.1z"/><path fill="#FBBC05" d="M10.6 28.6A14.6 14.6 0 0 1 9.5 24c0-1.6.3-3.2.8-4.6l-7.9-6.1A24 24 0 0 0 0 24c0 3.9.9 7.5 2.7 10.7l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.8 2.3-8.5 2.3-6.2 0-11.5-4.1-13.4-9.8l-7.9 6.1C6.6 42.6 14.6 48 24 48z"/></svg>';

function renderSignIn() {
  $tabbar.hidden = true; $sheet.innerHTML = '';
  const { mode, msg } = signInScreen;
  const google = APP.signIn.includes('google');
  const email = APP.signIn.includes('email');
  const up = mode === 'up';
  $app.innerHTML = `<form class="signin" data-action="${up ? 'sign-up' : 'sign-in'}">
    ${logo('big')}
    <h1>${esc(APP.name)}</h1>
    <p>${up ? 'Create an account with your email address. You’ll get an email to confirm it.' : 'Sign in once on each phone. It stays signed in, even offline.'}</p>
    ${google && !up ? `<button type="button" class="btn google" data-action="google">${GOOGLE_G}Continue with Google</button>` : ''}
    ${email ? `${google && !up ? '<p class="note">or use email and password</p>' : ''}
      <label class="sr" for="si-email">Email</label><input id="si-email" class="field" type="email" name="email" placeholder="Email" autocomplete="username" required>
      <label class="sr" for="si-pass">Password</label><input id="si-pass" class="field" type="password" name="password" placeholder="Password" autocomplete="${up ? 'new-password' : 'current-password'}" minlength="6" required>
      <div class="err">${esc(msg || '')}</div>
      <button class="btn primary">${up ? 'Create account' : 'Sign in'}</button>
      <button type="button" class="btn ghost" data-action="${up ? 'show-sign-in' : 'show-sign-up'}">${up ? 'I already have an account' : 'First time with email? Create an account'}</button>
      ${up ? '' : '<button type="button" class="btn ghost" data-action="forgot">Forgot password</button>'}`
    : `<div class="err">${esc(msg || '')}</div>`}
  </form>`;
}

function friendlyAuth(e) {
  const c = e?.code || '';
  if (c.includes('popup-closed') || c.includes('cancelled-popup')) return '';
  if (c.includes('wrong-password') || c.includes('invalid-credential') || c.includes('user-not-found')) return 'That email and password don’t match.';
  if (c.includes('email-already-in-use')) return 'That email already has an account. Sign in instead.';
  if (c.includes('weak-password')) return 'Use a password of at least 6 characters.';
  if (c.includes('network')) return 'No signal. Signing in needs signal the first time.';
  if (c.includes('popup-blocked')) return 'The sign-in window was blocked. Try again.';
  return e?.friendly || e?.message || 'Something went wrong. Try again.';
}

/* ---------------- not in a space yet ---------------- */
function renderOnboarding() {
  $tabbar.hidden = true; paintSheet(false);
  const o = onboarding, me = ctx.me, W = APP.spaceWord;
  const big = logo('big');
  const signedInAs = ctx.store.kind === 'local' ? '' : `<p class="hint">Signed in as ${esc(me?.email)}</p>`;
  const signOut = ctx.store.kind === 'local' ? '' : '<button class="btn ghost" data-action="sign-out-now">Sign out</button>';
  const err = o.error ? `<p class="err">${esc(o.error)}</p>` : '';
  const needCode = SHARED ? (APP.joining === 'admin-codes' && !ctx.isAdmin) : (APP.joining === 'user-invites' && !ctx.isAdmin);
  let html;
  if (o.screen === 'loading') html = '<div class="splash"><div class="spinner"></div></div>';
  else if (o.screen === 'error') {
    html = `<div class="signin">${big}<h1>Can’t reach the app</h1>
      <p>${navigator.onLine ? `Something went wrong (${esc(o.msg)}).` : 'Your phone is offline. The first time you sign in, it needs signal.'}</p>
      <button class="btn primary" data-action="retry">Try again</button>${signOut}</div>`;
  } else if (o.screen === 'verify') {
    html = `<div class="signin">${big}<h1>Check your email</h1>
      <p>We sent a link to <b>${esc(me?.email)}</b>. Tap it, then come back here.</p>
      <button class="btn primary" data-action="check-verified">I’ve tapped the link</button>
      <button class="btn ghost" data-action="resend">Send it again</button>${signOut}</div>`;
  } else if (o.screen === 'invited' && SHARED) {
    const inv = o.invite;
    html = `<div class="signin">${big}<h1>You’re invited!</h1>${signedInAs}
      <div class="card pad"><small>${esc(inv.invitedBy || 'Someone')} added you to</small><b class="big">${esc(inv.spaceName)}</b>
        <button class="btn primary" data-action="join" ${o.busy ? 'disabled' : ''}>${o.busy ? 'Joining…' : `Join ${esc(inv.spaceName)}`}</button>${err}</div>
      <button class="btn ghost" data-action="decline">Not for me, decline</button>${signOut}</div>`;
  } else if (o.screen === 'invited') {
    html = `<div class="signin">${big}<h1>${esc(o.invite.byName || 'A friend')} invited you</h1>${signedInAs}
      <p>${esc(APP.name)} keeps your own private space. Nobody else can see it.</p>
      <button class="btn primary" data-action="create-personal" data-code="${esc(o.code)}" ${o.busy ? 'disabled' : ''}>${o.busy ? 'Setting up…' : 'Get started'}</button>${err}${signOut}</div>`;
  } else if (o.screen === 'create') {
    html = `<form class="signin left" data-action="create-shared">
      <button type="button" class="back" data-action="onb-welcome">‹ Back</button>
      <h1>Start a ${esc(W)}</h1>
      <label class="fl" for="space-name">Name</label>
      <input class="field" id="space-name" name="name" placeholder="e.g. The Smiths" autocomplete="off" maxlength="60" value="${esc(o.name || '')}" required>
      ${needCode ? `<label class="fl" for="space-code">Invite code</label>
      <input class="field code" id="space-code" name="code" placeholder="e.g. ${esc((APP.codeWords?.[0] || 'PLUM'))}-7K2Q9" autocomplete="off" autocapitalize="characters" value="${esc(o.code || '')}" required>
      <p class="hint">${esc(APP.adminName)} gives you this. Each code works once.</p>` : ''}
      ${def.starter ? starterChoice(o) : ''}
      <p class="hint">It’s private: nobody else sees it unless you invite them.</p>${err}
      <button class="btn primary" ${o.busy ? 'disabled' : ''}>${o.busy ? 'Setting up…' : `Create my ${esc(W)}`}</button>
    </form>`;
  } else if (SHARED) {
    html = `<div class="signin">${big}<h1>Welcome to ${esc(APP.name)}</h1>${signedInAs}
      <div class="card pad"><h3>Start your own ${esc(W)}</h3>
        <p>For just you, or shared with the people you choose.${needCode ? ` You’ll need an invite code from ${esc(APP.adminName)}.` : ''}</p>
        <button class="btn primary" data-action="onb-create">Start a ${esc(W)}</button></div>
      <div class="card pad"><h3>Joining someone else’s?</h3>
        <p>Ask them to invite <b>${esc(me?.email)}</b> from Settings, then tap below.</p>
        <button class="btn secondary" data-action="check-invite" ${o.checking ? 'disabled' : ''}>${o.checking ? 'Checking…' : 'Check for my invite'}</button>
        ${o.noInvite ? '<p class="hint">No invite yet for this email address.</p>' : ''}</div>
      ${signOut}</div>`;
  } else if (needCode) {
    html = `<form class="signin" data-action="enter-code">${big}<h1>Welcome to ${esc(APP.name)}</h1>${signedInAs}
      <p>${o.badCode ? 'That invite link isn’t right, or it’s been used.' : 'You need an invite from someone already using it.'} Open the link they sent you, or type the code from it.</p>
      <label class="sr" for="inv-code">Invite code</label><input id="inv-code" class="field code" name="code" placeholder="Invite code" autocapitalize="characters" required>${err}
      <button class="btn primary">Continue</button>${signOut}</form>`;
  } else {
    html = `<div class="signin">${big}<h1>Welcome to ${esc(APP.name)}</h1>${signedInAs}
      <button class="btn primary" data-action="create-personal" ${o.busy ? 'disabled' : ''}>${o.busy ? 'Setting up…' : 'Get started'}</button>${err}${signOut}</div>`;
  }
  $app.innerHTML = html;
}

function starterChoice(o) {
  const st = def.starter;
  const radio = (id, title, desc, on) => `<label class="choice ${on ? 'on' : ''}" for="start-${id}"><input type="radio" name="start" id="start-${id}" value="${id}" ${on ? 'checked' : ''}><span><b>${esc(title)}</b><small>${esc(desc)}</small></span></label>`;
  return `<p class="fl">Start with</p>
    ${radio('starter', st.label || 'A ready-made list', st.describe ? st.describe(o.starterInfo) : '', o.start !== 'blank')}
    ${radio('blank', st.emptyLabel || 'An empty list', st.emptyDescribe || 'Add your own from scratch.', o.start === 'blank')}`;
}

/* ---------------- the Settings tab ---------------- */
/** The Settings section (your space, invites, notifications, admin, backup, sign out). It has its own
 *  tab when APP.tabs includes 'settings'; an app can also show it inside one of its own views. */
export function settingsHTML() { return settingsView(); }

function settingsView() {
  const S = ctx.S, me = ctx.me, W = APP.spaceWord, local = ctx.store.kind === 'local';
  const row = (action, title, small = '', extra = '') => `<button class="row" data-action="${action}" ${extra}><span class="main">${title}${small ? `<small>${small}</small>` : ''}</span><span class="chev">›</span></button>`;
  let out = def.settings?.() || '';

  if (SHARED) {
    const people = Object.entries(S.members).map(([k, m]) => `<div class="row static"><span class="main">${esc(m.name)}${k === me.key ? ' (you)' : ''}<small>${esc(m.email || '')}</small></span>
      ${k !== me.key ? `<button class="link danger" data-action="remove-member" data-email="${esc(m.email)}">Remove</button>` : ''}</div>`).join('');
    const pending = Object.values(S.pendingInvites).filter((p) => !S.memberEmails.includes(p.email)).map((p) => `<div class="row static"><span class="main">${esc(p.email)}<small>Invited, not joined yet</small></span>
      <button class="link" data-action="copy-invite-msg" data-email="${esc(p.email)}">Copy message</button><button class="link danger" data-action="cancel-invite" data-email="${esc(p.email)}">Cancel</button></div>`).join('');
    out += `<section><div class="sec"><h2>Your ${esc(W)}</h2></div><div class="card">
      <form class="row static" data-action="rename"><input class="field bare" name="name" id="space-rename" value="${esc(S.name)}" maxlength="60" aria-label="Name"><button class="link">Save</button></form>
      ${people}${pending}</div>
      <form class="card pad col" data-action="invite"><label class="fl" for="invite-email">Invite someone by email</label>
        <input class="field" id="invite-email" type="email" name="email" placeholder="their@email.com" required>
        <button class="btn secondary">Send invite</button>
        <p class="hint">They sign in with that email, and the app offers to join. No email is sent, so tap Copy message and send it to them.</p></form>
      </section>`;
  } else if (APP.joining === 'user-invites') {
    const list = invitesData == null ? '<p class="hint pad">Loading…</p>' : invitesData.filter((i) => !i.usedBy).map((i) => `<div class="row static"><span class="main">${esc(i.code)}<small>Not used yet</small></span>
      <button class="link" data-action="share-invite" data-code="${esc(i.code)}">Share</button><button class="link danger" data-action="cancel-code-invite" data-code="${esc(i.code)}">Cancel</button></div>`).join('');
    out += `<section><div class="sec"><h2>Invite a friend</h2></div><div class="card">
      ${row('new-invite', 'Make an invite link', 'Each link works once')}${list}</div></section>`;
  }

  out += '<section><div class="sec"><h2>This phone</h2></div><div class="card">';
  if (APP.push?.enabled) out += pushSettingsRow(ctx, row);
  if (ctx.isAdmin && SHARED && APP.joining === 'admin-codes') out += row('admin', 'Admin', 'Invite codes for new ' + WORDS);
  out += row('backup', 'Download a backup', 'A copy of everything, as a file');
  out += local
    ? '<div class="row static"><span class="main">Saved on this phone only<small>Add a Firebase config to sync between phones</small></span></div>'
    : row('sign-out', 'Sign out', esc(me.email));
  out += '</div>';
  if (SHARED) out += `<button class="btn ghost danger" data-action="leave">Leave this ${esc(W)}</button>`;
  out += '</section>';
  if (APP.joining === 'user-invites' && invitesData == null) loadInvites();
  return out;
}

async function loadInvites() {
  invitesData = [];
  try { invitesData = await ctx.store.myInvites(); } catch (e) { console.warn(e); }
  if (ctx.ui.tab === 'settings') render();
}

function adminSheet() {
  if (!adminData) return '<h2>Admin</h2><p class="hint">Loading…</p>';
  const codes = adminData.codes.map((c) => `<div class="row static"><span class="main code">${esc(c.code)}<small>${c.usedBy ? `Used by ${esc(c.usedByName || c.usedBy)}` : 'Not used yet'}</small></span>
    ${c.usedBy ? '' : `<button class="link" data-action="share-code" data-code="${esc(c.code)}">Share</button><button class="link danger" data-action="delete-code" data-code="${esc(c.code)}">Delete</button>`}</div>`).join('');
  return `<h2>Admin</h2><p>Each code lets one new ${esc(APP.spaceWord)} start.</p>
    <button class="btn primary" data-action="new-code">Make a new code</button>
    <div class="card">${codes || '<p class="hint pad">No codes yet.</p>'}</div>
    ${def.starter ? `<h3>${esc(def.starter.label || 'Starter list')}</h3><p>${esc(def.starter.adminHint || `New ${WORDS} can start with a copy of yours.`)}</p>
      <p class="hint">${adminData.starter ? `Last shared ${new Date(adminData.starter.updatedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : 'Not shared yet.'}</p>
      <button class="btn secondary" data-action="publish-starter">${adminData.starter ? 'Update it from mine' : 'Share mine as the starter'}</button>` : ''}
    <p class="hint">${adminData.spaces.length} ${adminData.spaces.length === 1 ? esc(APP.spaceWord) : esc(WORDS)} so far: ${adminData.spaces.map((s) => `${esc(s.name)} (${s.count})`).join(', ')}</p>`;
}
async function loadAdmin() {
  adminData = null;
  try { adminData = await ctx.store.adminInfo(); } catch (e) { console.warn('admin', e); adminData = { codes: [], spaces: [] }; }
  if (def.starter) adminData.starter = await ctx.store.starterInfo().catch(() => null);
  if (ctx.ui.sheet?.type === 'admin') paintSheet(false);
}

/* ================================================================== *
 *  Actions: every button or form with data-action="name" runs actions[name]
 * ================================================================== */

const coreActions = {
  tab(el) { ctx.ui.tab = el.dataset.tab; ls.set('tab', ctx.ui.tab); closeSheet(); render(); scrollTo(0, 0); },
  'close-sheet'() { closeSheet(); },
  'sheet-bg'(el, ev) { if (ev.target === el) closeSheet(); },
  'confirm-ok'() { const fn = confirmFn, back = ctx.ui.sheet?.back; closeSheet(); if (back) openSheet(back); fn?.(); },
  'confirm-back'() { const back = ctx.ui.sheet?.back; closeSheet(); if (back) openSheet(back); },

  /* sign-in */
  async google() { try { await ctx.store.google(); } catch (e) { signInScreen = { mode: 'in', msg: friendlyAuth(e) }; render(); } },
  async 'sign-in'(el, ev, f) { try { await ctx.store.signIn(f.email.trim(), f.password); } catch (e) { signInScreen = { mode: 'in', msg: friendlyAuth(e) }; render(); } },
  async 'sign-up'(el, ev, f) { try { await ctx.store.signUp(f.email.trim(), f.password); } catch (e) { signInScreen = { mode: 'up', msg: friendlyAuth(e) }; render(); } },
  'show-sign-up'() { signInScreen = { mode: 'up' }; render(); },
  'show-sign-in'() { signInScreen = { mode: 'in' }; render(); },
  async forgot() {
    const email = document.getElementById('si-email')?.value.trim();
    if (!email) { signInScreen = { mode: 'in', msg: 'Type your email address first, then tap Forgot password.' }; return render(); }
    try { await ctx.store.reset(email); signInScreen = { mode: 'in', msg: `Sent a reset link to ${email}.` }; } catch (e) { signInScreen = { mode: 'in', msg: friendlyAuth(e) }; }
    render();
  },
  async 'check-verified'() { const me = await ctx.store.reloadUser(); if (me.verified) resolveSpace(); else toast('Not confirmed yet. Tap the link in the email.'); },
  async resend() { try { await ctx.store.sendVerification(); toast('Sent again'); } catch (e) { toast(esc(friendlyAuth(e))); } },
  'sign-out'() { openConfirm('Sign out?', 'You’ll need signal to sign back in.', 'Sign out', () => coreActions['sign-out-now']()); },
  async 'sign-out-now'() { leaveLocally(); await ctx.store.signOut(); },
  retry() { resolveSpace(); },

  /* joining */
  async 'onb-create'() {
    onboarding = { screen: 'create' }; render();
    if (def.starter) {
      const info = await ctx.store.starterInfo().catch(() => null);
      if (onboarding?.screen === 'create') { onboarding.starterInfo = info; render(); }
    }
  },
  'onb-welcome'() { onboarding = { screen: 'welcome' }; render(); },
  async 'check-invite'() {
    onboarding = { ...onboarding, checking: true }; render();
    const inv = await ctx.store.getEmailInvite().catch(() => null);
    onboarding = inv ? { screen: 'invited', invite: inv } : { screen: 'welcome', noInvite: true }; render();
  },
  async join() {
    onboarding = { ...onboarding, busy: true, error: null }; render();
    try { const name = onboarding.invite.spaceName; firstTab(); openSpace(await ctx.store.joinSpace(onboarding.invite)); toast(`Welcome to ${esc(name)}!`); }
    catch (e) { onboarding = { ...onboarding, busy: false, error: e.friendly || e.code || e.message }; render(); }
  },
  decline() { openConfirm('Decline the invite?', 'They can invite you again later.', 'Decline', async () => { await ctx.store.declineInvite().catch(() => {}); onboarding = { screen: 'welcome' }; render(); }); },
  async 'create-shared'(el, ev, f) {
    const name = f.name.trim(), code = (f.code || '').trim().toUpperCase().replace(/\s+/g, ''), start = f.start;
    const keep = { screen: 'create', name, code, start, starterInfo: onboarding?.starterInfo };
    onboarding = { ...keep, busy: true }; render();
    try {
      const wantsStarter = !!def.starter && start !== 'blank';
      const starter = wantsStarter ? await ctx.store.getStarter().catch(() => null) : null;
      const id = await ctx.store.createSpace({ name, code, data: def.newData(ctx.me, { starter, wantsStarter }) });
      firstTab(); openSpace(id); toast(`${esc(name)} is ready`);
    } catch (e) { console.error(e); onboarding = { ...keep, error: e.friendly || `Couldn’t create it: ${e.code || e.message}` }; render(); }
  },
  async 'create-personal'(el) {
    const code = el.dataset.code || '';
    onboarding = { ...onboarding, busy: true, error: null }; render();
    try { const id = await ctx.store.createSpace({ code, data: def.newData(ctx.me, { starter: null, wantsStarter: false }) }); firstTab(); openSpace(id); }
    catch (e) { console.error(e); onboarding = { ...onboarding, busy: false, error: e.friendly || `Couldn’t set up: ${e.code || e.message}` }; render(); }
  },
  'enter-code'(el, ev, f) { ls.set('pendingInvite', f.code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')); resolveSpace(); },

  /* your space (shared) */
  rename(el, ev, f) { const name = f.name.trim(); if (name && name !== ctx.S.name) { update({ name }); toast('Saved'); } },
  async invite(el, ev, f) {
    const to = f.email.trim().toLowerCase();
    try { await ctx.store.invite(to, ctx.S); toast(`Invited ${esc(to)}. Let them know!`, 3500); } catch (e) { toast(esc(e.friendly || e.message), 3500); }
  },
  async 'cancel-invite'(el) { try { await ctx.store.cancelInvite(el.dataset.email); toast('Invite cancelled'); } catch (e) { toast(`Couldn’t cancel: ${esc(e.code || e.message)}`); } },
  'remove-member'(el) {
    const who = el.dataset.email, name = ctx.S.members?.[keyOf(who)]?.name || who;
    openConfirm(`Remove ${name}?`, `They’ll stop seeing this ${APP.spaceWord}. You can invite them again later.`, 'Remove', () => {
      ctx.store.removeMember(who, ctx.S).then(() => toast(`${esc(name)} removed`)).catch((e) => toast(`Couldn’t remove: ${esc(e.code || e.message)}`));
    });
  },
  leave() {
    const last = (ctx.S.memberEmails || []).length <= 1;
    openConfirm(`Leave this ${APP.spaceWord}?`, last ? `You’re the only person in it, so it will be deleted.` : 'Someone can invite you back later.', last ? 'Leave and delete' : 'Leave', async () => {
      unsub?.(); unsub = null;   // stop listening first, so leaving doesn't look like being removed
      try { await ctx.store.removeMember(ctx.me.email, ctx.S); } catch (e) { startData(); return toast(`Couldn’t leave: ${esc(e.code || e.message)}`); }
      leaveLocally(); resolveSpace();
    });
  },

  /* invite links (personal) */
  async 'new-invite'() {
    try { const code = await ctx.store.makeInvite(); invitesData = null; coreActions['share-invite']({ dataset: { code } }); render(); }
    catch (e) { toast(`Couldn’t make one: ${esc(e.code || e.message)}`); }
  },
  async 'share-invite'(el) {
    const url = `${appLink()}?invite=${el.dataset.code}`;
    const text = `Join me on ${APP.name}: ${url}`;
    if (navigator.share) { try { await navigator.share({ title: APP.name, text }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    copyText(text, 'Invite link copied');
  },
  async 'cancel-code-invite'(el) { await ctx.store.cancelCodeInvite(el.dataset.code).catch(() => {}); invitesData = null; render(); },

  /* admin */
  admin() { openSheet({ type: 'admin' }); loadAdmin(); },
  async 'new-code'() { try { const code = await ctx.store.newCode(); await loadAdmin(); toast(`New code: ${esc(code)}`); } catch (e) { toast(`Couldn’t make a code: ${esc(e.code || e.message)}`); } },
  'share-code'(el) {
    const code = el.dataset.code;
    copyText(def.messages?.code?.(code) || `You're invited to ${APP.name}!\n\n1. Open this link on your phone: ${appLink()}\n2. Sign in\n3. Tap "Start a ${APP.spaceWord}" and enter your code: ${code}\n\nThe code works once.`, 'Invite message copied. Paste it into WhatsApp or an email.');
  },
  'copy-invite-msg'(el) {
    const email = el.dataset.email, name = ctx.S.name || `our ${APP.spaceWord}`;
    copyText(def.messages?.invite?.(email, ctx.S) || `I've added you to ${name} on ${APP.name}!\n\n1. Open this link on your phone: ${appLink()}\n2. Sign in using ${email}\n3. Tap "Join ${name}"`, 'Invite message copied. Paste it into WhatsApp or an email.');
  },
  'publish-starter'() {
    openConfirm('Share yours as the starter?', `New ${WORDS} will be able to start with a copy. Ones already set up aren’t affected.`, 'Share it', async () => {
      try { await ctx.store.publishStarter(def.starter.toDoc(ctx.S)); toast('Starter updated'); } catch (e) { toast(`Couldn’t share it: ${esc(e.code || e.message)}`); }
      loadAdmin();
    }, { danger: false, back: { type: 'admin' } });
  },
  async 'delete-code'(el) { await ctx.store.deleteCode(el.dataset.code).catch(() => {}); loadAdmin(); },

  /* this phone */
  backup() {
    const blob = new Blob([JSON.stringify(ctx.S, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `${APP.prefix}-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  },
  ...pushActions(ctx, { openSheet, render, paint: () => paintSheet(false) }),
};

function wireEvents() {
  const run = (name, el, ev, data) => {
    const fn = def.actions[name] || coreActions[name];
    if (!fn) return console.warn('No action called', name);
    Promise.resolve(fn(el, ev, data)).catch((e) => { console.error(e); toast(esc(e.friendly || e.message)); });
  };
  const typed = (el) => ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName);
  document.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-action]');
    if (!el || el.tagName === 'FORM' || typed(el)) return;
    ev.preventDefault();
    run(el.dataset.action, el, ev);
  });
  // A text box or dropdown with data-action runs its action when changed (e.g. renaming as you type, then leaving the box)
  document.addEventListener('change', (ev) => {
    const el = ev.target;
    if (el.dataset?.action && typed(el)) run(el.dataset.action, el, ev, el.value);
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && ev.target.dataset?.action && ev.target.tagName === 'INPUT') ev.target.blur();
    if (ev.key === 'Escape') { if (!def.onEscape?.() && ctx.ui.sheet) closeSheet(); }
  });
  // Roll over at midnight, and when the app comes back to the front
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && ctx.S) render(); });
  setInterval(() => { if (ctx.S && !ctx.ui.sheet && document.visibilityState === 'visible') render(); }, 60_000);
  document.addEventListener('submit', (ev) => {
    const form = ev.target.closest('form[data-action]');
    if (!form) return;
    ev.preventDefault();
    run(form.dataset.action, form, ev, Object.fromEntries(new FormData(form)));
  });
}

/* ================================================================== *
 *  Updates: when a new version is published, the service worker downloads it in the
 *  background and a banner offers to reload. It checks again each time the app is reopened.
 * ================================================================== */
function registerUpdates() {
  if (!('serviceWorker' in navigator) || !(location.protocol === 'https:' || location.hostname === 'localhost')) return;
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) showUpdateBanner(); });
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && navigator.onLine) reg.update().catch(() => {}); });
  }).catch(() => {});
}
function showUpdateBanner() {
  if (document.getElementById('update-banner')) return;
  const el = document.createElement('div');
  el.id = 'update-banner'; el.setAttribute('role', 'status');
  el.innerHTML = `<span><b>Update ready</b>A new version of ${esc(APP.name)} has downloaded.</span><button type="button">Update</button>`;
  el.querySelector('button').addEventListener('click', () => location.reload());
  document.body.appendChild(el);
}

export { isIphone };
