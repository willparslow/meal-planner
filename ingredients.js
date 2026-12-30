// Turns recipe lines ("2 tbsp olive oil, plus extra") into ingredient names ("Olive Oil"),
// and works out which of the family's own ingredients they are. No screen code in here.
// Tests: node --test tests/

const words = (s) => new Set(s.trim().split(/\s+/));
const UNITS = words(`g gram grams kg kilo kilos kilogram kilograms mg ml millilitre millilitres milliliter milliliters cl l litre litres liter liters oz ounce ounces lb lbs pound pounds
  tsp tsps teaspoon teaspoons tbsp tbsps tbs tablespoon tablespoons dsp dessertspoon dessertspoons cup cups pint pints fl floz quart quarts cm mm inch inches
  pinch pinches dash dashes splash splashes drizzle drizzles handful handfuls knob knobs glug glugs squeeze squeezes sprinkle sprinkling grating bunch bunches sprig sprigs
  clove cloves stick sticks stalk stalks slice slices piece pieces thumb thumbs head heads bulb bulbs rasher rashers fillet fillets sheet sheets ball balls leaf leaves
  tin tins can cans jar jars pack packs packet packets sachet sachets pot pots tub tubs bag bags carton cartons block blocks bottle bottles box boxes tube tubes nest nests cube cubes x`);
const FILLER = words(`a an the of another more remaining reserved about approx approximately around roughly few some several heaped heaping level rounded generous scant good small medium large big extra-large xl thin thick
  fresh freshly dried ground-up chopped finely coarsely thinly thickly sliced diced crushed grated peeled deseeded seeded trimmed halved quartered shredded torn cut beaten melted softened cooked uncooked
  boneless skinless skin-on lean ripe unsalted salted organic free-range free range good-quality quality ready-made shop-bought bought homemade leftover raw frozen defrosted drained rinsed washed picked
  cubed minced-up mashed toasted roughly-chopped plus extra each heavy-based hot cold warm boiling lukewarm room temperature mature strong optional your favourite favorite standard regular reduced-salt low-salt
  half quarter one two three four five six seven eight nine ten twelve dozen third thirds quarters halves`);
// The same thing under another name: treated as a certain match
const SAME = [[/\bzucchinis?\b/g, 'courgette'], [/\beggplants?\b/g, 'aubergine'], [/\bcilantro\b/g, 'coriander'], [/\b(scallions?|green onions?|salad onions?)\b/g, 'spring onion'], [/\barugula\b/g, 'rocket'],
  [/\b(garbanzo beans?|chick peas?)\b/g, 'chickpea'], [/\b(bell|sweet) peppers?\b/g, 'pepper'], [/\bground (beef|lamb|pork|turkey|chicken)\b/g, '$1 mince'], [/\bminced (beef|lamb|pork|turkey|chicken)\b/g, '$1 mince'],
  [/\bshrimps?\b/g, 'prawn'], [/\bcorn ?starch\b/g, 'cornflour'], [/\bcorn flour\b/g, 'cornflour'], [/\byogh?ourt\b|\byogurts?\b/g, 'yoghurt'], [/\bchil(i|e|ies|is|lies|lis)\b/g, 'chilli'], [/\bheavy cream\b/g, 'double cream'],
  [/\ball[- ]purpose flour\b/g, 'plain flour'], [/\bself[- ]rais?ing\b/g, 'selfraising'], [/\bpassatta\b/g, 'passata'], [/\bcheddar\b(?! cheese)/g, 'cheddar cheese'], [/\bparmesan\b(?! cheese)/g, 'parmesan cheese'], [/\bmozzarella\b(?! cheese)/g, 'mozzarella cheese'],
  [/\bstock (cubes?|pots?)\b/g, 'stock'], [/\bjus[- ]?ro?ll? (puff )?pastry\b|\bjust roll pastry\b/g, 'pastry']];
// Probably the same shopping item under another name: worth asking about
const MAYBE = [[/\b(spaghetti|linguine|tagliatelle|fettuccine|bucatini|pappardelle)\b/, 'long pasta'], [/\b(penne|fusilli|rigatoni|farfalle|macaroni|conchiglie|tortiglioni)\b/, 'pasta'], [/\b(cream cheese|philadelphia)\b/, 'soft cheese'],
  [/\b(tortillas?|flatbreads?)\b/, 'wrap'], [/\bpancetta\b|\bbacon\b/, 'lardon'], [/\b(basmati|jasmine|long[- ]grain)\b/, 'rice'], [/\b(sunflower|rapeseed|groundnut) oil\b/, 'vegetable oil'], [/\bchopped tomatoes\b/, 'tomato'], [/\bpuff pastry\b/, 'pastry']];
// Words too common to mean two things are alike ("olive oil" and "sesame oil")
const COMMON = words('oil sauce paste powder stock cheese vinegar cream flour sugar milk seed bean leaf juice bread water spice mix seasoning puree fish white red green black brown yellow whole baby sweet light dark plain long soft double single dry');
const HEADING = /^(for|to make|to)\b.*:?$|:$|^(toppings?|garnish|dressing|sauce|marinade|filling|base)$/i;
const SKIP = /^(water|ice|ice cubes?|cooking spray|pepper and salt)$/;

const plain = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’']/g, '');
const single = (w) => (w.length < 4 || /(ss|us|is|hummus|couscous|molasses)$/.test(w) ? w : /(oes|shes|ches|xes)$/.test(w) ? w.slice(0, -2) : /ies$/.test(w) ? `${w.slice(0, -3)}y` : /leaves$/.test(w) ? 'leaf' : /s$/.test(w) ? w.slice(0, -1) : w);
const title = (s) => s.replace(/(^|[\s-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());

/** One recipe line -> the ingredient names in it (usually one; "salt and pepper" gives two; headings and water give none) */
export function namesIn(line) {
  let t = plain(String(line)).replace(/[–—]/g, '-').replace(/\([^)]*\)?/g, ' ').replace(/\b[a-z]+-sized?\b/g, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(/^(?:for|to)\b[^:]*:\s*(?=\S)/, '').replace(/^for [^,\d]*,\s*(?=[\d½¼¾⅓⅔])/, '');   // "To serve: naan bread"
  if (!t || (HEADING.test(t) && !/^to\w/.test(t) && !/\d/.test(t))) return [];
  if (/\bsalt\b/.test(t) && /\bpepper\b/.test(t) && !/\b(cayenne|chilli|bell)\b/.test(t)) return ['Salt', 'Black Pepper'];
  if (/\b(black|white|ground|cracked) (\w+ )?pepper(corns?)?\b/.test(t) && !/\b(cayenne|chilli|bell)\b/.test(t)) return [/\bwhite\b/.test(t) ? 'White Pepper' : 'Black Pepper'];
  t = t.replace(/\b(juice|zest|juice and zest|zest and juice)( and (juice|zest))? of\b/g, ' ');
  t = t.split(/[,;]| - | \+ | to (?:serve|taste|garnish|finish|decorate|dust|fry|grease)\b| for (?:serving|frying|dusting|greasing|brushing|the)\b| plus | or | such as | like | if | about | cut | from | with /)
    .find((p) => pick(p).length) || '';
  if (/\bcloves?\b/.test(t) && !/garlic/.test(t)) return ['Cloves'];
  if (/\bbay\b/.test(t)) return ['Bay Leaves'];
  return t.split(/ and | & /).map((p) => pick(p).join(' ')).filter((p) => p && !SKIP.test(p)).map(title);
}
function pick(t) {
  const all = t.replace(/[\d½¼¾⅓⅔⅛⅜⅝⅞]+([./,-]\d+)*\s*-?\s*(?=\D|$)/g, ' ').replace(/[^\p{L}\s&-]/gu, ' ').split(/\s+/).filter((w) => /\p{L}/u.test(w));
  while (all.length && ['and', '&'].includes(all[0])) all.shift();
  let out = all.filter((w) => !FILLER.has(w) && !UNITS.has(w));
  out = out.filter((w, i) => !(['and', '&', 'in', 'into'].includes(w) && (i === 0 || i === out.length - 1)));
  const at = out.findIndex((w) => ['in', 'into'].includes(w));   // "tuna in spring water" is tuna
  return at > 0 ? out.slice(0, at) : out;
}

/** The words that identify an ingredient, in a form that ignores plurals and other names for the same thing */
function key(name) {
  let t = plain(name).replace(/[^a-z\s-]/g, ' ').replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
  for (const [from, to] of SAME) t = t.replace(from, to);
  const k = [...new Set(t.split(' ').filter((w) => w && w !== 'and' && w !== 'ground').map(single))];
  return k.includes('pepper') && (k.includes('black') || k.includes('white')) ? [`${k.includes('white') ? 'white' : 'black'}pepper`] : k;
}
function distance(a, b) {   // how many typing slips apart two words are
  if (Math.abs(a.length - b.length) > 2) return 9;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); row = next; }
  return row[b.length];
}
const alike = (a, b) => a === b || (a[0] === b[0] && Math.min(a.length, b.length) >= 6 && distance(a, b) <= (Math.min(a.length, b.length) >= 8 ? 2 : 1));
export const akaKey = (name) => key(name).sort().join('-') || 'x';

/**
 * Which of the family's ingredients is this?
 *   { sure: id }              certain (same words, a plural, a spelling slip, or answered before)
 *   { ask: [id, …] }          possible, best first: the person decides
 *   {}                        nothing like it on the list
 */
export function match(name, ingredients) {
  const k = key(name), mine = Object.entries(ingredients).map(([id, i]) => ({ id, k: key(i.name), aka: i.aka || {} }));
  const answered = mine.find((m) => m.aka[akaKey(name)]);
  if (answered) return { sure: answered.id };
  const same = (a, b) => a.length === b.length && a.every((w) => b.includes(w));
  const exact = mine.filter((m) => same(k, m.k));
  if (exact.length) return { sure: exact[0].id };
  const slips = mine.filter((m) => k.length === m.k.length && k.every((w) => m.k.some((x) => alike(w, x))));
  if (slips.length === 1) return { sure: slips[0].id };
  const hint = MAYBE.filter(([re]) => re.test(plain(name))).map(([, to]) => key(to));
  const scored = mine.map((m) => {
    const shared = k.filter((w) => m.k.some((x) => alike(w, x)));
    const useful = shared.some((w) => !COMMON.has(w));
    const inside = shared.length === Math.min(k.length, m.k.length);        // "onion" is inside "white onion"
    let score = useful && inside ? 2 + shared.length / Math.max(k.length, m.k.length) : useful && shared.length / new Set([...k, ...m.k]).size >= 0.5 ? 1.5 : 0;
    if (inside && !useful && Math.min(k.length, m.k.length) === 1 && k.at(-1) === m.k.at(-1)) score = 1;   // "milk" and "cow milk"
    for (const h of hint) if (h.every((w) => m.k.includes(w))) score = Math.max(score, 2.5);
    return { id: m.id, score };
  }).filter((m) => m.score).sort((a, b) => b.score - a.score);
  return scored.length ? { ask: scored.slice(0, 4).map((m) => m.id) } : {};
}

const AISLES = [
  ['Sauces', /\b(sauce|oil|vinegar|passata|pesto|ketchup|mayo\w*|mustard|stock|gravy|paste|puree|honey|syrup|chutney|marmite|coconut milk|curry paste)\b/],
  ['Dairy', /\b(milk|cheese|butter|cream|yoghurt|yogurt|egg|feta|halloumi|mozzarella|parmesan|cheddar|creme fraiche|mascarpone|ricotta|paneer)\b/],
  ['Fish', /\b(fish|salmon|cod|haddock|tuna|prawn|mackerel|sardine|anchovy|seabass|trout|squid|mussel|crab)\b/],
  ['Meat', /\b(chicken|beef|pork|lamb|mince|bacon|sausage|ham|turkey|duck|steak|lardon|pancetta|chorizo|salami|meatball)\b/],
  ['Carbs', /\b(pasta|rice|noodle|bread|wrap|tortilla|pitta|naan|flour|couscous|quinoa|spaghetti|penne|macaroni|tagliatelle|linguine|lasagne|pastry|bun|bread roll|breadcrumb|oat|lentil|chickpea|bulgur|kidney bean|butter bean|cannellini bean|black bean|baked bean)\b/],
  ['Fruit & Veg', /\b(onion|garlic|pepper|tomato|carrot|celery|courgette|aubergine|potato|broccoli|cauliflower|spinach|kale|cabbage|lettuce|cucumber|mushroom|leek|pea|bean|sweetcorn|corn|squash|pumpkin|avocado|lemon|lime|orange|apple|banana|berry|strawberry|raspberry|blueberry|mango|ginger|chilli|coriander|parsley|basil|mint|thyme|rosemary|dill|chive|sage|shallot|beetroot|radish|rocket|salad|asparagus|parsnip|turnip|swede|fennel|pak choi|beansprout)\b/],
];
const CUPBOARD = /\b(powder|dried|cumin|paprika|turmeric|cinnamon|oregano|nutmeg|spice|seasoning|salt|blackpepper|whitepepper|sugar|bay)\b/;
/** Best guess at the aisle for a new ingredient, from the family's own aisle names */
export function guessAisle(name, aisles, line = '') {
  const t = key(name).join(' ');
  const hit = CUPBOARD.test(`${t} ${plain(line)}`) && !/\b(pasta|noodle|lentil)\b/.test(t) ? null : AISLES.find(([, re]) => re.test(t));
  return hit && aisles.includes(hit[0]) ? hit[0] : aisles.includes('Other') ? 'Other' : aisles.at(-1) || 'Other';
}
