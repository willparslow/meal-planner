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
//    shop:        { week, start: 'YYYY-MM-DD' (the Monday that week begins), stock: { [ingId]: true|'bought' }, got: { [id]: true }, extras: { [id]: { name, aisle, by } } }
//    lastEdit:    { by, at }  who last changed the plan, so notifications can skip them
//  plus name, members, memberEmails, pendingInvites (looked after by core/).
// ------------------------------------------------------------------
import { startApp, ctx, update, render, openSheet, closeSheet, refreshSheet, openConfirm, settingsHTML } from './core/framework.js';
import { DEL, esc, rid, slug, toast, ls, plural } from './core/util.js';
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
/** Meal actually planned for a day: a "just this time" change (weeks.N.once) overrides the regular plan (weeks.N.days) */
function dayMeal(w, d) { const wk = S.weeks[w]; return wk && d in wk.once ? wk.once[d] : wk?.days[d] || ''; }
const mealName = (id) => (id && S.meals[id]?.name) || 'nothing planned';
function weekMealIds(w) {
  const wk = S.weeks[w]; if (!wk) return [];
  // Fixed order (Mon→Sun, then every-day meals A–Z): Firestore doesn't keep map keys in a stable order
  const daily = Object.keys(wk.daily).sort((a, b) => (S.meals[a]?.name || '').localeCompare(S.meals[b]?.name || ''));
  return [...DAYS.map((d) => dayMeal(w, d)).filter(Boolean), ...daily].filter((id) => S.meals[id]);
}
const weeksUsing = (mealId) => weekIds().filter((w) => weekMealIds(w).includes(mealId));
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
function planView() {
  const weeks = weekIds();
  const w = weeks.includes(ui.planWeek) ? ui.planWeek : (ui.planWeek = S.shop.week);
  const wk = S.weeks[w];
  const meals = mealList();
  const opts = (sel) => `<option value="">— Nothing planned —</option>` +
    meals.map((m) => `<option value="${esc(m.id)}" ${m.id === sel ? 'selected' : ''}>${esc(m.name)}</option>`).join('');
  const daily = Object.keys(wk.daily).filter((id) => S.meals[id]);
  const mon = weekStart(w); const today = isoDate(new Date()); const current = w === S.shop.week;
  return `<div class="seg">
      ${weeks.map((id) => `<button class="${id === w ? 'on' : ''}" data-action="plan-week" data-week="${id}">Week ${id}${id === S.shop.week ? '<span class="dot" title="Current shop"></span>' : ''}</button>`).join('')}
      <button data-action="add-week" aria-label="Add a week">+ Week</button>
    </div>
    ${w === S.shop.week
      ? `<button class="btn primary" data-action="tab" data-tab="stock">Do the stock check for week ${w} →</button>`
      : `<button class="btn secondary" data-action="shop-week" data-week="${w}">Shop for week ${w} next</button>`}
    <div class="dates">
      ${current ? '<button class="iconbtn" data-action="move-dates" data-by="-7" aria-label="Move dates back a week">‹</button>' : ''}
      <span>${dayMonth(mon)} to ${dayMonth(plusDays(mon, 6))}</span>
      ${current ? '<button class="iconbtn" data-action="move-dates" data-by="7" aria-label="Move dates on a week">›</button>' : ''}
    </div>
    <div class="card">
      ${DAYS.map((d, i) => {
        const date = plusDays(mon, i);
        const once = d in wk.once; const eff = dayMeal(w, d);
        return `<div class="day ${isoDate(date) === today ? 'today' : ''}"><span class="dname">${d}<small>${ordinal(date.getDate())}</small></span>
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

function mealsView() {
  const tabs = [['meals', 'Meals'], ['ings', 'Ingredients'], ['settings', 'Settings']];
  const seg = `<div class="seg">${tabs.map(([k, l]) => `<button class="${ui.mealsTab === k ? 'on' : ''}" data-action="meals-tab" data-k="${k}">${l}</button>`).join('')}</div>`;
  if (ui.mealsTab === 'ings') return seg + ingredientsView();
  if (ui.mealsTab === 'settings') return seg + aislesView() + `<div class="core-settings">${settingsHTML()}</div>`;
  return `${seg}
    <div class="addbar">
      <input type="search" id="meal-search" placeholder="Search meals or ingredients" autocomplete="off" value="${esc(ui.mealSearch)}">
      <button type="button" data-action="new-meal" style="background:var(--green)">+ New</button>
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

const aisleSelect = (id, sel, action, extra = '') => `<select class="pretty" id="${id}" ${action ? `data-action="${action}"` : ''} ${extra}>${aisleOrder().map((a) => `<option ${a === sel ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select>`;

function ingredientsView() {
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

/** Aisles, then core's Settings (family, invites, notifications, admin, backup, sign out) */
function aislesView() {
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
    <p class="note" style="margin-bottom:16px">Put aisles in the order you walk round the shop. The shopping list follows this order. An aisle can only be deleted once no ingredients use it.</p>`;
}

function stockView() {
  const w = S.shop.week;
  const need = neededFor(w);
  const items = [...need].map(([id, meals]) => ({ id, name: S.ingredients[id].name, aisle: S.ingredients[id].aisle || 'Other', sub: [...meals].join(', ') }));
  const have = items.filter((i) => S.shop.stock[i.id]).length;
  const toBuy = shoppingItems().length;
  const weekSel = `<div class="seg">${weekIds().map((id) => `<button class="${id === w ? 'on' : ''}" data-action="shop-week" data-week="${id}">Week ${id}</button>`).join('')}</div>`;
  if (!items.length) {
    return weekSel + `<div class="card empty"><b>Nothing planned for week ${w}</b>Add some meals to the plan first.<button class="btn primary" data-action="tab" data-tab="plan">Go to the plan</button></div>`;
  }
  return `${weekSel}
    <div class="stat"><div class="need"><b>${items.length - have}</b><span>to buy</span></div><div class="have"><b>${have}</b><span>in the cupboard</span></div></div>
    ${groupByAisle(items).map(([aisle, list]) => `<div class="card"><h3>${esc(aisle)}</h3>
      ${list.map((i) => { const h = !!S.shop.stock[i.id]; return `<button class="row ${h ? 'have' : ''}" data-action="toggle-stock" data-id="${esc(i.id)}" aria-pressed="${h}">
        <span class="main"><span class="name">${esc(i.name)}</span><span class="sub">${esc(i.sub)}</span></span><span class="pill">${h ? (S.shop.stock[i.id] === 'bought' ? 'Bought' : 'Got it') : 'Need'}</span></button>`; }).join('')}
    </div>`).join('')}
    <button class="btn primary" data-action="tab" data-tab="shop">See shopping list (${toBuy}) →</button>
    ${have ? '<button class="btn ghost" data-action="reset-stock">Reset stock check</button>' : ''}`;
}

function shopView() {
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
  return `<form class="addbar" data-action="add-extra"><input id="new-extra" name="name" list="ing-names" placeholder="Add something else…" autocomplete="off" enterkeyhint="done"><button>Add</button></form>
    <datalist id="ing-names">${names.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
    ${items.length ? `<div class="progress"><i style="width:${pct}%"></i></div>
      <div class="progress-label"><span>${got} of ${items.length} in the trolley</span><button data-action="hide-got">${ui.hideGot ? 'Show ticked' : 'Hide ticked'}</button></div>` : ''}
    ${items.length ? list : `<div class="card empty"><b>Nothing to buy</b>Do the stock check, or add extras above.<button class="btn secondary" data-action="tab" data-tab="stock">Go to stock check</button></div>`}
    ${got ? `<button class="btn primary" data-action="shop-done">Done shopping · ${got} bought</button>
      <p class="note" style="margin:-4px 4px 14px">Ticked items count as in stock, so they won't be on the list next time you shop this week.</p>` : ''}
    ${items.length || Object.keys(S.shop.stock).length ? '<button class="btn secondary" data-action="finish">Start next week…</button>' : ''}`;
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
  'day-change'(m) {
    const usual = S.weeks[m.w]?.days[m.d] || '';
    return `<h2>${FULL_DAY[m.d]}, week ${esc(m.w)}</h2>
      <p class="lead">${esc(mealName(dayMeal(m.w, m.d)))} → <b style="color:var(--ink)">${esc(mealName(m.to))}</b></p>
      <button class="btn primary" data-action="day-once">Just this time</button>
      <p class="note" style="margin:-4px 4px 14px">Goes back to ${esc(mealName(usual))} after you finish the week ${esc(m.w)} shop.</p>
      <button class="btn secondary" data-action="day-always">Every time week ${esc(m.w)} comes round</button>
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
    const weeks = weekIds(); const next = weeks[(weeks.indexOf(S.shop.week) + 1) % weeks.length];
    return `<h2>Start next week?</h2><p class="lead">This clears the ticks, the stock check, any extras and this week's one-off meal changes, ready for the next week.</p>
      <label class="day" style="border:0;padding:0 0 16px"><span class="note" style="flex:none">Next shop is for</span>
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
  'move-dates'(el) {
    const to = isoDate(plusDays(shopStart(), Number(el.dataset.by)));
    if (to < isoDate(plusDays(thisMonday(), -7))) return toast('That week has already gone');
    update({ 'shop.start': to });
  },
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
  'rm-daily'(el) { update({ [`weeks.${el.dataset.week}.daily.${el.dataset.id}`]: DEL, ...stamp() }); },
  'shop-week'(el) {
    if (el.dataset.week === S.shop.week) return;
    const w = el.dataset.week;
    const go = () => { update({ 'shop.week': w, 'shop.start': S.shop.start && fromIso(S.shop.start) > new Date() ? S.shop.start : nextStart(), 'shop.stock': {}, 'shop.got': {}, ...stamp() }); ui.planWeek = w; toast(`Shopping for week ${w}`); };
    if (Object.keys(S.shop.stock).length || Object.keys(S.shop.got).length) {
      openConfirm(`Switch to week ${w}?`, 'This clears the current stock check and ticks. Extras you added are kept.', 'Switch week', go, { danger: false });
    } else go();
  },
  'meals-tab'(el) { ui.mealsTab = el.dataset.k; render(); },
  'new-meal'() {
    const q = ui.mealSearch.trim();
    const matches = q && mealList().some((m) => m.name.toLowerCase().includes(q.toLowerCase()));
    openSheet({ type: 'new-meal', name: matches ? '' : q.charAt(0).toUpperCase() + q.slice(1) });
    const input = document.getElementById('new-meal-name');   // focus inside the tap so the iPhone keyboard opens
    input?.focus(); input?.setSelectionRange(input.value.length, input.value.length);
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
  'rm-extra'(el) { update({ [`shop.extras.${el.dataset.id}`]: DEL, [`shop.got.${el.dataset.id}`]: DEL }); },
  'hide-got'() { ui.hideGot = !ui.hideGot; ls.set('hideGot', ui.hideGot ? '1' : '0'); render(); },
  finish() { openSheet({ type: 'finish' }); },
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
    closeSheet();
    const done = S.shop.week;
    update({ shop: { week: next, start: nextStart(), stock: {}, got: {}, extras: {} }, [`weeks.${done}.once`]: {}, ...stamp() });
    ui.planWeek = next; toast(`Now shopping for week ${next}`);
  },

  /* text boxes and dropdowns (they run when changed) */
  'set-day'(el, ev, to) {
    const { week: w, day: d } = el.dataset;
    const wk = S.weeks[w]; const usual = wk.days[d] || '';
    if (to === dayMeal(w, d)) return;
    if (d in wk.once && to === usual) return update({ [`weeks.${w}.once.${d}`]: DEL, ...stamp() });   // picked the usual meal again
    openSheet({ type: 'day-change', w, d, to });
  },
  'add-daily'(el, ev, id) { if (id) update({ [`weeks.${el.dataset.week}.daily.${id}`]: true, ...stamp() }); },
  'rename-meal'(el, ev, value) { const v = value.trim(); if (v && v !== S.meals[el.dataset.id]?.name) update({ [`meals.${el.dataset.id}.name`]: v }); },
  'rename-ing'(el, ev, value) { const v = value.trim(); if (v && v !== S.ingredients[el.dataset.id]?.name) update({ [`ingredients.${el.dataset.id}.name`]: v }); else el.value = S.ingredients[el.dataset.id]?.name || ''; },
  'set-aisle'(el, ev, aisle) { update({ [`ingredients.${el.dataset.id}.aisle`]: aisle }); },
  'rename-aisle'(el, ev, value) {
    const from = el.dataset.old, to = value.trim();
    if (!to || to === from) { el.value = from; return; }
    const ch = { aisles: aisleOrder().map((a) => (a === from ? to : a)) };
    for (const [id, i] of Object.entries(S.ingredients)) if ((i.aisle || 'Other') === from) ch[`ingredients.${id}.aisle`] = to;
    for (const [id, x] of Object.entries(S.shop.extras)) if ((x.aisle || 'Other') === from) ch[`shop.extras.${id}.aisle`] = to;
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
  'add-ing'(form, ev, f) {
    const name = f.name.trim(); if (!name) return;
    if (Object.values(S.ingredients).some((i) => i.name.toLowerCase() === name.toLowerCase())) return toast(`${esc(name)} is already on the list`);
    form.reset();
    addIngredient(name, f.aisle); toast(`${esc(name)} added`);
  },
  'add-aisle'(form, ev, f) {
    const name = f.name.trim(); if (!name) return;
    if (aisleOrder().includes(name)) return toast('That aisle already exists');
    form.reset();
    update({ aisles: [...aisleOrder(), name] });
  },
  'add-extra'(form, ev, f) {
    const name = f.name.trim(); if (!name) return;
    const known = Object.values(S.ingredients).find((i) => i.name.toLowerCase() === name.toLowerCase());
    form.reset();
    update({ [`shop.extras.x${rid()}`]: { name: known ? known.name : name, aisle: known ? known.aisle || 'Other' : 'Other', by: ctx.me.key, at: Date.now() } });
  },
};

// Real links inside a sheet (View recipe) should just open; without this the sheet's own tap handling cancels them
document.addEventListener('click', (e) => { if (e.target.closest?.('a.recipe-link')) e.stopPropagation(); }, true);

// Live search as you type (re-renders just the list, so the keyboard stays open)
document.addEventListener('input', (e) => {
  // While checking a recipe, keep names as they're typed
  if (e.target.id === 'recipe-name' && ctx.ui.sheet?.type === 'recipe') ctx.ui.sheet.name = e.target.value.trim();
  if (e.target.dataset?.action === 'row-name' && ctx.ui.sheet?.rows && e.target.value.trim()) ctx.ui.sheet.rows[e.target.dataset.i].name = e.target.value.trim();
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
  if (e.key === 'Enter' && e.target.id === 'meal-search') e.target.blur();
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
  views: { plan: planView, meals: mealsView, stock: stockView, shop: shopView },
  sheets,
  actions,
  logo: (size) => size === 'big' ? undefined : '',   // no logo in the header; the app icon on sign-in
  pageTitle(tab) {
    if (tab === 'plan') return ['Meal plan', `${weekIds().length}-week rotation · shopping for week ${esc(S.shop.week)}`];
    if (tab === 'stock') {
      const has = neededFor(S.shop.week).size;
      return ['Stock check', has ? `Week ${esc(S.shop.week)} · tap anything you've already got` : `Week ${esc(S.shop.week)}`];
    }
    if (tab === 'shop') { const n = shoppingItems().length; return ['Shopping list', `Week ${esc(S.shop.week)} · ${n} item${n === 1 ? '' : 's'}`]; }
    if (ui.mealsTab === 'ings') return ['Ingredients', `${Object.keys(S.ingredients).length} ingredients`];
    if (ui.mealsTab === 'settings') return ['Settings', esc(S.name || '')];
    return ['Meals', `${Object.keys(S.meals).length} meals`];
  },
  tabBadge: (tab) => tab === 'shop' ? shoppingItems().filter((i) => !S.shop.got[i.id]).length : 0,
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
