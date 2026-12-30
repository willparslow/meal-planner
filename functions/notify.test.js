// Tests for notify.js. Run: cd functions && npm test   (no Firebase needed)
const test = require('node:test');
const assert = require('node:assert');
const { notificationsFor, remindersFor } = require('./notify');

const now = Date.now();
const base = {
  name: 'The Parslows', memberEmails: ['will@x.com', 'tessa@x.com'],
  members: { will_x_com: { name: 'Will Parslow' }, tessa_x_com: { name: 'Tessa' } },
  meals: { lasagne: { name: 'Lasagne' }, curry: { name: 'Curry' }, porridge: { name: 'Porridge' } },
  weeks: { 1: { days: { Mon: 'curry' }, once: {}, daily: {} } },
  shop: { week: '1', stock: {}, got: {}, extras: {} },
  lastEdit: { by: 'will_x_com', at: now - 3600e3 },
};
const clone = (o) => structuredClone(o);
const edit = (d, by = 'tessa_x_com') => { d.lastEdit = { by, at: now }; return d; };

test('a day changed by Tessa tells everyone else', () => {
  const after = edit(clone(base)); after.weeks[1].days.Wed = 'lasagne';
  const n = notificationsFor(base, after, now);
  assert.equal(n.length, 1);
  assert.equal(n[0].title, 'Tessa changed the meal plan');
  assert.equal(n[0].body, 'Wednesday: Lasagne');
  assert.equal(n[0].exceptKey, 'tessa_x_com');
  assert.equal(n[0].type, 'plan');
});

test('just this time, and every-day meals', () => {
  const after = edit(clone(base)); after.weeks[1].once.Mon = 'lasagne'; after.weeks[1].daily.porridge = true;
  const [n] = notificationsFor(base, after, now);
  assert.equal(n.body, 'Monday: Lasagne, just this time · Porridge every day');
});

test('several weeks name the week', () => {
  const b = clone(base); b.weeks[2] = { days: {}, once: {}, daily: {} };
  const after = edit(clone(b)); after.weeks[2].days.Fri = 'curry';
  assert.equal(notificationsFor(b, after, now)[0].body, 'Friday (week 2): Curry');
});

test('starting the next week', () => {
  const b = clone(base); b.weeks[2] = { days: {}, once: {}, daily: {} };
  const after = edit(clone(b)); after.shop.week = '2';
  const n = notificationsFor(b, after, now);
  assert.equal(n.length, 1);
  assert.equal(n[0].title, 'Tessa started week 2');
});

test('an extra on the shopping list', () => {
  const after = clone(base); after.shop.extras.xabc = { name: 'Milk', aisle: 'Dairy', by: 'tessa_x_com', at: now };
  const n = notificationsFor(base, after, now);
  assert.equal(n.length, 1);
  assert.equal(n[0].title, 'Tessa added Milk to the shopping list');
  assert.equal(n[0].type, 'shop');
});

test('ticking things off, stock checks, renaming meals and old offline changes send nothing', () => {
  let after = clone(base); after.shop.got.curry = true; after.shop.stock.rice = true; after.meals.curry.name = 'Thai curry';
  assert.equal(notificationsFor(base, after, now).length, 0);
  after = clone(base); after.weeks[1].days.Tue = 'lasagne'; after.lastEdit = { by: 'tessa_x_com', at: now - 7 * 3600e3 };
  assert.equal(notificationsFor(base, after, now).length, 0);
});

test('the Sunday 6pm reminder', () => {
  const [r] = remindersFor(base, {}, { hour: 18, weekday: 0, date: '2026-12-06' });
  assert.equal(r.title, 'Week 1 is next');
  assert.equal(r.body, '1 dinner planned. Do the stock check before the shop.');
  assert.equal(remindersFor(base, {}, { hour: 18, weekday: 1, date: '2026-12-07' }).length, 0);
  assert.equal(remindersFor(base, {}, { hour: 9, weekday: 0, date: '2026-12-06' }).length, 0);
});

test('the Sunday reminder names the week that starts tomorrow', () => {
  const f = clone(base); f.weeks[2] = { days: { Tue: 'lasagne', Wed: 'curry' }, once: {}, daily: {} };
  const at = (week, start) => { f.shop.week = week; f.shop.start = start; return remindersFor(f, {}, { hour: 18, weekday: 0, date: '2027-01-03' })[0]; };
  assert.equal(at('1', '2026-12-28').title, 'Week 2 is next');
  assert.match(at('1', '2026-12-28').body, /^2 dinners planned/);
  assert.equal(at('2', '2026-12-28').title, 'Week 1 is next');
  assert.equal(at('2', '2027-01-04').title, 'Week 2 is next');
});

test('a household item marked as needed tells everyone else, once', () => {
  const a = clone(base); a.household = { 'h-1': { name: 'Toothpaste', bought: {} } };
  const b = clone(a); b.household['h-1'].need = { by: 'tessa_x_com', at: now };
  const [x, ...more] = notificationsFor(a, b, now);
  assert.equal(x.title, 'Tessa added Toothpaste to the shopping list'); assert.equal(x.exceptKey, 'tessa_x_com'); assert.equal(more.length, 0);
  assert.equal(notificationsFor(b, clone(b), now).length, 0);
});
