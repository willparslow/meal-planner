// Reads a recipe page and returns its name and ingredient lines. No Firebase in here, so it's easy to test.
// Most recipe sites describe their recipes in a standard hidden block (schema.org "Recipe"), for search engines.
const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns');
const net = require('node:net');
const zlib = require('node:zlib');

const MAX_BYTES = 5 * 1024 * 1024, TIMEOUT = 15_000, MAX_HOPS = 5;
const fail = (code) => Object.assign(new Error(code), { recipeCode: code });

/* ---------- fetching, public websites only ---------- */
const blocked = new net.BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(ip, bits, 'ipv4');
const publicV6 = new net.BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
for (const [ip, bits] of [['2002::', 16], ['2001::', 32], ['2001:db8::', 32]]) blocked.addSubnet(ip, bits, 'ipv6');   // tunnels to IPv4, and examples
function isPublicAddress(ip) {
  const v = net.isIP(ip);
  if (v === 4) return !blocked.check(ip, 'ipv4');
  if (v === 6) return publicV6.check(ip, 'ipv6') && !blocked.check(ip, 'ipv6');
  return false;
}
/** Checks the address actually being connected to, so a website can't point us at something private */
function safeLookup(host, options, cb) {
  dns.lookup(host, { ...options, all: true }, (err, list) => {
    if (err) return cb(err);
    const ok = list.filter((a) => isPublicAddress(a.address));
    if (!ok.length) return cb(fail('bad-link'));
    if (options.all) return cb(null, ok);
    cb(null, ok[0].address, ok[0].family);
  });
}
function checkUrl(text) {
  let u; try { u = new URL(String(text)); } catch { throw fail('bad-link'); }
  if (!['http:', 'https:'].includes(u.protocol) || u.port || u.username || u.password) throw fail('bad-link');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) ? !isPublicAddress(host) : !host.includes('.')) throw fail('bad-link');
  return u;
}
function getOnce(u, signal) {
  return new Promise((resolve, reject) => {
    const req = (u.protocol === 'https:' ? https : http).get(u, {
      lookup: safeLookup, signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MealPlannerRecipeReader/1.0)', Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-GB,en;q=0.9', 'Accept-Encoding': 'gzip, deflate, br' },
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.destroy(); return resolve({ next: res.headers.location }); }
      if (res.statusCode !== 200) { res.destroy(); return reject(fail([401, 402, 403, 429, 451].includes(res.statusCode) ? 'blocked' : [404, 410].includes(res.statusCode) ? 'not-found' : 'no-answer')); }
      const enc = res.headers['content-encoding'];
      const unzip = enc === 'gzip' ? zlib.createGunzip() : enc === 'br' ? zlib.createBrotliDecompress() : enc === 'deflate' ? zlib.createInflate() : null;
      const body = unzip ? res.pipe(unzip) : res;
      const parts = []; let size = 0;
      body.on('data', (c) => { size += c.length; if (size > MAX_BYTES) { req.destroy(); body.destroy(); reject(fail('no-recipe')); } else parts.push(c); });
      body.on('end', () => resolve({ html: Buffer.concat(parts).toString('utf8') }));
      body.on('error', reject); res.on('error', reject);
    });
    req.on('error', reject);
  });
}
async function fetchPage(text) {
  let u = checkUrl(text);
  const signal = AbortSignal.timeout(TIMEOUT);
  for (let i = 0; i <= MAX_HOPS; i++) {
    let r;
    try { r = await getOnce(u, signal); } catch (e) { throw e.recipeCode ? e : fail('no-answer'); }
    if (r.html != null) return { html: r.html, url: u.href };
    let next; try { next = new URL(r.next, u); } catch { throw fail('no-answer'); }
    u = checkUrl(next.href);
  }
  throw fail('no-answer');
}

/* ---------- finding the recipe in the page ---------- */
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', frac12: '½', frac14: '¼', frac34: '¾', deg: '°', eacute: 'é', egrave: 'è', ecirc: 'ê', agrave: 'à', ccedil: 'ç', ntilde: 'ñ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', times: '×' };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] !== '#') return NAMED[e] ?? NAMED[e.toLowerCase()] ?? m;
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
});
// Decoded twice: some sites escape text that was already escaped. Tags go after each pass.
const text = (s) => { let t = String(s ?? ''); for (let i = 0; i < 2; i++) t = decode(t.replace(/<[^>]*>/g, ' ')); return t.replace(/\s+/g, ' ').trim(); };
const list = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);

function findRecipe(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return null;
  if (!Array.isArray(node) && list(node['@type']).some((t) => /(^|[/:])Recipe$/i.test(String(t))) && list(node.recipeIngredient ?? node.ingredients).length) return node;
  for (const v of Object.values(node)) { const hit = findRecipe(v, depth + 1); if (hit) return hit; }
  return null;
}
function readRecipe(html) {
  let name = '', lines = [];
  for (const m of html.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try { data = JSON.parse(m[1].replace(/^\s*(<!--|\/\/<!\[CDATA\[)|(-->|\/\/\]\]>)\s*$/g, '').replace(/[\u0000-\u001f]+/g, ' ')); } catch { continue; }
    const r = findRecipe(data);
    if (r) { name = text(r.name); lines = list(r.recipeIngredient ?? r.ingredients).flatMap((l) => String(typeof l === 'object' ? l?.name ?? '' : l).split(/\n|<br\s*\/?>/i)).map(text); break; }
  }
  if (!lines.length) {   // older sites mark each ingredient in the page itself
    lines = [...html.matchAll(/<(\w+)\b[^>]*itemprop=["']?(?:recipeIngredient|ingredients)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => text(m[2]));
  }
  if (!name) name = text(html.match(/<meta[^>]*property=["']og:title["'][^>]*content="([^"]*)"/i)?.[1] || html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]).split(/ [|–—] /)[0];
  return { name: name.slice(0, 120), ingredients: lines.filter(Boolean).slice(0, 80).map((l) => l.slice(0, 200)) };
}

module.exports = { fetchPage, readRecipe, checkUrl, isPublicAddress };
