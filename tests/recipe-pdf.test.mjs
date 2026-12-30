// Tests for recipe-pdf.js (the thinking part, no real PDFs). Run: node --test tests/*.mjs
import test from 'node:test';
import assert from 'node:assert';
import { recipeFromPages } from '../recipe-pdf.js';
const at = (s, x, y, h = 10) => ({ s, x, y, h, w: s.length * h * 0.5 });
const page = (...items) => ({ items });

test('single column, stops at the method, joins a line that ran over', () => {
  const r = recipeFromPages([page(at('Pie', 50, 40, 24), at('Ingredients', 50, 80, 14), at('2 leeks, washed very well and then sliced into', 50, 110), at('thin rounds', 50, 122), at('1 egg', 50, 150), at('salt', 50, 178), at('butter, for frying', 50, 206), at('Method', 50, 240, 14), at('2 leeks go in the pan', 50, 270))]);
  assert.deepEqual(r, { name: 'Pie', ingredients: ['2 leeks, washed very well and then sliced into thin rounds', '1 egg', 'salt', 'butter, for frying'] });
});
test('ingredients beside the method', () => {
  const r = recipeFromPages([page(at('Ingredients', 40, 80), at('Method', 260, 80), at('2 leeks', 40, 100), at('1. Fry the leeks', 260, 100), at('1 egg', 40, 120), at('Add 1 egg', 260, 120))]);
  assert.deepEqual(r.ingredients, ['2 leeks', '1 egg']);
});
test('amounts in their own column, and headers repeated on each page', () => {
  const r = recipeFromPages([page(at('My Site', 40, 10), at('Ingredients', 40, 80), at('200g', 40, 100), at('flour', 140, 100)), page(at('My Site', 40, 10), at('2', 40, 30), at('eggs', 140, 30), at('Directions', 40, 60))]);
  assert.deepEqual(r.ingredients, ['200g flour', '2 eggs']);
});
test('nothing that looks like a recipe', () => assert.deepEqual(recipeFromPages([page(at('Dear Will', 40, 40), at('See you soon', 40, 60))]).ingredients, []));
