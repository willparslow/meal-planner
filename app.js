// ------------------------------------------------------------------
//  Meal Planner: plan meals, check stock, shop offline.
//  Built on the app template: sign-in, families, invites, syncing, offline,
//  Settings, updates and notifications all come from core/.
//  This file is just the plan, meals, ingredients, stock check and shopping list.
//
//  Data (one document per family, households/{id}):
//    meals:       { [id]: { name, ings: { [ingredientId]: true }, link? } }   link = the recipe it came from
//    ingredients: { [id]: { name, aisle, aka?: { [akaKey]: true } } }   aka = names in recipes we've been told mean this
//    weeks:       { [n]: { days: { Mon: mealId… }, once: { Mon: mealId… }, daily: { [mealId]: true } } }
//                 once = "just this time" changes, cleared when the week's shop is finished
//    aisles:      [names in walking order]
//    shop:        { week, start: 'YYYY-MM-DD' (the Monday that week begins), stock: { [ingId]: true|'bought' }, got: { [id]: when ticked }, extras: { [id]: { name, aisle, by } } }
//    household:   { [h-id]: { name, aisle, need: { by, at }?, bought: { 'YYYY-MM-DD': true } } }   things that aren't in any meal
//    lastEdit:    { by, at }  who last changed the plan, so notifications can skip them
//  plus name, members, memberEmails, pendingInvites (looked after by core/).
// ------------------------------------------------------------------
import { startApp, ctx, update, render, openSheet, closeSheet, refreshSheet, openConfirm, settingsHTML } from './core/framework.js';
import { DEL, esc, rid, slug, toast, ls, plural, cap } from './core/util.js';
import { firebaseConfig, FIREBASE_VERSION } from './firebase-config.js';
import { namesIn, match, guessAisle, akaKey } from './ingredients.js';

// Keys from before the template: keep the family id, so it opens offline straight away
try {
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k?.startsWith('mp.hid:') && !localStorage.getItem(`mp.space:${k.slice(7)}`)) localStorage.setItem(`mp.space:${k.slice(7)}`, localStorage.getItem(k));
  }
} catch { /* private browsing */ }

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const FULL_DAY = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' };
const pencil = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l1-4.5L16.5 4a2 2 0 0 1 3 0l.5.5a2 2 0 0 1 0 3L8.5 19z"/><path d="M14.5 6.5l3 3"/></svg>';
const bin = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9.5 7V4.5h5V7M6 7l1 13h10l1-13M10 11v5.5M14 11v5.5"/></svg>';
const tick = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const uniqueId = (base, taken) => { let id = base, n = 2; while (taken && taken[id]) id = `${base}-${n++}`; return id; };
const byName = (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });

let S = null;   // the family document (same as ctx.S)
const ui = {
  planWeek: null,
  mealsTab: 'meals',
  search: '',        // ingredient search inside a meal
  mealSearch: '',
  homeSearch: '',
  ingSearch: '',     // on the Ingredients screen
  hideGot: ls.get('hideGot') === '1',
};
/** Who changed the plan, for "Tessa changed Wednesday" notifications */
const stamp = () => ({ lastEdit: { by: ctx.me.key, at: Date.now() } });

/* ---------------- starting data ---------------- */
function emptyData() {
  return {
    ingredients: {}, meals: {}, weeks: { 1: { days: {}, daily: {} } },
    aisles: ['Fruit & Veg', 'Meat', 'Fish', 'Dairy', 'Carbs', 'Sauces', 'Breakfast', 'Other'],
    shop: { week: '1', stock: {}, got: {}, extras: {} },
  };
}
/** The starter set new families can copy: meals, ingredients and aisles only, never the plan or list */
function starterFrom(d) {
  return {
    ingredients: d.ingredients || {}, meals: Object.fromEntries(Object.entries(d.meals || {}).map(([id, m]) => [id, { name: m.name, ings: m.ings || {}, ...(m.link ? { link: m.link } : {}) }])),
    aisles: d.aisles || [],
    mealCount: Object.keys(d.meals || {}).length, ingCount: Object.keys(d.ingredients || {}).length,
  };
}

/* ---------------- derived data ---------------- */
function normalize(d) {
  d.household ||= {}; for (const h of Object.values(d.household)) h.bought ||= {};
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
  for (const x of [...Object.values(S.shop.extras), ...Object.values(S.household)]) if (!order.includes(x.aisle || 'Other')) order.push(x.aisle || 'Other');
  return order;
};
/** Meal actually planned for a day: a "just this time" change (weeks.N.once) overrides the regular plan (weeks.N.days) */
function dayMeal(w, d) { const wk = S.weeks[w]; return wk && d in wk.once ? wk.once[d] : wk?.days[d] || ''; }
const mealName = (id) => (id && S.meals[id]?.name) || 'nothing planned';
function weekMealIds(w) {
  const wk = S.weeks[w]; if (!wk) return [];
  // Fixed order (Mon→Sun, then every-day meals A–Z): Firestore doesn't keep map keys in a stable order
  const daily = Object.keys(wk.daily).sort((a, b) => (S.meals[a]?.name || '').localeCompare(S.meals[b]?.name || ''));
  return [...DAYS.map((d) => dayMeal(w, d)).filter(Boolean), ...daily].filter((id) => S.meals[id]);
}
/** The weeks a meal is regularly in (ignoring "just this time" changes) */
const weeksUsing = (mealId) => weekIds().filter((w) => S.weeks[w].daily[mealId] || Object.values(S.weeks[w].days).includes(mealId));
const mealsWith = (ingId) => mealList().filter((m) => m.ings[ingId]);
/* Real dates for the rotation. shop.start is the Monday of the week being shopped for; the other weeks follow it in order. */
const isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fromIso = (t) => { const [y, m, d] = t.split('-').map(Number); return new Date(y, m - 1, d); };
const plusDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const thisMonday = () => { const d = new Date(); return plusDays(d, -((d.getDay() + 6) % 7)); };
const ordinal = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
const dayMonth = (d) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
/** Monday of the week being shopped for. Not set, or forgotten for over a week: assume it's this week. */
function shopStart() {
  const start = S.shop.start && fromIso(S.shop.start);
  return start && isoDate(start) >= isoDate(plusDays(thisMonday(), -7)) ? start : thisMonday();
}
/** Monday of any week in the rotation, the next time it comes round */
function weekStart(w) {
  const ids = weekIds();
  return plusDays(shopStart(), ((ids.indexOf(w) - ids.indexOf(S.shop.week) + ids.length) % ids.length) * 7);
}
const weekRange = (w) => { const m = weekStart(w); return `${dayMonth(m)} to ${dayMonth(plusDays(m, 6))}`; };
/** Start date when choosing a different week to shop for */
function switchStart(w) {
  if (!S.shop.start || fromIso(S.shop.start) <= new Date()) return nextStart();
  // Already moved on to a week that hasn't begun. Going back to the one before it goes back a week too
  const ids = weekIds(), before = ids[(ids.indexOf(S.shop.week) - 1 + ids.length) % ids.length];
  return w === before ? isoDate(plusDays(fromIso(S.shop.start), -7)) : S.shop.start;
}
/** Start date to save when moving on to another week */
function nextStart() {
  if (!S.shop.start) return isoDate([1, 2].includes(new Date().getDay()) ? thisMonday() : plusDays(thisMonday(), 7));
  const next = isoDate(plusDays(fromIso(S.shop.start), 7)), now = isoDate(thisMonday());
  return next > now ? next : now;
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
/** Extras are one-offs. Ticked on an earlier day (got holds when) means bought, even if nobody tapped Done shopping */
const boughtEarlier = (id) => typeof S.shop.got[id] === 'number' && isoDate(new Date(S.shop.got[id])) < isoDate(new Date());
/** Changes that take every ticked extra and household item off the list. Always goes with clearing the ticks, or they'd come back unticked */
const dropBought = () => Object.fromEntries([
  ...Object.keys(S.shop.extras).filter((id) => S.shop.got[id]).map((id) => [`shop.extras.${id}`, DEL]),
  ...Object.keys(S.household).filter((id) => S.shop.got[id]).map((id) => [`household.${id}.need`, DEL])]);
/** Household items: is it on the list, when was it last bought, how often is that, and is it nearly time again? */
const needed = (id) => !!S.household[id]?.need && !boughtEarlier(id);
const DAY_MS = 864e5;
function habit(h) {
  const days = Object.keys(h.bought).sort().slice(-7), last = days.at(-1);
  if (!last) return {};
  const at = (t) => Math.round(fromIso(t).getTime() / DAY_MS);   // rounding keeps the clocks changing from mattering
  const since = Math.max(0, Math.round((fromIso(isoDate(new Date())) - fromIso(last)) / DAY_MS));
  const every = days.length >= 3 ? (at(last) - at(days[0])) / (days.length - 1) : 0;   // needs three buys to be worth trusting
  return { last, since, every, due: every >= 5 && since >= every * 0.8 };
}
function span(days) {   // 10 -> "10 days", 45 -> "6 weeks", 76 -> "2½ months"
  if (days < 14) return plural(Math.max(1, Math.round(days)), 'day');
  if (days < 60) return plural(Math.round(days / 7), 'week');
  const half = Math.round(days / 30.4 * 2) / 2, whole = Math.floor(half);
  return days > 700 ? plural(Math.round(days / 365), 'year') : `${whole}${half > whole ? '½' : ''} months`;
}
const ago = (n) => n === 0 ? 'today' : n === 1 ? 'yesterday' : `${span(n)} ago`;
const isDue = (id) => habit(S.household[id]).due && !needed(id);
function shoppingItems() {
  const items = [];
  for (const [iid, meals] of neededFor(S.shop.week)) {
    if (S.shop.stock[iid]) continue;
    const i = S.ingredients[iid];
    items.push({ id: iid, name: i.name, aisle: i.aisle || 'Other', sub: [...meals].join(', ') });
  }
  for (const [xid, x] of Object.entries(S.shop.extras)) if (!boughtEarlier(xid)) items.push({ id: xid, name: x.name, aisle: x.aisle || 'Other', extra: true });
  for (const [id, h] of Object.entries(S.household)) if (needed(id)) {
    const { since } = habit(h);
    items.push({ id, name: h.name, aisle: h.aisle || 'Other', home: true, sub: since > 0 ? `Last bought ${ago(since)}` : '' });
  }
  return items;
}
function groupByAisle(items) {
  const groups = new Map(aisleOrder().map((a) => [a, []]));
  for (const it of items) groups.get(it.aisle)?.push(it) ?? groups.set(it.aisle, [it]);
  for (const list of groups.values()) list.sort(byName);
  return [...groups].filter(([, list]) => list.length);
}
function addIngredient(name, aisle) {
  const existing = Object.entries(S.ingredients).find(([, i]) => i.name.toLowerCase() === name.toLowerCase());
  if (existing) return existing[0];
  const id = uniqueId(slug(name), S.ingredients);
  update({ [`ingredients.${id}`]: { name, aisle: aisle || 'Other' } });
  return id;
}

/* ---------------- adding a meal from a link ----------------
 * A small Firebase function (functions/extra.js) reads the page, because browsers can't read other websites.
 * ingredients.js works out what each line is; anything it isn't sure about is a question on the review screen. */
const PROBLEMS = {
  'bad-link': 'That doesn’t look like a web address. Copy the link from the recipe’s page and try again.',
  'not-found': 'That page doesn’t exist any more.',
  blocked: 'That website doesn’t let apps read its recipes.',
  'no-recipe': 'I couldn’t find a list of ingredients on that page.',
  'no-answer': 'That website didn’t answer. Try again in a minute.',
  'sign-in': 'Please sign out and in again, then try once more.',
  offline: 'No signal. Reading a recipe needs the internet.',
  'pdf-none': 'I couldn’t find a list of ingredients in that PDF.',
  'pdf-scan': 'That PDF is a picture of the page, so there’s no text to read. Printing the recipe to PDF from its web page should work.',
  'pdf-bad': 'That file wouldn’t open. Check it’s a PDF without a password.',
  'pdf-load': 'The PDF reader didn’t load. Check you have signal and try again.',
  unset: 'Reading recipes isn’t switched on yet.',
};
/** The first web address in some pasted text (sharing often adds words around the link) */
function linkIn(text) {
  const t = text.trim(); const found = t.match(/https?:\/\/[^\s<>"]+/i)?.[0] || (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(t) ? `https://${t}` : '');
  try { return new URL(found).href; } catch { return ''; }
}
const safeLink = (u) => (/^https?:\/\//i.test(u || '') ? u : '');
const siteOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
async function fetchRecipe(url) {
  if (!navigator.onLine) throw { problem: 'offline' };
  const headers = { 'Content-Type': 'application/json' };
  if (ctx.store.kind === 'firebase') {
    const { getAuth } = await import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-auth.js`);
    headers.Authorization = `Bearer ${await getAuth().currentUser.getIdToken()}`;
  }
  let res, body;
  try {
    res = await fetch(`https://europe-west2-${firebaseConfig.projectId}.cloudfunctions.net/readRecipe`, { method: 'POST', headers, body: JSON.stringify({ data: { url } }), signal: AbortSignal.timeout?.(40000) });
    body = await res.json();
  } catch { throw { problem: res?.status === 404 ? 'unset' : 'no-answer' }; }
  if (body.error) throw { problem: PROBLEMS[body.error.message] ? body.error.message : 'no-answer' };
  if (!body.result?.ingredients?.length) throw { problem: 'no-recipe', name: body.result?.name };
  return body.result;
}
const pdfButton = (label, cls) => `<label class="btn ${cls} filebtn">${label}<input type="file" accept="application/pdf,.pdf" data-action="read-pdf"></label>`;
/** Shows the review screen, or what went wrong, in an open recipe sheet */
function showRecipe(sheet, r, problem) {
  const rows = recipeRows(r.ingredients);
  Object.assign(sheet, rows.length ? { state: 'review', name: r.name.replace(/\s+recipe$/i, ''), rows } : { state: 'problem', problem, name: r.name });
}
/** Recipe lines -> rows for the review screen. to = an ingredient id, 'new', 'skip', or null (still to be answered) */
function recipeRows(lines) {
  const rows = [];
  for (const line of lines) for (const name of namesIn(line)) {
    const m = match(name, S.ingredients);
    const twin = rows.find((r) => akaKey(r.name) === akaKey(name) || (m.sure && r.to === m.sure));
    if (twin) { twin.line += ` · ${line}`; continue; }
    rows.push({ name, from: name, line, options: m.ask || [], to: m.sure || (m.ask ? null : 'new'), aisle: guessAisle(name, aisleOrder(), line) });
  }
  return rows;
}

/* ---------------- screens ---------------- */
const segHTML = (buttons, cls = '') => `<div class="seg ${cls}">${buttons}</div>`;
function planView() {
  const weeks = weekIds();
  const w = weeks.includes(ui.planWeek) ? ui.planWeek : (ui.planWeek = S.shop.week);
  const wk = S.weeks[w], mon = weekStart(w), today = isoDate(new Date()), current = w === S.shop.week;
  const daily = Object.keys(wk.daily).filter((id) => S.meals[id]).sort((a, b) => byName(S.meals[a], S.meals[b]));
  return `${segHTML(`${weeks.map((id) => `<button class="${id === w ? 'on' : ''}" data-action="plan-week" data-week="${id}" aria-pressed="${id === w}">Week ${id}${id === S.shop.week ? '<span class="dot"></span><span class="sr">, shopping for this one</span>' : ''}</button>`).join('')}<button class="plus" data-action="add-week" aria-label="Add a week">+</button>`, 'fit')}
    ${current
      ? '<button class="btn primary" data-action="tab" data-tab="stock">Do the stock check</button>'
      : `<button class="btn secondary" data-action="shop-week" data-week="${w}">Shop for week ${w} next</button>`}
    <div class="dates"><span>${weekRange(w)}</span>${current ? '<button class="linkbtn" data-action="dates">Change dates</button>' : ''}</div>
    <div class="card plan">
      ${DAYS.map((d, i) => {
        const date = plusDays(mon, i), once = d in wk.once, id = dayMeal(w, d), meal = S.meals[id];
        return `<div class="day ${isoDate(date) === today ? 'today' : ''} ${once ? 'oneoff' : ''}">
          <button class="daybtn" data-action="open-day" data-week="${w}" data-day="${d}" aria-label="${FULL_DAY[d]} ${ordinal(date.getDate())}: ${esc(mealName(id))}. Change">
            <span class="dname">${d}<small>${ordinal(date.getDate())}</small></span>
            <span class="main"><span class="name ${meal ? '' : 'none'}">${meal ? esc(meal.name) : 'Nothing planned'}</span>${once ? `<span class="sub">Just this time · usually ${esc(mealName(wk.days[d]))}</span>` : ''}</span>
            ${once ? '' : '<span class="chev">›</span>'}</button>
          ${once ? `<button class="linkbtn" data-action="undo-once" data-week="${w}" data-day="${d}" aria-label="Undo the change to ${FULL_DAY[d]}">Undo</button>` : ''}</div>`;
      }).join('')}
      <div class="day every"><span class="dname">Every<small>day</small></span>
        <div class="chips">${daily.map((id) => `<button class="chip" data-action="rm-daily" data-week="${w}" data-id="${esc(id)}" aria-label="Remove ${esc(S.meals[id].name)} from every day">${esc(S.meals[id].name)} <span class="x">×</span></button>`).join('')}
        <button class="chip add" data-action="open-day" data-week="${w}">+ Add</button></div></div>
    </div>
    ${weeks.length > 1 ? `<button class="btn ghost danger small" data-action="del-week" data-week="${w}">Delete week ${w}</button>` : ''}`;
}

function mealsView() {
  const tabs = [['meals', 'Meals'], ['ings', 'Ingredients'], ['settings', 'Settings']];
  const seg = segHTML(tabs.map(([k, l]) => `<button class="${ui.mealsTab === k ? 'on' : ''}" data-action="meals-tab" data-k="${k}" aria-pressed="${ui.mealsTab === k}">${l}</button>`).join(''), 'fit');
  if (ui.mealsTab === 'ings') return seg + ingredientsView();
  if (ui.mealsTab === 'settings') {
    return `${seg}<div class="core-settings"><section><div class="sec"><h2>Your shop</h2></div><div class="card"><button class="row" data-action="aisles"><span class="main">Aisles<small>${esc(aisleOrder().join(', '))}</small></span><span class="chev">›</span></button></div></section>${settingsHTML()}</div>`;
  }
  return `${seg}
    <div class="addbar">
      <input type="search" id="meal-search" placeholder="Search meals or ingredients" autocomplete="off" value="${esc(ui.mealSearch)}">
      <button type="button" data-action="new-meal">+ New</button>
    </div>
    <div id="meal-list">${mealListHTML()}</div>`;
}

function mealListHTML() {
  const q = ui.mealSearch.trim().toLowerCase();
  const all = mealList();
  const rows = all.map((m) => {
    const ings = Object.keys(m.ings).filter((i) => S.ingredients[i]).map((i) => S.ingredients[i].name);
    const byIng = q && !m.name.toLowerCase().includes(q) ? ings.filter((n) => n.toLowerCase().includes(q)) : [];
    return { ...m, n: ings.length, byIng, hit: !q || m.name.toLowerCase().includes(q) || byIng.length };
  }).filter((m) => m.hit);
  if (!all.length) return '<div class="card empty">No meals yet. Tap <b style="display:inline;font-size:inherit">+ New</b> to add one.</div>';
  if (!rows.length) return `<div class="card empty"><b>No meals match “${esc(ui.mealSearch.trim())}”</b><button class="btn secondary" data-action="new-meal">Create “${esc(ui.mealSearch.trim())}” as a new meal</button></div>`;
  return `<div class="card">${rows.map((m) => {
    const ws = weeksUsing(m.id);
    const sub = m.byIng.length ? `uses ${m.byIng.join(', ')}` : `${m.n} ingredient${m.n === 1 ? '' : 's'}${ws.length ? ` · week ${ws.join(', ')}` : ' · not planned'}`;
    return `<button class="row" data-action="open-meal" data-id="${esc(m.id)}"><span class="main"><span class="name">${esc(m.name)}</span>
      <span class="sub">${esc(sub)}</span></span><span class="chev">›</span></button>`;
  }).join('')}</div>`;
}

const aisleCount = (a) => [...Object.values(S.ingredients), ...Object.values(S.household)].filter((i) => (i.aisle || 'Other') === a).length;
const aisleSelect = (id, sel, action, extra = '') => `<select class="pretty" id="${id}" ${action ? `data-action="${action}"` : ''} ${extra}>${[...new Set([...aisleOrder(), sel])].map((a) => `<option ${a === sel ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select>`;

function ingredientsView() {
  return `<div class="addbar">
      <input type="search" id="ings-search" placeholder="Search ingredients" autocomplete="off" value="${esc(ui.ingSearch)}">
      <button type="button" data-action="new-ing">+ New</button>
    </div>
    <div id="ings-list">${ingListHTML()}</div>`;
}
function ingListHTML() {
  const q = ui.ingSearch.trim().toLowerCase();
  const items = Object.entries(S.ingredients).map(([id, i]) => ({ id, name: i.name, aisle: i.aisle || 'Other' })).filter((i) => !q || i.name.toLowerCase().includes(q));
  if (!items.length) return `<div class="card empty">${q ? `<b>No ingredients match “${esc(ui.ingSearch.trim())}”</b><button class="btn secondary" data-action="new-ing">Add “${esc(cap(ui.ingSearch.trim()))}”</button>` : 'No ingredients yet. They’ll appear here as you add meals.'}</div>`;
  return groupByAisle(items).map(([aisle, list]) => `<div class="card"><h3>${esc(aisle)} <span class="count">${list.length}</span></h3>
    ${list.map((i) => { const n = mealsWith(i.id).length; return `<button class="row slim" data-action="open-ing" data-id="${esc(i.id)}"><span class="main"><span class="name">${esc(i.name)}</span></span><span class="aside">${n ? plural(n, 'meal') : 'not used'}</span><span class="chev">›</span></button>`; }).join('')}
  </div>`).join('');
}

function homeView() {
  const all = Object.entries(S.household).map(([id, h]) => ({ id, ...h, ...habit(h) })).sort(byName);
  const q = ui.homeSearch.trim().toLowerCase(), some = all.filter((h) => h.name.toLowerCase().includes(q));
  const row = (h) => {
    const on = needed(h.id);
    return `<div class="row home ${on ? 'on' : ''}"><button class="plain" data-action="open-home" data-id="${esc(h.id)}"><span class="name">${esc(h.name)}</span>
      <span class="sub">${h.last ? `Bought ${ago(h.since)}${h.every ? ` · <span class="nb">usually every ${span(h.every)}</span>` : ''}` : 'Not bought yet'}</span></button>
      <button class="need" data-action="toggle-need" data-id="${esc(h.id)}" aria-pressed="${on}" aria-label="${esc(h.name)}: ${on ? 'on the list, take it off' : 'add to the shopping list'}">${on ? `${tick}On list` : 'Need it'}</button></div>`;
  };
  const due = some.filter((h) => h.due), rest = some.filter((h) => !h.due);
  return `<form class="addbar" data-action="add-home"><input id="new-home" name="name" placeholder="Add an item, e.g. toothpaste" autocomplete="off" enterkeyhint="done"><button>Add</button></form>
    ${all.length > 12 ? `<input type="search" class="search" id="home-search" placeholder="Search household" autocomplete="off" value="${esc(ui.homeSearch)}">` : ''}
    <div id="home-list">${!all.length ? '<div class="card empty"><b>Things you buy now and then</b>Toothpaste, washing powder, bin bags. Add them once, then tap <b class="in">Need it</b> when you’re running low and they’ll go on the shopping list.</div>' : ''}
    ${due.length ? `<div class="card due"><h3>Might be running low</h3>${due.map(row).join('')}</div>` : ''}
    ${rest.length ? `<div class="card">${due.length ? '<h3>Everything else</h3>' : ''}${rest.map(row).join('')}</div>` : ''}
    ${all.length && !some.length ? '<div class="card empty">Nothing matches that.</div>' : ''}</div>`;
}

function stockView() {
  const w = S.shop.week;
  const items = [...neededFor(w)].map(([id, meals]) => ({ id, name: S.ingredients[id].name, aisle: S.ingredients[id].aisle || 'Other', sub: [...meals].join(', ') }));
  if (!items.length) {
    return `<div class="card empty"><b>Nothing to check for week ${w}</b>Add some meals to the plan first.<button class="btn primary" data-action="tab" data-tab="plan">Go to the plan</button></div>`;
  }
  const have = items.filter((i) => S.shop.stock[i.id]).length;
  return `<div class="tally"><span><b>${items.length - have}</b> to buy</span><span><b class="ok">${have}</b> in stock</span>${have ? '<button class="linkbtn" data-action="reset-stock">Start again</button>' : ''}</div>
    ${groupByAisle(items).map(([aisle, list]) => `<div class="card"><h3>${esc(aisle)}</h3>
      ${list.map((i) => { const h = S.shop.stock[i.id], t = !h && S.shop.got[i.id]; return `<button class="row ${h ? 'have' : ''}" data-action="toggle-stock" data-id="${esc(i.id)}" aria-pressed="${!!h}">
        <span class="main"><span class="name">${esc(i.name)}</span><span class="sub">${esc(i.sub)}</span></span><span class="pill ${t ? 'in' : ''}">${h ? (h === 'bought' ? 'Bought' : 'Got it') : t ? 'In trolley' : 'Need'}</span></button>`; }).join('')}
    </div>`).join('')}
    <button class="btn primary" data-action="tab" data-tab="shop">See the shopping list</button>`;
}

function shopView() {
  const items = shoppingItems();
  const got = items.filter((i) => S.shop.got[i.id]).length;
  const pct = items.length ? Math.round((got / items.length) * 100) : 0;
  const visible = ui.hideGot ? items.filter((i) => !S.shop.got[i.id]) : items;
  const names = Object.values(S.ingredients).map((i) => i.name).sort();
  const all = items.length > 0 && got === items.length;
  const list = groupByAisle(visible).map(([aisle, list]) => {
    const left = list.filter((i) => !S.shop.got[i.id]).length;
    return `<div class="card"><h3>${esc(aisle)} <span class="count">${left ? `${left} left` : 'done'}</span></h3>
      ${list.map((i) => { const g = !!S.shop.got[i.id]; return `<div class="row item ${g ? 'got' : ''}" data-action="toggle-got" data-id="${esc(i.id)}" role="checkbox" aria-checked="${g}" aria-label="${esc(i.name)}" tabindex="0">
        <span class="tick">${tick}</span><span class="main"><span class="name">${esc(i.name)}</span>${i.sub || i.extra ? `<span class="sub">${i.extra ? 'Extra' : esc(i.sub)}</span>` : ''}</span>
        ${i.extra || i.home ? `<button class="rm" data-action="rm-extra" data-id="${esc(i.id)}" aria-label="Remove ${esc(i.name)}">×</button>` : ''}</div>`; }).join('')}
    </div>`; }).join('');
  const done = got ? `<button class="btn primary" data-action="shop-done">Done shopping</button>
      <p class="note">Marks the ${got === 1 ? 'ticked item' : `${got} ticked items`} as bought, so ${got === 1 ? 'it' : 'they'} won’t be on your next list this week.</p>` : '';
  return `<form class="addbar" data-action="add-extra"><input id="new-extra" name="name" list="ing-names" placeholder="Add something else…" autocomplete="off" enterkeyhint="done"><button>Add</button></form>
    <datalist id="ing-names">${names.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
    ${items.length ? `<div class="trolley"><div class="progress-label"><span><b>${got}</b> of ${items.length} in the trolley</span>${got ? `<button class="linkbtn" data-action="hide-got">${ui.hideGot ? 'Show ticked' : 'Hide ticked'}</button>` : ''}</div>
      <div class="progress"><i style="width:${pct}%"></i></div></div>` : ''}
    ${all ? `<div class="card done-banner"><b>That’s everything</b>${done}</div>` : ''}
    ${items.length ? list : `<div class="card empty"><b>Nothing to buy</b>${neededFor(S.shop.week).size ? 'You’ve got everything for this week. Add any extras above.' : 'Add meals to the plan, or extras above.'}</div>`}
    ${all ? '' : done}
    <button class="btn ${got ? 'ghost' : 'secondary'}" data-action="finish">Start next week…</button>`;
}

/* ---------------- sheets ---------------- */
function pickerHTML(mealId) {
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

function dayListHTML(m) {
  const q = (m.q || '').trim(), wk = S.weeks[m.w]; if (!wk) return '';
  const now = m.d ? dayMeal(m.w, m.d) : null;
  const rows = mealList().filter((x) => (m.d || !wk.daily[x.id]) && x.name.toLowerCase().includes(q.toLowerCase()));
  const row = (id, name, sub, on) => `<button class="row slim pick ${on ? 'on' : ''}" data-action="pick-meal" data-to="${esc(id)}" aria-pressed="${on}"><span class="main"><span class="name ${id ? '' : 'none'}">${esc(name)}</span></span>${sub ? `<span class="aside">${esc(sub)}</span>` : ''}${on ? `<span class="box">${tick}</span>` : ''}</button>`;
  const list = rows.map((x) => row(x.id, x.name, m.d ? DAYS.filter((d) => d !== m.d && dayMeal(m.w, d) === x.id).join(', ') : '', x.id === now));
  if (m.d && !q) list.unshift(row('', 'Nothing planned', '', !S.meals[now]));
  const exact = mealList().some((x) => x.name.toLowerCase() === q.toLowerCase());
  return `${list.length ? `<div class="card">${list.join('')}</div>` : ''}${q && !exact ? `<button class="btn secondary" data-action="pick-new">Add “${esc(cap(q))}” as a new meal</button>` : ''}`;
}

const sheets = {
  meal(m) {
    const meal = S.meals[m.id]; if (!meal) return '<p>That meal has been deleted.</p>';
    const sel = Object.keys(meal.ings).filter((i) => S.ingredients[i]).map((id) => ({ id, ...S.ingredients[id] })).sort(byName);
    return `<div class="sheet-head split"><button type="button" class="edit bin" data-action="del-meal" data-id="${esc(m.id)}" aria-label="Delete this meal">${bin}</button><button class="done" data-action="meal-done">Done</button></div>
      <div class="name-row"><input class="title-input" id="meal-name" data-action="rename-meal" data-id="${esc(m.id)}" value="${esc(meal.name)}" aria-label="Meal name" autocomplete="off" enterkeyhint="done"><button type="button" class="edit" data-action="edit-name" aria-label="Change the name">${pencil}</button></div>
      ${safeLink(meal.link) ? `<a class="recipe-link" href="${esc(meal.link)}" target="_blank" rel="noopener noreferrer">View recipe <span>${esc(siteOf(meal.link))}</span></a>` : ''}
      <div class="chips" style="padding:0 0 12px">${sel.length ? sel.map((i) => `<button class="chip" data-action="toggle-meal-ing" data-id="${esc(i.id)}">${esc(i.name)} <span class="x">×</span></button>`).join('') : '<span class="note">No ingredients yet. Tick some below.</span>'}</div>
      <input type="search" class="search" id="ing-search" placeholder="Find or add an ingredient" autocomplete="off" value="${esc(ui.search)}">
      <div id="ing-picker">${pickerHTML(m.id)}</div>`;
  },
  /** Choose a meal for a day, or (no m.d) one to have every day */
  day(m) {
    const id = m.d && dayMeal(m.w, m.d), meal = S.meals[id];
    const date = m.d && plusDays(weekStart(m.w), DAYS.indexOf(m.d));
    return `<div class="sheet-head"><h2>${m.d ? `${FULL_DAY[m.d]} ${ordinal(date.getDate())}` : 'Every day'}</h2><button class="done ghosty" data-action="close-sheet">Close</button></div>
      ${meal ? `<div class="card now"><span class="main"><small>Planned</small><b>${esc(meal.name)}</b></span>${safeLink(meal.link) ? `<a class="recipe-link plainlink" href="${esc(meal.link)}" target="_blank" rel="noopener noreferrer">Recipe</a>` : ''}<button class="linkbtn" data-action="open-meal" data-id="${esc(id)}">Ingredients</button></div>` : ''}
      <input type="search" class="search" id="day-search" data-draft="q" placeholder="${meal ? 'Change to…' : 'Search meals'}" aria-label="Search meals" autocomplete="off" value="${esc(m.q || '')}">
      <div id="day-list">${dayListHTML(m)}</div>`;
  },
  dates() {
    const now = isoDate(shopStart());
    return `<h2>When does week ${esc(S.shop.week)} start?</h2><p class="lead">The other weeks follow on from it.</p>
      <div class="card">${[-7, 0, 7].map((n) => { const d = plusDays(thisMonday(), n), on = isoDate(d) === now; return `<button class="row pick ${on ? 'on' : ''}" data-action="set-start" data-to="${isoDate(d)}" aria-pressed="${on}"><span class="box">${tick}</span><span class="main"><span class="name">Monday ${dayMonth(d)}</span><span class="sub">${n < 0 ? 'Last week' : n ? 'Next week' : 'This week'}</span></span></button>`; }).join('')}</div>`;
  },
  /** Add an ingredient, or change one (m.id) */
  ing(m) {
    const used = m.id ? mealsWith(m.id).map((x) => x.name) : [];
    if (m.id && !S.ingredients[m.id]) return '<p>That ingredient has been deleted.</p>';
    return `<form data-action="save-ing"><h2>${m.id ? 'Ingredient' : 'New ingredient'}</h2>
      <label class="fl" for="ing-name">Name</label><input class="search" id="ing-name" name="name" data-draft="name" value="${esc(m.name)}" autocomplete="off" enterkeyhint="done" required>
      <label class="fl" for="ing-aisle">Aisle</label>${aisleSelect('ing-aisle', m.aisle, '', 'name="aisle" data-draft="aisle"')}
      ${m.id ? `<p class="note">${used.length ? `Used in ${esc(used.join(', '))}.` : 'Not used in any meals.'}</p>` : ''}
      <button class="btn primary">${m.id ? 'Save' : 'Add ingredient'}</button></form>
      ${m.id ? `<button class="btn ghost danger" data-action="del-ing" data-id="${esc(m.id)}">Delete</button>` : ''}`;
  },
  /** A household item: name, aisle and when it's been bought */
  home(m) {
    const h = S.household[m.id]; if (!h) return '<p>That item has been deleted.</p>';
    const days = Object.keys(h.bought).sort().reverse(), { every, due } = habit(h), today = isoDate(new Date());
    const nice = (t) => fromIso(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(t.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) });
    return `<form data-action="save-home"><h2>Household item</h2>
      <label class="fl" for="home-name">Name</label><input class="search" id="home-name" name="name" data-draft="name" value="${esc(m.name)}" autocomplete="off" enterkeyhint="done" required>
      <label class="fl" for="home-aisle">Aisle</label>${aisleSelect('home-aisle', m.aisle, '', 'name="aisle" data-draft="aisle"')}
      <button class="btn primary">Save</button></form>
      <div class="card hist"><h3>Bought</h3>
        <p class="note">${every ? `Usually every ${span(every)}.${due ? ' It could be time for more.' : ''}` : days.length ? `After ${plural(3 - days.length, 'more shop')}, I’ll show how often you buy it.` : 'Tick it off on the shopping list and the date is saved here.'}</p>
        ${days.length ? `<div class="chips">${days.slice(0, 8).map((t) => `<button class="chip" data-action="rm-bought" data-id="${esc(m.id)}" data-day="${t}" aria-label="Remove ${nice(t)}">${nice(t)} <span class="x">×</span></button>`).join('')}</div>` : ''}
        <form class="past" data-action="add-bought"><label for="home-day">Bought another day?</label><input type="date" class="field" id="home-day" name="day" data-draft="day" max="${today}" value="${esc(m.day || '')}" required><button class="linkbtn">Add</button></form></div>
      <button class="btn ghost danger" data-action="del-home" data-id="${esc(m.id)}">Delete</button>`;
  },
  aisles() {
    const order = aisleOrder(), used = aisleCount;
    return `<div class="sheet-head"><h2>Aisles</h2><button class="done" data-action="close-sheet">Done</button></div>
      <p class="lead">Put them in the order you walk round the shop. Your lists follow it.</p>
      <div class="card">${order.map((a, i) => `<div class="ing-row"><input class="field" id="aisle-${i}" data-action="rename-aisle" data-old="${esc(a)}" value="${esc(a)}" aria-label="Aisle name" autocomplete="off">
        ${used(a) ? `<span class="note">${used(a)}</span>` : `<button class="iconbtn" data-action="del-aisle" data-i="${i}" aria-label="Delete ${esc(a)}">✕</button>`}
        <button class="iconbtn" data-action="aisle-up" data-i="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Move ${esc(a)} up">↑</button>
        <button class="iconbtn" data-action="aisle-down" data-i="${i}" ${i === order.length - 1 ? 'disabled' : ''} aria-label="Move ${esc(a)} down">↓</button></div>`).join('')}</div>
      <form class="addbar" data-action="add-aisle"><input id="new-aisle" name="name" data-draft="name" value="${esc(ctx.ui.sheet.name || '')}" placeholder="New aisle, e.g. Frozen" autocomplete="off"><button>Add</button></form>
      <p class="note">You can delete an aisle once nothing is in it.</p>`;
  },
  'day-change'(m) {
    const usual = S.weeks[m.w]?.days[m.d] || '';
    return `<h2>${FULL_DAY[m.d]}, week ${esc(m.w)}</h2>
      <p class="lead">Change ${esc(mealName(dayMeal(m.w, m.d)))} to <b>${esc(mealName(m.to))}</b>?</p>
      <button class="btn primary" data-action="day-once">Just this time</button>
      <button class="btn secondary" data-action="day-always">Every time week ${esc(m.w)} comes round</button>
      <p class="note">“Just this time” goes back to ${esc(mealName(usual))} when you start the next week.</p>
      <button class="btn ghost" data-action="close-sheet">Cancel</button>`;
  },
  'new-meal'(m) {
    return `<form data-action="add-meal"><h2>New meal</h2>
      <input class="search" id="new-meal-name" name="name" placeholder="Meal name, e.g. Lasagne" autocomplete="off" value="${esc(m.name || '')}" enterkeyhint="done">
      <button class="btn primary">Create and add ingredients</button></form>
      <p class="or"><span>or</span></p>
      <form data-action="read-link"><h2>Add from a recipe link</h2>
      <input class="search" id="recipe-url" name="url" type="text" inputmode="url" placeholder="Paste the link here" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="go">
      <button class="btn secondary">Read the recipe</button></form>
      <p class="or"><span>or</span></p>
      ${pdfButton('Choose a recipe PDF', 'secondary')}
      <p class="note">For sites that won’t let the app read their link: print the recipe, save it as a PDF, then choose it here.</p>`;
  },
  recipe(m) {
    if (m.state === 'reading') return `<div class="reading" role="status"><div class="spinner"></div><h2>Reading the recipe…</h2><p class="note">${esc(m.file || siteOf(m.url))}</p></div>`;
    if (m.state === 'problem') {
      return `<h2>Couldn’t read that one</h2><p class="lead">${PROBLEMS[m.problem]}</p>
        ${m.file ? pdfButton('Choose another PDF', 'primary') : `${pdfButton('Use a PDF of it instead', 'primary')}<button class="btn secondary" data-action="retry-link">Try the link again</button>`}
        ${!m.url ? '' : '<button class="btn secondary" data-action="link-only">Save the link and add ingredients myself</button>'}`;
    }
    const at = (test) => m.rows.map((r, i) => ({ ...r, i })).filter(test);
    const asking = at((r) => r.to === null), known = at((r) => S.ingredients[r.to]), fresh = at((r) => r.to === 'new'), out = at((r) => r.to === 'skip');
    const allIngs = Object.entries(S.ingredients).map(([id, i]) => ({ id, name: i.name })).sort(byName);
    const line = (r) => `<span class="sub wrap">${esc(r.line)}</span>`;
    const answer = (r, to, label, cls = '') => `<button class="chip ${cls}" data-action="row-to" data-i="${r.i}" data-to="${esc(to)}">${esc(label)}</button>`;
    return `<div class="sheet-head"><input class="title-input" id="recipe-name" data-action="recipe-name" value="${esc(m.name)}" placeholder="Meal name" aria-label="Meal name" autocomplete="off" enterkeyhint="done"><button type="button" class="edit" data-action="edit-name" aria-label="Change the name">${pencil}</button><button class="done ghosty" data-action="close-sheet">Cancel</button></div>
      <p class="note" style="margin:0 0 14px">From ${esc(m.file || siteOf(m.url))}. Check the ingredients, then save.</p>
      ${asking.length ? `<div class="card ask"><h3>Is this one of yours? <span class="count">${asking.length} to answer</span></h3>
        ${asking.map((r) => `<div class="q"><span class="name">${esc(r.name)}</span>${line(r)}<div class="chips">
          ${r.options.filter((id) => S.ingredients[id]).map((id) => answer(r, id, S.ingredients[id].name)).join('')}
          <span class="chip add">Another of mine…<select data-action="row-pick" data-i="${r.i}" aria-label="Choose which ingredient ${esc(r.name)} is"><option value="">Choose</option>${allIngs.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select></span>
          ${answer(r, 'new', 'No, it’s new', 'alt')}${answer(r, 'skip', 'Leave it out', 'alt')}</div></div>`).join('')}</div>` : ''}
      ${known.length ? `<div class="card"><h3>Already on your list <span class="count">${known.length}</span></h3>
        ${known.map((r) => `<div class="row rec"><span class="main"><span class="name">${esc(S.ingredients[r.to].name)}</span>${line(r)}</span><button class="link" data-action="row-ask" data-i="${r.i}" aria-label="Change ${esc(S.ingredients[r.to].name)}">Change</button></div>`).join('')}</div>` : ''}
      ${fresh.length ? `<div class="card"><h3>New to your list <span class="count">${fresh.length}</span></h3>
        ${fresh.map((r) => `<div class="recnew"><div class="line"><input class="field" id="rec-name-${r.i}" data-action="row-name" data-i="${r.i}" value="${esc(r.name)}" aria-label="Ingredient name" autocomplete="off">
          ${aisleSelect(`rec-aisle-${r.i}`, r.aisle, 'row-aisle', `data-i="${r.i}" aria-label="Aisle for ${esc(r.name)}"`)}</div>
          <div class="line">${line(r)}<button class="link" data-action="row-ask" data-i="${r.i}" aria-label="Change ${esc(r.name)}">Change</button></div></div>`).join('')}</div>` : ''}
      ${out.length ? `<div class="card"><h3>Left out <span class="count">${out.length}</span></h3>
        ${out.map((r) => `<div class="row rec"><span class="main"><span class="name">${esc(r.name)}</span></span><button class="link" data-action="row-ask" data-i="${r.i}" aria-label="Put ${esc(r.name)} back">Put back</button></div>`).join('')}</div>` : ''}
      <div class="savebar"><button class="btn primary" data-action="save-recipe" ${asking.length ? 'disabled' : ''}>${asking.length ? `${plural(asking.length, 'question')} left to answer` : 'Save meal'}</button></div>`;
  },
  finish() {
    const left = shoppingItems().filter((i) => (i.extra || i.home) && !S.shop.got[i.id]).length;
    const weeks = weekIds(); const next = weeks[(weeks.indexOf(S.shop.week) + 1) % weeks.length];
    return `<h2>Start next week?</h2><p class="lead">This clears the stock check, the ticks and this week’s one-off meals.${left ? ` ${left === 1 ? 'The extra or household item you haven’t bought carries' : `The ${left} extras and household items you haven’t bought carry`} over.` : ''}</p>
      <label class="fl" for="next-week">Next shop is for</label>
      <select class="pretty" id="next-week">${weeks.map((w) => `<option value="${w}" ${w === next ? 'selected' : ''}>Week ${w}</option>`).join('')}</select></label>
      <button class="btn primary" data-action="finish-ok">Start next week</button>
      <button class="btn ghost" data-action="close-sheet">Not yet</button>`;
  },
};

/* ---------------- buttons, boxes and forms ---------------- */
function moveAisle(i, dir) {
  const order = aisleOrder(); const j = i + dir;
  if (j < 0 || j >= order.length) return;
  [order[i], order[j]] = [order[j], order[i]];
  update({ aisles: order });
}

const actions = {
  'plan-week'(el) { ui.planWeek = el.dataset.week; render(); },
  dates() { openSheet({ type: 'dates' }); },
  'set-start'(el) { closeSheet(); update({ 'shop.start': el.dataset.to }); },
  'open-day'(el) { openSheet({ type: 'day', w: el.dataset.week, d: el.dataset.day || null, q: '' }); },
  'pick-meal'(el) {
    const { w, d } = ctx.ui.sheet, to = el.dataset.to, wk = S.weeks[w]; if (!wk) return closeSheet();
    if (!d) { closeSheet(); return update({ [`weeks.${w}.daily.${to}`]: true, ...stamp() }); }
    if (to === (S.meals[dayMeal(w, d)] ? dayMeal(w, d) : '')) return closeSheet();
    if (d in wk.once && to === (wk.days[d] || '')) { closeSheet(); return update({ [`weeks.${w}.once.${d}`]: DEL, ...stamp() }); }   // picked the usual meal again
    openSheet({ type: 'day-change', w, d, to });
  },
  'pick-new'() {
    const m = ctx.ui.sheet, name = cap(m.q.trim()), id = uniqueId(slug(name), S.meals);
    const ch = { [`meals.${id}`]: { name, ings: {} } };
    if (!m.d) { closeSheet(); return update({ ...ch, [`weeks.${m.w}.daily.${id}`]: true, ...stamp() }); }
    update(ch); S.meals[id] ||= { name, ings: {} };   // shown straight away in the question below
    openSheet({ type: 'day-change', w: m.w, d: m.d, to: id });
  },
  'add-week'() {
    const id = String(Math.max(0, ...weekIds().map(Number)) + 1);
    update({ [`weeks.${id}`]: { days: {}, daily: {} } }); ui.planWeek = id; toast(`Week ${id} added`);
  },
  'del-week'(el) {
    const w = el.dataset.week;
    openConfirm(`Delete week ${w}?`, 'Its meals are removed from the plan. The meals themselves are kept.', 'Delete week', () => {
      const ch = { [`weeks.${w}`]: DEL };
      if (S.shop.week === w) {
        const ids = weekIds();
        Object.assign(ch, { 'shop.week': ids[(ids.indexOf(w) + 1) % ids.length], 'shop.stock': {}, 'shop.got': {}, ...dropBought() });
      }
      ui.planWeek = null; update(ch);
    });
  },
  'rm-daily'(el) { update({ [`weeks.${el.dataset.week}.daily.${el.dataset.id}`]: DEL, ...stamp() }); },
  'shop-week'(el) {
    const w = el.dataset.week; if (w === S.shop.week) return;
    const start = switchStart(w), mon = fromIso(start);
    const used = Object.keys(S.shop.stock).length || Object.keys(S.shop.got).length;
    openConfirm(`Shop for week ${w}?`, `It’ll run from ${dayMonth(mon)} to ${dayMonth(plusDays(mon, 6))}.${used ? ' This clears the current stock check and ticks. Extras and household items you haven’t bought are kept.' : ''}`, `Shop for week ${w}`, () => {
      update({ 'shop.week': w, 'shop.start': start, 'shop.stock': {}, 'shop.got': {}, ...dropBought(), ...stamp() }); ui.planWeek = w; toast(`Shopping for week ${w}`);
    }, { danger: false });
  },
  'meals-tab'(el) { ui.mealsTab = el.dataset.k; render(); scrollTo(0, 0); },
  aisles() { openSheet({ type: 'aisles' }); },
  'open-ing'(el) { const i = S.ingredients[el.dataset.id]; if (i) openSheet({ type: 'ing', id: el.dataset.id, name: i.name, aisle: i.aisle || 'Other' }); },
  'new-ing'() { const q = ui.ingSearch.trim(); openSheet({ type: 'ing', name: Object.values(S.ingredients).some((i) => i.name.toLowerCase().includes(q.toLowerCase())) ? '' : cap(q), aisle: q ? guessAisle(q, aisleOrder()) : 'Other' }); if (!ctx.ui.sheet.name) document.getElementById('ing-name').focus(); },
  'new-meal'() {
    const q = ui.mealSearch.trim();
    const matches = q && mealList().some((m) => m.name.toLowerCase().includes(q.toLowerCase()));
    openSheet({ type: 'new-meal', name: matches ? '' : cap(q) });
  },
  /* from a recipe link */
  async 'read-link'(form, ev, f) {
    const url = linkIn(f.url);
    const sheet = { type: 'recipe', url, typed: f.url, state: url ? 'reading' : 'problem', problem: 'bad-link' };
    if (!f.url.trim()) return;
    document.activeElement?.blur();
    openSheet(sheet);
    if (!url) return;
    try {
      const r = await fetchRecipe(url);
      showRecipe(sheet, r, 'no-recipe');
    } catch (e) {
      if (!e.problem) console.error(e);
      Object.assign(sheet, { state: 'problem', problem: e.problem || 'no-answer', name: e.name && e.problem ? e.name : '' });
    }
    if (ctx.ui.sheet === sheet) refreshSheet();   // unless it's been closed meanwhile
  },
  async 'read-pdf'(el) {
    const file = el.files?.[0]; if (!file) return;
    const before = ctx.ui.sheet;   // a link that couldn't be read is kept, so the meal still has View recipe
    const sheet = { type: 'recipe', state: 'reading', file: file.name || 'your PDF', url: before?.type === 'recipe' ? before.url : linkIn(document.getElementById('recipe-url')?.value || ''), typed: before?.typed || '' };
    openSheet(sheet);
    let reader;
    try { reader = await import('./recipe-pdf.js'); await reader.loadReader(); } catch (e) { console.error(e); Object.assign(sheet, { state: 'problem', problem: 'pdf-load' }); }
    if (sheet.state === 'reading') {
      try { const r = await reader.readPdf(file); showRecipe(sheet, r, r.scanned ? 'pdf-scan' : 'pdf-none'); }
      catch (e) { console.error(e); Object.assign(sheet, { state: 'problem', problem: 'pdf-bad' }); }
    }
    if (ctx.ui.sheet === sheet) refreshSheet();
  },
  'retry-link'() { const t = ctx.ui.sheet.typed; openSheet({ type: 'new-meal' }); document.getElementById('recipe-url').value = t; },
  'link-only'() {
    const { url, name } = ctx.ui.sheet; const title = (name || `Recipe from ${siteOf(url)}`).replace(/\s+recipe$/i, '');
    const id = uniqueId(slug(title), S.meals);
    ui.mealSearch = ''; ui.search = '';
    update({ [`meals.${id}`]: { name: title, ings: {}, link: url } });
    openSheet({ type: 'meal', id });
  },
  'recipe-name'(el, ev, v) { ctx.ui.sheet.name = v.trim(); },
  'row-to'(el) { const r = ctx.ui.sheet.rows[el.dataset.i]; r.to = el.dataset.to; r.told = true; refreshSheet(); },
  'row-pick'(el, ev, id) { if (!id) return; const r = ctx.ui.sheet.rows[el.dataset.i]; r.to = id; r.told = true; refreshSheet(); },
  'row-ask'(el) {
    const r = ctx.ui.sheet.rows[el.dataset.i];
    if (S.ingredients[r.to] && !r.options.includes(r.to)) r.options.unshift(r.to);
    r.to = null; refreshSheet();
    document.querySelector('#sheet .panel').scrollTop = 0;   // the questions are at the top
  },
  'row-name'(el, ev, v) { const r = ctx.ui.sheet.rows[el.dataset.i]; if (v.trim()) r.name = v.trim(); else el.value = r.name; },
  'row-aisle'(el, ev, v) { ctx.ui.sheet.rows[el.dataset.i].aisle = v; },
  'save-recipe'() {
    const m = ctx.ui.sheet;
    if (!m.name) { document.getElementById('recipe-name').focus(); return toast('Give the meal a name first'); }
    if (mealList().some((x) => x.name.toLowerCase() === m.name.toLowerCase())) { document.getElementById('recipe-name').focus(); return toast('You already have a meal called that. Change the name to save this one.', 4000); }
    const ch = {}, ings = {}, made = {};
    for (const r of m.rows) {
      if (r.to === 'skip') continue;
      if (r.to !== 'new' && !S.ingredients[r.to]) return refreshSheet();   // deleted on the other phone meanwhile
      let id = r.to; const aka = akaKey(r.from);
      for (const [other, i] of Object.entries(S.ingredients)) if (other !== id && i.aka?.[aka]) ch[`ingredients.${other}.aka.${aka}`] = DEL;   // they've changed their mind
      if (id === 'new') {
        const same = Object.entries({ ...S.ingredients, ...made }).find(([, i]) => i.name.toLowerCase() === r.name.toLowerCase());
        id = same ? same[0] : uniqueId(slug(r.name), { ...S.ingredients, ...made });
        if (!same) { made[id] = { name: r.name, aisle: r.aisle, ...(akaKey(r.name) !== aka ? { aka: { [aka]: true } } : {}) }; ch[`ingredients.${id}`] = made[id]; }
      } else if (r.told) ch[`ingredients.${id}.aka.${aka}`] = true;   // remember the answer
      ings[id] = true;
    }
    const mid = uniqueId(slug(m.name), S.meals);
    ch[`meals.${mid}`] = { name: m.name, ings, ...(m.url ? { link: m.url } : {}) };
    ui.mealSearch = ''; ui.search = '';
    update(ch); closeSheet(); render(); toast(`${esc(m.name)} added`);
  },
  'edit-name'(el) { const box = el.parentElement.querySelector('.title-input'); box.focus(); box.setSelectionRange(box.value.length, box.value.length); },
  // iPhones don't always finish with a text box when a button is tapped, so save the name here as well
  'meal-done'() { const el = document.getElementById('meal-name'); if (el) actions['rename-meal'](el, null, el.value); closeSheet(); render(); },
  'open-meal'(el) { ui.search = ''; openSheet({ type: 'meal', id: el.dataset.id }); },
  'day-once'() {
    const { w, d, to } = ctx.ui.sheet; closeSheet();
    update({ [`weeks.${w}.once.${d}`]: to, ...stamp() });
    toast(`${FULL_DAY[d]}: ${esc(mealName(to))}, just this time`);
  },
  'day-always'() {
    const { w, d, to } = ctx.ui.sheet; closeSheet();
    update({ [`weeks.${w}.days.${d}`]: to || DEL, [`weeks.${w}.once.${d}`]: DEL, ...stamp() });
    toast(`Week ${w} plan updated`);
  },
  'undo-once'(el) { update({ [`weeks.${el.dataset.week}.once.${el.dataset.day}`]: DEL, ...stamp() }); },
  'toggle-meal-ing'(el) {
    const mid = ctx.ui.sheet?.id; if (!mid) return;
    const on = !!S.meals[mid].ings[el.dataset.id];
    const fromSearch = !!ui.search && el.closest('#ing-picker');
    if (fromSearch) ui.search = '';
    update({ [`meals.${mid}.ings.${el.dataset.id}`]: on ? DEL : true });
    if (fromSearch) { refreshSheet(); if (!on) toast(`${esc(S.ingredients[el.dataset.id]?.name)} ticked`); }
  },
  'add-ing-to-meal'(el) {
    const name = ui.search.trim(); if (!name) return;
    const aisle = document.getElementById('new-meal-ing-aisle').value;
    const iid = addIngredient(name, aisle);
    ui.search = '';
    update({ [`meals.${el.dataset.id}.ings.${iid}`]: true });
    toast(`${esc(name)} added`);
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
      closeSheet(); update(ch); render(); toast(`${esc(name)} deleted`);
    }, { back: ctx.ui.sheet });   // Cancel goes back to the meal
  },
  'del-ing'(el) {
    const id = el.dataset.id; const ing = S.ingredients[id];
    const usedIn = Object.values(S.meals).filter((m) => m.ings[id]).map((m) => m.name);
    openConfirm(`Delete ${ing.name}?`, usedIn.length ? `It's used in ${usedIn.join(', ')}. It will be removed from those meals.` : 'It is not used in any meals.', 'Delete', () => {
      const ch = { [`ingredients.${id}`]: DEL };
      for (const [mid, m] of Object.entries(S.meals)) if (m.ings[id]) ch[`meals.${mid}.ings.${id}`] = DEL;
      if (S.shop.stock[id]) ch[`shop.stock.${id}`] = DEL;
      if (S.shop.got[id]) ch[`shop.got.${id}`] = DEL;
      closeSheet(); update(ch); render(); toast(`${esc(ing.name)} deleted`);
    }, { back: ctx.ui.sheet });
  },
  'aisle-up'(el) { moveAisle(+el.dataset.i, -1); },
  'aisle-down'(el) { moveAisle(+el.dataset.i, 1); },
  'del-aisle'(el) { const order = aisleOrder(); order.splice(+el.dataset.i, 1); update({ aisles: order }); },
  'toggle-stock'(el) { const id = el.dataset.id, ch = { [`shop.stock.${id}`]: S.shop.stock[id] ? DEL : true }; if (S.shop.got[id]) ch[`shop.got.${id}`] = DEL; update(ch); },
  'reset-stock'() { openConfirm('Start the stock check again?', 'Everything goes back to “Need”, including things you’ve bought this week.', 'Start again', () => update({ 'shop.stock': {} })); },
  'toggle-got'(el) {
    const id = el.dataset.id;
    navigator.vibrate?.(8);
    const was = S.shop.got[id], ch = { [`shop.got.${id}`]: was ? DEL : Date.now() };
    if (S.household[id]) ch[`household.${id}.bought.${isoDate(was ? new Date(was) : new Date())}`] = was ? DEL : true;   // the date it was bought
    update(ch);
  },
  'rm-extra'(el) { update({ [S.household[el.dataset.id] ? `household.${el.dataset.id}.need` : `shop.extras.${el.dataset.id}`]: DEL, [`shop.got.${el.dataset.id}`]: DEL }); },
  'hide-got'() { ui.hideGot = !ui.hideGot; ls.set('hideGot', ui.hideGot ? '1' : '0'); render(); },
  finish() { openSheet({ type: 'finish' }); },
  // Mid-week shop finished: bought items become "in stock" so the next shop only lists what's still needed
  'shop-done'() {
    // Only what's on the list now: something ticked and then dropped from the plan isn't counted
    const ch = { 'shop.got': {}, ...dropBought() }, bought = shoppingItems().filter((i) => S.shop.got[i.id]);
    if (!bought.length) return;
    for (const i of bought) if (!i.extra && !i.home) ch[`shop.stock.${i.id}`] = 'bought';
    update(ch); toast(`${plural(bought.length, 'item')} bought`); scrollTo(0, 0);
  },
  'finish-ok'() {
    const next = document.getElementById('next-week').value;
    closeSheet();
    const done = S.shop.week;
    update({ 'shop.week': next, 'shop.start': nextStart(), 'shop.stock': {}, 'shop.got': {}, ...dropBought(), [`weeks.${done}.once`]: {}, ...stamp() });
    ui.planWeek = next; toast(`Now shopping for week ${next}`);
  },

  /* household */
  'toggle-need'(el) {
    const id = el.dataset.id; if (!S.household[id]) return;
    if (needed(id)) return update({ [`household.${id}.need`]: DEL, [`shop.got.${id}`]: DEL });
    update({ [`household.${id}.need`]: { by: ctx.me.key, at: Date.now() }, [`shop.got.${id}`]: DEL });
    toast(`${esc(S.household[id].name)} added to the shopping list`);
  },
  'open-home'(el) { const h = S.household[el.dataset.id]; if (h) openSheet({ type: 'home', id: el.dataset.id, name: h.name, aisle: h.aisle || 'Other' }); },
  'rm-bought'(el) { update({ [`household.${el.dataset.id}.bought.${el.dataset.day}`]: DEL }); },
  'del-home'(el) {
    const id = el.dataset.id, name = S.household[id]?.name;
    openConfirm(`Delete ${name}?`, 'Its history goes too.', 'Delete', () => { closeSheet(); update({ [`household.${id}`]: DEL, [`shop.got.${id}`]: DEL }); toast(`${esc(name)} deleted`); }, { back: ctx.ui.sheet });
  },

  /* text boxes and dropdowns (they run when changed) */
  'rename-meal'(el, ev, value) {
    const v = value.trim(), id = el.dataset.id, now = S.meals[id]?.name; if (!now || v === now) return;
    if (!v || mealList().some((m) => m.id !== id && m.name.toLowerCase() === v.toLowerCase())) { el.value = now; if (v) toast(`You already have a meal called ${esc(v)}`, 3500); return; }
    update({ [`meals.${id}.name`]: v });
  },
  'rename-aisle'(el, ev, value) {
    const from = el.dataset.old, to = value.trim();
    if (!to || to === from) { el.value = from; return; }
    const ch = { aisles: [...new Set(aisleOrder().map((a) => (a === from ? to : a)))] };   // the same name as another aisle joins them together
    for (const [id, i] of Object.entries(S.ingredients)) if ((i.aisle || 'Other') === from) ch[`ingredients.${id}.aisle`] = to;
    for (const [id, x] of Object.entries(S.shop.extras)) if ((x.aisle || 'Other') === from) ch[`shop.extras.${id}.aisle`] = to;
    for (const [id, h] of Object.entries(S.household)) if ((h.aisle || 'Other') === from) ch[`household.${id}.aisle`] = to;
    update(ch);
  },

  /* forms */
  'add-meal'(form, ev, f) {
    const name = f.name.trim(); if (!name) return;
    const existing = mealList().find((m) => m.name.toLowerCase() === name.toLowerCase());
    ui.mealSearch = ''; ui.search = '';
    if (existing) { openSheet({ type: 'meal', id: existing.id }); return toast(`${esc(existing.name)} already exists`); }
    const id = uniqueId(slug(name), S.meals);
    update({ [`meals.${id}`]: { name, ings: {} } });
    openSheet({ type: 'meal', id });
  },
  'save-ing'(form, ev, f) {
    const { id } = ctx.ui.sheet, name = f.name.trim(); if (!name) return;
    if (Object.entries(S.ingredients).some(([x, i]) => x !== id && i.name.toLowerCase() === name.toLowerCase())) return toast(`You already have ${esc(name)}`, 3000);
    closeSheet(); ui.ingSearch = '';
    if (!id) { addIngredient(name, f.aisle); toast(`${esc(name)} added`); }
    else if (S.ingredients[id]) update({ [`ingredients.${id}.name`]: name, [`ingredients.${id}.aisle`]: f.aisle });
    render();
  },
  'add-home'(form, ev, f) {
    const names = f.name.split(/[,\n]/).map((n) => cap(n.trim())).filter(Boolean); if (!names.length) return;
    const have = new Set(Object.values(S.household).map((h) => h.name.toLowerCase())), ch = {}, made = [];
    for (const name of names) if (!have.has(name.toLowerCase())) { have.add(name.toLowerCase()); made.push(name); ch[`household.h-${rid()}`] = { name, aisle: 'Household', bought: {} }; }
    form.reset(); ui.homeSearch = '';
    if (!made.length) return toast(`${esc(names[0])} is already here`);
    update(ch); toast(made.length === 1 ? `${esc(made[0])} added` : `${made.length} items added`);
  },
  'save-home'(form, ev, f) {
    const { id } = ctx.ui.sheet, name = f.name.trim(); if (!name) return;
    if (Object.entries(S.household).some(([x, h]) => x !== id && h.name.toLowerCase() === name.toLowerCase())) return toast(`You already have ${esc(name)}`, 3000);
    closeSheet(); if (S.household[id]) update({ [`household.${id}.name`]: name, [`household.${id}.aisle`]: f.aisle });
  },
  'add-bought'(form, ev, f) {
    if (!/^\d{4}-\d\d-\d\d$/.test(f.day) || f.day > isoDate(new Date())) return toast('Choose a day that’s been');
    const { id } = ctx.ui.sheet; ctx.ui.sheet.day = ''; form.elements.day.value = ''; document.activeElement?.blur();
    update({ [`household.${id}.bought.${f.day}`]: true });
  },
  'add-aisle'(form, ev, f) {
    const name = f.name.trim(); if (!name) return;
    if (aisleOrder().some((a) => a.toLowerCase() === name.toLowerCase())) return toast('That aisle already exists');
    form.elements.name.value = ''; ctx.ui.sheet.name = '';
    update({ aisles: [...aisleOrder(), name] });
  },
  'add-extra'(form, ev, f) {
    const name = f.name.trim(); if (!name) return;
    form.reset(); document.activeElement?.blur();
    const same = (x) => x.toLowerCase() === name.toLowerCase();
    const [id, known] = Object.entries(S.ingredients).find(([, i]) => same(i.name)) || [];
    const onList = shoppingItems().find((i) => same(i.name));
    if (onList) { if (S.shop.got[onList.id]) update({ [`shop.got.${onList.id}`]: DEL }); return toast(`${esc(onList.name)} is already on the list`); }
    const home = Object.keys(S.household).find((x) => same(S.household[x].name));
    if (home) { update({ [`household.${home}.need`]: { by: ctx.me.key, at: Date.now() }, [`shop.got.${home}`]: DEL }); return toast(`${esc(S.household[home].name)} added from Household`); }
    if (id && S.shop.stock[id] && neededFor(S.shop.week).has(id)) { update({ [`shop.stock.${id}`]: DEL }); return toast(`${esc(known.name)} is back on the list`); }   // they had it, but need more
    update({ [`shop.extras.x${rid()}`]: { name: known ? known.name : cap(name), aisle: known ? known.aisle || 'Other' : guessAisle(name, aisleOrder()), by: ctx.me.key, at: Date.now() } });
  },
};

// Real links inside a sheet (View recipe) should just open; without this the sheet's own tap handling cancels them
document.addEventListener('click', (e) => { if (e.target.closest?.('a.recipe-link')) e.stopPropagation(); }, true);

// Live search as you type (re-renders just the list, so the keyboard stays open)
document.addEventListener('input', (e) => {
  // While checking a recipe, keep names as they're typed
  if (e.target.id === 'recipe-name' && ctx.ui.sheet?.type === 'recipe') ctx.ui.sheet.name = e.target.value.trim();
  if (e.target.dataset?.action === 'row-name' && ctx.ui.sheet?.rows && e.target.value.trim()) ctx.ui.sheet.rows[e.target.dataset.i].name = e.target.value.trim();
  // Remember what's typed or chosen in a pop-up, in case it's redrawn when the other phone changes something
  if (e.target.dataset?.draft && ctx.ui.sheet) ctx.ui.sheet[e.target.dataset.draft] = e.target.value;
  if (e.target.id === 'home-search') { ui.homeSearch = e.target.value; const box = document.createElement('div'); box.innerHTML = homeView(); document.getElementById('home-list').innerHTML = box.querySelector('#home-list').innerHTML; }
  if (e.target.id === 'day-search') document.getElementById('day-list').innerHTML = dayListHTML(ctx.ui.sheet);
  if (e.target.id === 'ings-search') { ui.ingSearch = e.target.value; document.getElementById('ings-list').innerHTML = ingListHTML(); }
  if (e.target.id === 'meal-search') {
    ui.mealSearch = e.target.value;
    const box = document.getElementById('meal-list');
    if (box) box.innerHTML = mealListHTML();
  }
  if (e.target.id === 'ing-search') {
    ui.search = e.target.value;
    const box = document.getElementById('ing-picker');
    if (box && ctx.ui.sheet?.type === 'meal') box.innerHTML = pickerHTML(ctx.ui.sheet.id);
  }
});
document.addEventListener('keydown', (e) => {
  // The shopping list's rows are ticked with Enter or Space too
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[role=checkbox][data-action]')) { e.preventDefault(); e.target.click(); }
  if (e.key === 'Enter' && ['meal-search', 'ings-search', 'day-search', 'home-search'].includes(e.target.id)) e.target.blur();
  // In a meal: Enter ticks the only match, or adds what's typed as a new ingredient
  if (e.key === 'Enter' && e.target.id === 'ing-search' && ctx.ui.sheet?.type === 'meal') {
    e.preventDefault();
    const rows = document.querySelectorAll('#ing-picker [data-action=toggle-meal-ing]');
    if (rows.length === 1) rows[0].click();
    else if (!rows.length && ui.search.trim()) document.querySelector('[data-action=add-ing-to-meal]')?.click();
  }
});

/* ---------------- start ---------------- */
startApp({
  newData(person, { starter, wantsStarter }) {
    const base = emptyData();
    if (wantsStarter && starter) { base.ingredients = starter.ingredients || {}; base.meals = starter.meals || {}; if (starter.aisles?.length) base.aisles = starter.aisles; }
    return base;
  },
  normalize,
  onData(data) { S = data; },
  views: { plan: planView, meals: mealsView, home: homeView, stock: stockView, shop: shopView },
  sheets,
  actions,
  logo: (size) => size === 'big' ? undefined : '',   // no logo in the header; the app icon on sign-in
  pageTitle(tab) {
    const week = `Week ${esc(S.shop.week)} · ${weekRange(S.shop.week)}`;
    if (tab === 'plan') return ['Meal plan', `Shopping for week ${esc(S.shop.week)}`];
    if (tab === 'home') { const n = Object.keys(S.household).filter(needed).length; return ['Household', n ? `${n} on the shopping list` : 'Things that aren’t in a meal']; }
    if (tab === 'stock') return ['Stock check', neededFor(S.shop.week).size ? 'Tap what you’ve already got' : week];
    if (tab === 'shop') return ['Shopping list', week];
    if (ui.mealsTab === 'ings') return ['Ingredients', `${Object.keys(S.ingredients).length} ingredients`];
    if (ui.mealsTab === 'settings') return ['Settings', esc(S.name || '')];
    return ['Meals', `${Object.keys(S.meals).length} meals`];
  },
  tabBadge: (tab) => tab === 'shop' ? shoppingItems().filter((i) => !S.shop.got[i.id]).length : tab === 'home' ? Object.keys(S.household).filter(isDue).length : 0,
  starter: {
    label: 'Starter meals',
    describe: (info) => info?.doc ? `${info.doc.mealCount} meals and ${info.doc.ingCount} ingredients from Will & Tessa’s planner. Edit or delete any of them.` : 'Will & Tessa’s meals and ingredients. Edit or delete any of them.',
    emptyLabel: 'A blank space',
    emptyDescribe: 'Add your own meals and ingredients from scratch.',
    adminHint: 'New families can start with a copy of your meals and ingredients. They never see your plan or shopping list.',
    toDoc: starterFrom,
  },
  messages: {
    invite: (email, fam) => `I've added you to ${fam.name || 'our family'} on Meal Planner, so we can share the meal plan and shopping list!

1. Open this link on your phone: ${location.origin + location.pathname.replace(/index\.html$/, '')}
2. Sign in with Google using ${email}
3. Tap "Join ${fam.name || 'the family'}"
4. Add it to your home screen (Share → Add to Home Screen)`,
  },
});
