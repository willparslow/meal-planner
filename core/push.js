// Push notifications, phone side (optional module). Shared, identical in every app.
// Switched on by APP.push.enabled in app.config.js plus vapidKey in firebase-config.js.
// The sending side is the Cloud Function in /functions; the service worker (sw.js) shows them.
//
// Each person has one pushTokens/{uid} document: which space they're in, their phones'
// notification addresses (tokens), their time zone, and which topics they want.
import { APP } from '../app.config.js';
import { esc, ls, toast, isIphone } from './util.js';

const topics = () => APP.push?.topics || {};
const defaults = () => Object.fromEntries(Object.entries(topics()).map(([k, t]) => [k, t.on !== false]));
const tokenKey = (ctx) => `push:${ctx.me?.uid}`;

/** Is this phone signed up for notifications? */
export const pushIsOn = (ctx) => !!(ctx.me && ls.get(tokenKey(ctx))) && typeof Notification !== 'undefined' && Notification.permission === 'granted';

let prefs = null, busy = false, error = null;

export function pushSettingsRow(ctx, row) {
  return row('notify', 'Notifications', pushIsOn(ctx) ? 'On for this phone' : 'Off');
}

export function pushSheetHTML(ctx) {
  const p = { ...defaults(), ...(prefs || {}) };
  const sw = (k, t) => `<button class="row" data-action="push-pref" data-k="${k}" aria-pressed="${!!p[k]}"><span class="main">${esc(t.label)}<small>${esc(t.hint || '')}</small></span><span class="toggle ${p[k] ? 'on' : ''}" aria-hidden="true"><i></i></span></button>`;
  let inner;
  if (!ctx.store.pushAvailable?.()) inner = '<p>Notifications aren’t set up for this app yet.</p>';
  else if (!('Notification' in window) || !('serviceWorker' in navigator)) {
    inner = isIphone()
      ? `<p>iPhones only allow notifications from the home-screen app. Open ${esc(APP.name)} from its icon on your home screen (Share → Add to Home Screen if it isn’t there yet), then come back here.</p>`
      : '<p>This browser can’t show notifications. Try the home-screen app, or Chrome.</p>';
  } else if (Notification.permission === 'denied') {
    inner = `<p>Notifications are blocked for this app. Turn them on in your phone’s ${isIphone() ? `Settings → Notifications → ${esc(APP.name)}` : 'settings for this app or site'}, then come back here.</p>`;
  } else if (!pushIsOn(ctx)) {
    inner = `<p>Get notifications on this phone for:</p><div class="card">${Object.entries(topics()).map(([k, t]) => `<div class="row static"><span class="main">${esc(t.label)}<small>${esc(t.hint || '')}</small></span></div>`).join('')}</div>
      <button class="btn primary" data-action="push-on" ${busy ? 'disabled' : ''}>${busy ? 'Turning on…' : 'Turn on notifications'}</button>
      ${error ? `<p class="err">${esc(error)}</p>` : ''}`;
  } else {
    inner = `<p>On for this phone. Notify me about…</p><div class="card">${Object.entries(topics()).map(([k, t]) => sw(k, t)).join('')}</div>
      <button class="btn secondary" data-action="push-test">Show a test notification</button>
      <button class="btn ghost danger" data-action="push-off">Turn off on this phone</button>`;
  }
  return `<h2>Notifications</h2>${inner}<p class="hint">You won’t be notified about your own changes. Each phone is set up separately.</p>`;
}

export function pushActions(ctx, { openSheet, render, paint }) {
  return {
    async notify() {
      error = null;
      openSheet({ type: 'notify' });
      if (pushIsOn(ctx)) { const p = await ctx.store.pushPrefs?.(); if (p) { prefs = p; paint(); } }
    },
    async 'push-on'() {
      let perm;
      try { perm = await Notification.requestPermission(); } catch { perm = Notification.permission; }
      if (perm !== 'granted') { error = perm === 'denied' ? 'Notifications were blocked. You can allow them in your phone’s settings.' : 'Notifications weren’t allowed.'; return paint(); }
      busy = true; error = null; paint();
      try {
        prefs = { ...defaults(), ...(prefs || {}) };
        const token = await ctx.store.enablePush(prefs, ctx.spaceId);
        ls.set(tokenKey(ctx), token);
        toast('Notifications on');
      } catch (e) { console.error(e); error = e.friendly || `Couldn’t turn them on: ${e.code || e.message}`; }
      busy = false; paint(); render();
    },
    async 'push-off'() {
      const token = ls.get(tokenKey(ctx));
      ls.del(tokenKey(ctx));
      await ctx.store.disablePush?.(token);
      toast('Notifications off for this phone'); paint(); render();
    },
    'push-pref'(el) {
      const k = el.dataset.k;
      const p = { ...defaults(), ...(prefs || {}) };
      prefs = { ...p, [k]: !p[k] };
      paint();
      ctx.store.setPushPrefs?.(prefs).catch(() => toast('Couldn’t save that. Check your signal.'));
    },
    async 'push-test'() {
      try {
        const reg = await navigator.serviceWorker.ready;
        await reg.showNotification(`${APP.name}: notifications work`, { body: 'This is how they’ll appear.', icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', tag: 'test' });
      } catch (e) { toast(`Couldn’t show one: ${esc(e.message)}`); }
    },
  };
}
