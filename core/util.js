// Small helpers every app uses. Shared, identical in every app: change them in the template.
import { APP } from '../app.config.js';

/** Marks a field for deletion in update(): update({ 'items.abc': DEL }) */
export const DEL = Symbol('delete');
const INCK = Symbol('increment');
/** Adds to a number field without clashing with another phone: update({ 'score.will': INC(2) }) */
export const INC = (n) => ({ [INCK]: n });
export const isInc = (v) => !!(v && typeof v === 'object' && INCK in v);
export const incBy = (v) => v[INCK];

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const rid = () => Math.random().toString(36).slice(2, 9);
export const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item';
export const keyOf = (email) => String(email).toLowerCase().replace(/[^a-z0-9]/g, '_');
export const firstName = (s) => String(s || '').trim().split(/\s+/)[0] || 'Someone';
export const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
export const cap = (s) => String(s).replace(/^./, (c) => c.toUpperCase());

/** localStorage that never throws (private browsing, full storage), with this app's prefix on every key */
export const ls = {
  get: (k) => { try { return localStorage.getItem(`${APP.prefix}.${k}`); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(`${APP.prefix}.${k}`, v); } catch {} },
  del: (k) => { try { localStorage.removeItem(`${APP.prefix}.${k}`); } catch {} },
};

/** An error whose message is safe to show to people as it is */
export const appErr = (msg) => Object.assign(new Error(msg), { friendly: msg });

/** Set a dotted path ('a.b.c') in a plain object; used by local mode to mirror Firestore's updateDoc */
export function setPath(obj, path, v) {
  const parts = path.split('.');
  let o = obj;
  for (const p of parts.slice(0, -1)) o = (o[p] && typeof o[p] === 'object') ? o[p] : (o[p] = {});
  const last = parts.at(-1);
  if (v === DEL) delete o[last];
  else if (isInc(v)) o[last] = (Number(o[last]) || 0) + incBy(v);
  else o[last] = v;
}

/** Single-use codes like PLUM-7K2Q9: easy to read out, no 0/O or 1/I */
export function makeCode(words = APP.codeWords || ['PLUM', 'FIG', 'PEAR', 'LIME', 'KIWI', 'MINT', 'SAGE', 'BEAN', 'CORN', 'LEEK', 'OAT', 'BAY']) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const r = crypto.getRandomValues(new Uint32Array(6));
  return `${words[r[0] % words.length]}-${[1, 2, 3, 4, 5].map((i) => chars[r[i] % chars.length]).join('')}`;
}

let toastTimer = null;
export function toast(msg, ms = 2400) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.innerHTML = msg; el.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

/** The app's own address, wherever it's hosted */
export const appLink = () => location.origin + location.pathname.replace(/index\.html$/, '');

export const isIphone = () => /iPhone|iPad|iPod/.test(navigator.userAgent);
