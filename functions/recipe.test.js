// Tests for recipe.js. Run: cd functions && npm test   (no Firebase needed)
const test = require('node:test');
const assert = require('node:assert');
const { readRecipe, checkUrl, isPublicAddress, fetchPage } = require('./recipe');
const ld = (o) => `<html><head><title>X</title><script type="application/ld+json">${JSON.stringify(o)}</script></head></html>`;

test('reads a plain recipe block', () => {
  assert.deepEqual(readRecipe(ld({ '@type': 'Recipe', name: 'Fajitas &amp; rice', recipeIngredient: ['2 onions', '&frac12; tsp cumin'] })), { name: 'Fajitas & rice', ingredients: ['2 onions', '½ tsp cumin'] });
});
test('finds a recipe nested in @graph, with several types', () => {
  assert.equal(readRecipe(ld({ '@graph': [{ '@type': 'WebPage' }, { '@type': ['Recipe', 'NewsArticle'], name: 'Pie', recipeIngredient: ['1 egg'] }] })).name, 'Pie');
});
test('copes with a broken block before the good one, and stray line breaks', () => {
  assert.deepEqual(readRecipe('<script type="application/ld+json">{oops</script><script type=application/ld+json>{"@type":"Recipe","name":"Dal","recipeIngredient":["200g red\nlentils"]}</script>').ingredients, ['200g red lentils']);
});
test('reads ingredients marked in the page', () => {
  const r = readRecipe('<title>Soup | Site</title><li itemprop="recipeIngredient"><b>1</b> leek</li><li itemprop="recipeIngredient">2 potatoes</li>');
  assert.deepEqual(r, { name: 'Soup', ingredients: ['1 leek', '2 potatoes'] });
});
test('a page with no recipe gives no ingredients', () => assert.deepEqual(readRecipe('<title>News</title><p>Hi</p>').ingredients, []));
test('only public web addresses are allowed', async () => {
  for (const u of ['ftp://a.com', 'file:///etc/passwd', 'http://localhost/', 'http://127.0.0.1/', 'http://169.254.169.254/x', 'http://[::1]/', 'http://[::ffff:10.0.0.1]/', 'http://2130706433/', 'http://a.com:8080/', 'http://u:p@a.com', 'nonsense']) assert.throws(() => checkUrl(u), { recipeCode: 'bad-link' }, u);
  assert.ok(checkUrl('https://www.bbcgoodfood.com/recipes/x'));
  for (const ip of ['10.1.1.1', '172.20.0.1', '192.168.1.1', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '64:ff9b::a00:1', '2002:7f00:1::']) assert.ok(!isPublicAddress(ip), ip);
  assert.ok(isPublicAddress('8.8.8.8') && isPublicAddress('2606:4700::1111'));
  await assert.rejects(fetchPage('http://localhost.localdomain/'), (e) => ['bad-link', 'no-answer'].includes(e.recipeCode));
});
