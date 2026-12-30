// ------------------------------------------------------------------
//  Meal Planner: plan meals, check stock, shop offline.
//  Built on the app template: sign-in, families, invites, syncing, offline,
//  Settings, updates and notifications all come from core/.
//  This file is just the plan, meals, ingredients, stock check and shopping list.
//
//  Data (one document per family, households/{id}):
//    meals:       { [id]: { name, ings: { [ingredientId]: true } } }
//    ingredients: { [id]: { name, aisle } }
//    weeks:       { [n]: { days: { Mon: mealId… }, once: { Mon: mealId… }, daily: { [mealId]: true } } }
//                 once = "just this time" changes, cleared when the week's shop is finished
//    aisles:      [names in walking order]
//    shop:        { week, start: 'YYYY-MM-DD' (the Monday that week begins), stock: { [ingId]: true|'bought' }, got: { [id]: true }, extras: { [id]: { name, aisle, by } } }
//    lastEdit:    { by, at }  who last changed the plan, so notifications can skip them
//  plus name, members, memberEmails, pendingInvites (looked after by core/).
// ------------------------------------------------------------------
import { startApp, ctx, update, render, openSheet, closeSheet, refreshSheet, openConfirm, settingsHTML } from './core/framework.js';
import { DEL, esc, rid, slug, toast, ls } from './core/util.js';

// Keys from before the template: keep the family id, so it opens offline straight away
try {
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k?.startsWith('mp.hid:') && !localStorage.getItem(`mp.space:${k.slice(7)}`)) localStorage.setItem(`mp.space:${k.slice(7)}`, localStorage.getItem(k));
  }
} catch { /* private browsing */ }

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const FULL_DAY = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' };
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
    ingredients: d.ingredients || {}, meals: Object.fromEntries(Object.entries(d.meals || {}).map(([id, m]) => [id, { name: m.name, ings: m.ings || {} }])),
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
    return `<div class="sheet-head"><input class="title-input" id="meal-name" data-action="rename-meal" data-id="${esc(m.id)}" value="${esc(meal.name)}" aria-label="Meal name"><button class="done" data-action="close-sheet">Done</button></div>
      <div class="chips" style="padding:0 0 12px">${sel.length ? sel.map((i) => `<button class="chip" data-action="toggle-meal-ing" data-id="${esc(i.id)}">${esc(i.name)} <span class="x">×</span></button>`).join('') : '<span class="note">No ingredients yet. Tick some below.</span>'}</div>
      <input type="search" class="search" id="ing-search" placeholder="Find or add an ingredient" autocomplete="off" value="${esc(ui.search)}">
      <div id="ing-picker">${pickerHTML(m.id)}</div>
      <button class="btn ghost danger" data-action="del-meal" data-id="${esc(m.id)}">Delete this meal</button>`;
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
      <button class="btn primary">Create and add ingredients</button>
      <button type="button" class="btn ghost" data-action="close-sheet">Cancel</button></form>`;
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

// Live search as you type (re-renders just the list, so the keyboard stays open)
document.addEventListener('input', (e) => {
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
