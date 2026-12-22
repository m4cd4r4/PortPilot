// ui/src/styles.css: Light and System's light define the same colours, and every text pair meets
// WCAG AA (4.5:1) in Night and Light, with each accent the picker offers.
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const src = path.join(__dirname, '..', 'ui', 'src');
const css = fs.readFileSync(path.join(src, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const prefs = fs.readFileSync(path.join(src, 'prefs.ts'), 'utf8');

function tokens(selector) {
  const at = css.indexOf(`${selector} {`);
  assert.ok(at >= 0, `missing block ${selector}`);
  const body = css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(([, k, v]) => [k, v.trim()]));
}
const night = tokens(':root');
const light = tokens(":root[data-theme='light']");
assert.deepStrictEqual(tokens(":root:not([data-theme='light']):not([data-theme='night'])"), light,
  "System's light colours differ from Light's");

const accents = [...prefs.matchAll(/id: '(\w+)'.*?hue: (\d+), light: (\d+)/g)].map((m) => ({ id: m[1], hue: Number(m[2]), light: Number(m[3]) }));
assert.ok(accents.length >= 5, `expected the accents in prefs.ts, found ${accents.length}`);

function hsl(h, s, l) {
  const a = s * Math.min(l, 1 - l);
  return [0, 8, 4].map((n) => { const k = (n + h / 30) % 12; return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))); });
}
/** A token as [r, g, b]: hex, the accent's hsl(), or color-mix(in srgb, A n%, B). */
function rgb(t, value, acc) {
  let m;
  if ((m = value.match(/^var\((--[\w-]+)\)$/))) return rgb(t, t[m[1]], acc);
  if ((m = value.match(/^#([0-9a-f]{6})$/i))) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  if ((m = value.match(/^hsl\(var\(--ah\) (\d+)% (?:(\d+)%|var\(--al\))\)$/))) return hsl(acc.hue, m[1] / 100, (m[2] ?? acc.light) / 100);
  if ((m = value.match(/^color-mix\(in srgb, (.+) (\d+)%, (.+)\)$/))) {
    const [a, b, p] = [rgb(t, m[1], acc), rgb(t, m[3], acc), m[2] / 100];
    return a.map((x, i) => x * p + b[i] * (1 - p));
  }
  throw new Error(`cannot read the colour "${value}"`);
}
const lum = (c) => { const [r, g, b] = c.map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
assert.ok(Math.abs(ratio([0, 0, 0], [255, 255, 255]) - 21) < 0.01, 'the ratio of black on white must be 21');
assert.ok(ratio([119, 119, 119], [255, 255, 255]) < 4.5, 'a known failing pair (#777 on white) must fail');

const surfaces = ['--bg', '--pn', '--pn2', '--hov'];
const pairs = [
  ...['--tx', '--tx2', '--mut', '--ok', '--warn', '--bad', '--capp', '--cbr', '--cport'].flatMap((fg) => surfaces.map((bg) => [fg, bg])),
  ['--warn', '--warn-bg'], ['--bad', '--bad-bg'], ['--onacc', '--acc'], ['--acc', '--pn'],
];
const low = [];
for (const [name, t] of [['Night', night], ['Light', { ...night, ...light }]]) {
  for (const acc of accents) {
    for (const [fg, bg] of pairs) {
      const r = ratio(rgb(t, t[fg], acc), rgb(t, t[bg], acc));
      if (r < 4.5) low.push(`${name} ${fg} on ${bg}${/acc/.test(fg + bg) ? ` (accent ${acc.id})` : ''}: ${r.toFixed(2)}`);
    }
  }
}
assert.deepStrictEqual([...new Set(low)], [], 'text pairs under 4.5:1');
console.log(`ui-contrast: ${pairs.length} pairs, 2 themes, ${accents.length} accents, all at least 4.5:1`);
