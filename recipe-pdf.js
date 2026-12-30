// Reads a recipe saved or printed as a PDF, on the phone itself (nothing is uploaded).
// readPdf(file) -> { name, ingredients: [lines] }. The PDF reader is Mozilla's PDF.js (vendor/pdfjs), loaded only when needed.
// recipeFromPages() does the thinking and has no PDF or screen code in it. Tests: node --test tests/*.mjs

const QTY = /^[^\p{L}\d½¼¾⅓⅔⅛]*(\d|[½¼¾⅓⅔⅛]|(a|an|one|two|three|four|half|few|small|large|pinch|handful|knob|bunch|splash|drizzle|juice|zest)\b)/iu;
const HEAD = /^\W*(the |your )?ingredients?(\s*(\(.*\)?|for \d.*|list|serves .*|\d.*))?\W*$/i;
const STOP = /^\W*(method|directions?|instructions?|preparation|how to (make|cook|prepare)\b.*|steps?( (1|one))?|cooking (method|instructions)|nutrition.*|(cook'?s? |chef'?s? |recipe |top )?(notes?|tips?)|equipment.*|(you will|you'll) need.*|what to do|let's cook|comments?.*|reviews?.*|related.*|you may also like.*|more (recipes|like this).*|goes well with.*|similar recipes.*)\W*$/i;
const FIRST_STEP = /^\W*(1\s*[.):]|step (1|one)\b)\s*\p{L}.{24,}/iu;
const JUNK = /https?:|www\.|about:blank|^\W*(page )?\d+\s*(\/|of)\s*\d+\W*$|^\d{1,2}\/\d{1,2}\/\d{2,4}|^\W*(serves|servings?|makes|yield|prep|cook|total|ready in|difficulty|advertisement|print|save|share|jump to|metric|us customary|cups|select all|add to|shopping list|scale|[\d½]x( [\d½]x)*)\b[^,]{0,40}$/i;
const letters = (s) => /\p{L}{2}/u.test(s);

/** Bits of text at positions -> rows from top to bottom, each split where there's a wide gap */
function rowsOf(page) {
  const rows = [];
  for (const it of page.items.filter((i) => i.s.trim()).sort((a, b) => a.y - b.y || a.x - b.x)) {
    const row = rows.findLast?.((r) => Math.abs(r.y - it.y) < Math.max(r.h, it.h) * 0.5) ?? rows.slice(-3).find((r) => Math.abs(r.y - it.y) < Math.max(r.h, it.h) * 0.5);
    if (row) { row.items.push(it); row.h = Math.max(row.h, it.h); } else rows.push({ y: it.y, h: it.h, items: [it] });
  }
  return rows.map((r) => {
    const segs = [];
    for (const it of r.items.sort((a, b) => a.x - b.x)) {
      const last = segs.at(-1), gap = last ? it.x - last.end : 0;
      if (last && gap < Math.max(it.h, 6) * 1.6) { last.s += (gap > it.h * 0.12 && !/\s$/.test(last.s) && !/^\s/.test(it.s) ? ' ' : '') + it.s; last.end = Math.max(last.end, it.x + it.w); }
      else segs.push({ s: it.s, x: it.x, end: it.x + it.w });
    }
    return { y: r.y, h: r.h, segs: segs.map((g) => ({ ...g, s: g.s.replace(/\s+/g, ' ').trim() })) };
  });
}

/** The lines under one "Ingredients" heading */
function linesUnder(pages, p, r, head) {
  const page = pages[p];
  // Is the method beside the ingredients, rather than below them?
  const beside = page.rows.flatMap((row) => row.segs.filter((g) => STOP.test(g.s) && Math.abs(row.y - page.rows[r].y) < 80 && Math.abs(g.x - head.x) > 80)).sort((a, b) => a.x - b.x);
  const next = beside.find((g) => g.x > head.x);
  const left = beside.length ? head.x - 30 : -Infinity, right = next ? next.x - 6 : Infinity;
  const found = [];
  for (let q = p; q < pages.length; q++) {
    for (const row of pages[q].rows.slice(q === p ? r + 1 : 0)) {
      const segs = row.segs.filter((g) => g.x >= left && g.x < right);
      if (!segs.length) continue;
      const whole = segs.map((g) => g.s).join(' ');
      if (STOP.test(segs[0].s) || STOP.test(whole) || FIRST_STEP.test(whole)) return found;
      if (JUNK.test(whole) || (q > p && beside.length && !QTY.test(whole))) continue;
      // "200g    flour" is one ingredient in two bits; "200g flour    2 eggs" is two ingredients side by side
      const parts = [];
      for (const g of segs) { if (parts.length && !(QTY.test(g.s) && letters(parts.at(-1).s.replace(/^\W*[\d½¼¾⅓⅔⅛./,\s-]+\s*\p{L}{0,4}\b/u, '')))) { const l = parts.at(-1); l.s += ` ${g.s}`; l.end = g.end; } else parts.push({ ...g }); }
      for (const g of parts) found.push({ ...g, y: row.y, h: row.h, page: q, alone: parts.length === 1 });
    }
  }
  return found;
}
/** Joins a line that ran over onto the next one */
function unwrap(found) {
  const gaps = found.slice(1).map((l, i) => (l.page === found[i].page ? l.y - found[i].y : 0)).filter((g) => g > 1).sort((a, b) => a - b);
  const usual = gaps[Math.floor(gaps.length * 0.6)] || 0, widest = Math.max(0, ...found.map((l) => l.end));
  const out = [];
  found.forEach((l, i) => {
    const prev = found[i - 1];
    const runsOn = prev && l.alone && prev.alone && /^[\p{Ll}(]/u.test(l.s) && !QTY.test(l.s)
      && ((l.page === prev.page && l.y - prev.y < usual * 0.85) || prev.end > widest * 0.88);
    if (runsOn) out[out.length - 1] += ` ${l.s}`; else out.push(l.s);
  });
  return out;
}

/** pages: [{ items: [{ s, x, y (down from the top), w, h }] }] */
export function recipeFromPages(input, { title = '', file = '' } = {}) {
  const pages = input.map((p) => ({ rows: rowsOf(p) }));
  // Headers and footers printed on every page: the same words at the top or bottom of two or more pages
  const edge = pages.flatMap((p) => [...new Set([...p.rows.slice(0, 2), ...p.rows.slice(-2)].map((r) => r.segs.map((g) => g.s).join(' ')))]);
  const again = new Set(edge.filter((s, i) => edge.indexOf(s) !== i));
  for (const p of pages) p.rows = p.rows.filter((r) => !again.has(r.segs.map((g) => g.s).join(' ')));
  let best = [];
  const score = (l) => l.filter((x) => QTY.test(x)).length * 2 + Math.min(l.length, 30);
  pages.forEach((page, p) => page.rows.forEach((row, r) => row.segs.forEach((g) => {
    if (!HEAD.test(g.s)) return;
    const lines = unwrap(linesUnder(pages, p, r, g)).filter((l) => letters(l) && l.length < 200);
    if (score(lines) > score(best)) best = lines;
  })));
  if (!best.some((l) => QTY.test(l))) {   // no heading: take short lines that start with an amount, but not numbered steps
    best = pages.flatMap((p) => p.rows.flatMap((r) => r.segs.map((g) => g.s))).filter((s) => /^\W*[\d½¼¾⅓⅔⅛]/.test(s) && letters(s) && s.length < 90 && !JUNK.test(s) && !/^\W*\d+\s*[.):]\s/.test(s) && !/^\W*\d+ (mins?|minutes?|hours?|hrs?|people|ratings?|reviews?|comments?|k?cals?|calories)\b/i.test(s));
    if (best.length < 2) best = [];
  }
  const tidy = (s) => s.replace(/\.pdf$/i, '').split(/\s+[|–—]\s+|\s+-\s+/)[0].replace(/[_]+/g, ' ').replace(/\s+recipes?$/i, '').trim();
  const big = pages[0]?.rows.filter((r) => letters(r.segs[0]?.s || '') && !HEAD.test(r.segs[0].s) && !JUNK.test(r.segs[0].s)).sort((a, b) => b.h - a.h)[0];
  const usable = (s) => letters(s) && !/^(about:|untitled|microsoft word|document|print|https?:|www\.|recipe$|scan|img)/i.test(s) && !/\.(html?|docx?|aspx?|php)\b/i.test(s);
  const name = [title, big?.segs[0].s || '', file].map((s) => s.trim()).filter(usable).map(tidy).find(Boolean) || '';
  return { name: name.slice(0, 80), ingredients: best.slice(0, 80) };
}

let pdfjs = null;
export async function loadReader() {
  pdfjs ||= await import('./vendor/pdfjs/pdf.min.js');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdfjs/pdf.worker.min.js', import.meta.url).href;
}
export async function readPdf(file) {
  await loadReader();
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false });
  try {
    const doc = await task.promise;
    const pages = [];
    for (let n = 1; n <= Math.min(doc.numPages, 10); n++) {
      const page = await doc.getPage(n), view = page.getViewport({ scale: 1 });
      const { items } = await page.getTextContent();
      pages.push({ items: items.filter((i) => i.str).map((i) => {
        const [x, y] = view.convertToViewportPoint(i.transform[4], i.transform[5]);
        return { s: i.str.replace(/ﬁ/g, 'fi').replace(/ﬂ/g, 'fl').replace(/ﬀ/g, 'ff'), x, y, w: i.width, h: Math.hypot(i.transform[2], i.transform[3]) || i.height || 10 };
      }) });
    }
    const info = (await doc.getMetadata().catch(() => null))?.info;
    if (!pages.some((p) => p.items.some((i) => letters(i.s)))) return { name: '', ingredients: [], scanned: true };
    return recipeFromPages(pages, { title: String(info?.Title || ''), file: file.name || '' });
  } finally { task.destroy(); }
}
