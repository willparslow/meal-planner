// Tests for ingredients.js. Run: node --test tests/
import test from 'node:test';
import assert from 'node:assert';
import { namesIn, match, guessAisle, akaKey } from '../ingredients.js';

const list = 'White Onion|Red Onion|Garlic|Peppers|Cherry Tomatoes|Passata|Beef Mince|Beef Stock|Corguette|Carrots|Long Pasta|Twizzly Pasta|Cheddar Cheese|Green Pesto|Rice|Soft Cheese|Egg Noodles|Stir Fry Sauce|Cow Milk|Greek Yoghurt|Ginger|Potatoes|Broccolli|Eggs|Kidney Beans|Vegetable Oil|Sesame oil|Rice vinegar|Double cream|Wraps|Cornflour|Chicken Thighs|Whole Chicken|Lemon|Lardons';
const mine = Object.fromEntries(list.split('|').map((n) => [n, { name: n }]));

for (const [line, want] of [
  ['2 tbsp olive oil, plus extra to serve', 'Olive Oil'], ['400g tin chopped tomatoes', 'Tomatoes'], ['3 garlic cloves, crushed', 'Garlic'], ['1 large onion, finely chopped', 'Onion'],
  ['500g/1lb 2oz beef mince', 'Beef Mince'], ['½ tsp ground cumin', 'Ground Cumin'], ['1-2 red chillies, deseeded', 'Red Chillies'], ['2 x 400g cans kidney beans, drained', 'Kidney Beans'],
  ['4 skinless, boneless chicken breasts (about 600g)', 'Chicken Breasts'], ['a handful of fresh coriander leaves', 'Coriander'], ['juice of 1 lime', 'Lime'], ['1½ cups basmati rice', 'Basmati Rice'],
  ['thumb-sized piece of ginger, grated', 'Ginger'], ['6 whole cloves', 'Cloves'], ['2 bay leaves', 'Bay Leaves'], ['200ml hot vegetable stock', 'Vegetable Stock'], ['butter or margarine for greasing', 'Butter'], ['1 tin tuna in spring water', 'Tuna'],
  ['Salt and freshly ground black pepper', 'Salt|Black Pepper'], ['For the sauce:', ''], ['For the marinade', ''], ['100ml boiling water', ''], ['1 egg', 'Egg'], ['To serve: naan bread', 'Naan Bread'], ['1 tbsp each cumin seeds and coriander seeds', 'Cumin Seeds|Coriander Seeds'], ['2 onions, peeled and sliced', 'Onions'], ['peeled and chopped carrots', 'Carrots'], ['For the sauce, 2 tbsp mayo', 'Mayo'], ['2 tomatoes', 'Tomatoes'], ['25g/1oz crème fraîche', 'Creme Fraiche'],
]) test(`reads “${line}”`, () => assert.equal(namesIn(line).join('|'), want));

for (const [name, id] of [['Garlic', 'Garlic'], ['Courgettes', 'Corguette'], ['Zucchini', 'Corguette'], ['Minced Beef', 'Beef Mince'], ['Broccoli', 'Broccolli'], ['Cheddar', 'Cheddar Cheese'], ['Egg', 'Eggs'], ['Potato', 'Potatoes'], ['Red Onions', 'Red Onion'], ['Bell Peppers', 'Peppers'], ['Corn Starch', 'Cornflour'], ['Greek Yogurt', 'Greek Yoghurt']])
  test(`sure: ${name} is ${id}`, () => assert.deepEqual(match(name, mine), { sure: id }));
for (const [name, first] of [['Onion', 'White Onion'], ['Tomatoes', 'Cherry Tomatoes'], ['Basmati Rice', 'Rice'], ['Spaghetti', 'Long Pasta'], ['Milk', 'Cow Milk'], ['Tortilla', 'Wraps'], ['Red Peppers', 'Peppers'], ['Chicken', 'Whole Chicken'], ['Cream Cheese', 'Soft Cheese'], ['Penne', 'Twizzly Pasta']])
  test(`asks about ${name}`, () => assert.ok(match(name, mine).ask?.includes(first), JSON.stringify(match(name, mine))));
for (const name of ['Olive Oil', 'Soy Sauce', 'Black Pepper', 'Ground Cumin', 'Lentils', 'Coriander', 'Chicken Breasts', 'Butter Beans', 'Lime', 'Butter'])
  test(`new: ${name}`, () => assert.deepEqual(match(name, mine), {}));
test('remembers an answer', () => assert.deepEqual(match('Onions', { ...mine, 'White Onion': { name: 'White Onion', aka: { [akaKey('Onion')]: true } } }), { sure: 'White Onion' }));
test('guesses aisles', () => {
  const a = ['Fruit & Veg', 'Meat', 'Dairy', 'Carbs', 'Sauces', 'Other'];
  for (const [n, want] of [['Soy Sauce', 'Sauces'], ['Coriander', 'Fruit & Veg'], ['Chicken Breasts', 'Meat'], ['Ground Cumin', 'Other'], ['Black Pepper', 'Other'], ['Butter', 'Dairy'], ['Lentils', 'Carbs'], ['Cod', 'Other']]) assert.equal(guessAisle(n, a), want, n);
});
