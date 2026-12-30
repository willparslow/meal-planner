// Meal Planner's notifications. The only file in /functions that differs between apps.
// Both functions are pure (no Firebase calls), so they're tested on their own: npm test.
//
// A notification is { type, to, exceptKey, title, body, tag }. type is one of the topics in
// app.config.js (plan, shop, reminders), which people can switch off one by one.

const MAX_AGE_MS = 6 * 60 * 60 * 1000;   // changes synced late from an offline phone aren't announced
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const FULL_DAY = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' };
const firstName = (s) => String(s || '').trim().split(/\s+/)[0] || 'Someone';
const mealOf = (d, id) => (id && d.meals?.[id]?.name) || 'nothing';
const dayMeal = (wk, d) => (wk?.once && d in wk.once ? wk.once[d] : wk?.days?.[d]) || '';

/** Called whenever a family's document changes */
function notificationsFor(before, after, now = Date.now()) {
  if (!before || !after) return [];
  const out = [];
  const nameOf = (key) => firstName(after.members?.[key]?.name || before.members?.[key]?.name);

  // The plan: the app stamps lastEdit { by, at } whenever someone changes it
  const edit = after.lastEdit;
  const fresh = edit && edit.at !== before.lastEdit?.at && now - (edit.at || 0) < MAX_AGE_MS;
  if (fresh) {
    const who = nameOf(edit.by);
    const changes = [];
    for (const w of Object.keys(after.weeks || {})) {
      const a = after.weeks[w], b = before.weeks?.[w];
      for (const d of DAYS) {
        const was = dayMeal(b, d), is = dayMeal(a, d);
        if (was !== is) changes.push(`${FULL_DAY[d]}${Object.keys(after.weeks).length > 1 ? ` (week ${w})` : ''}: ${mealOf(after, is)}${a.once && d in a.once ? ', just this time' : ''}`);
      }
      const addedDaily = Object.keys(a.daily || {}).filter((m) => !b?.daily?.[m]);
      for (const m of addedDaily) changes.push(`${mealOf(after, m)} every day${Object.keys(after.weeks).length > 1 ? ` in week ${w}` : ''}`);
    }
    const weekMoved = after.shop?.week !== before.shop?.week;
    if (weekMoved) {
      out.push({ type: 'plan', to: 'others', exceptKey: edit.by, tag: 'plan-week',
        title: `${who} started week ${after.shop.week}`, body: 'The stock check and shopping list are ready for the new week.' });
    } else if (changes.length) {
      out.push({ type: 'plan', to: 'others', exceptKey: edit.by, tag: 'plan-change',
        title: `${who} changed the meal plan`, body: changes.slice(0, 3).join(' · ') + (changes.length > 3 ? ` and ${changes.length - 3} more` : '') });
    }
  }

  // The shopping list: extras someone else added
  for (const [id, x] of Object.entries(after.shop?.extras || {})) {
    if (before.shop?.extras?.[id] || !x.by || now - (x.at || 0) > MAX_AGE_MS) continue;
    out.push({ type: 'shop', to: 'others', exceptKey: x.by, tag: `extra-${id}`,
      title: `${nameOf(x.by)} added ${x.name} to the shopping list`, body: after.name || 'Meal Planner' });
  }
  // Household items someone else says are needed
  for (const [id, h] of Object.entries(after.household || {})) {
    if (!h.need?.by || before.household?.[id]?.need || now - (h.need.at || 0) > MAX_AGE_MS) continue;
    out.push({ type: 'shop', to: 'others', exceptKey: h.need.by, tag: `extra-${id}`,
      title: `${nameOf(h.need.by)} added ${h.name} to the shopping list`, body: after.name || 'Meal Planner' });
  }
  return out;
}

/** Checked once an hour for each person with notifications on. local = their own time: { hour, weekday (0 = Sunday), date } */
function remindersFor(family, person, local) {
  if (local.weekday !== 0 || local.hour !== 18) return [];
  // If the week being shopped for has already begun, tomorrow's is the one after it (unless they've already moved on)
  const weeks = Object.keys(family.weeks || {}).sort((a, b) => a - b), now = String(family.shop?.week), begun = family.shop?.start && family.shop.start <= local.date;
  const week = begun ? weeks[(weeks.indexOf(now) + 1) % weeks.length] : now;
  const wk = family.weeks?.[week];
  const planned = DAYS.filter((d) => dayMeal(wk, d) && family.meals?.[dayMeal(wk, d)]).length;
  return [{ type: 'reminders', to: 'everyone', tag: `reminder-${local.date}`,
    title: `Week ${week} is next`,
    body: planned ? `${planned} dinner${planned === 1 ? '' : 's'} planned. Do the stock check before the shop.` : 'Nothing planned yet. Pick this week’s meals, then do the stock check.' }];
}

module.exports = { notificationsFor, remindersFor };
