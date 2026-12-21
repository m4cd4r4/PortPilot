/**
 * Real-Electron check of the live browser pictures behind the home wall (src/core/browserLiveThumbs.js),
 * with REAL headless Brave, against a THROWAWAY config.
 * Run: node tests/browser-live-thumbs.e2e.js   (skips without Brave; about 2 minutes, most of it waiting)
 *
 * Covers, at the real 30 s interval:
 *  - a running profile yields a picture as soon as a surface asks, and a FRESH one within 35 s while asked;
 *  - the picture is a JPEG of the page (not a blank frame);
 *  - a sensitive profile (named stripe) is never pictured: { off: true, why: 'default' };
 *  - once the window is hidden, no new picture is taken (the held key still resolves 40 s later);
 *  - no JPEG lands anywhere in the config folder outside the browsers' own profile folders.
 */
const http = require('http');
const h = require('./e2e-harness');
const profiles = require('../src/core/browserProfiles');
const { fs, path, until, sleep } = h;

const BRAVE = ['C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe', 'C:/Program Files (x86)/BraveSoftware/Brave-Browser/Application/brave.exe']
  .find((p) => fs.existsSync(p));
if (!BRAVE) { console.log('SKIP browser-live-thumbs: Brave is not installed'); process.exit(0); }

const { check, finish } = h.checker();
const world = h.makeWorld('pp-blt-');

/** Every file under dir, skipping the listed folders. */
function walk(dir, skip, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (skip.some((s) => path.resolve(s) === path.resolve(p))) continue;
    if (e.isDirectory()) walk(p, skip, out); else out.push(p);
  }
  return out;
}
const isJpeg = (file) => {
  try { const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(3); fs.readSync(fd, b, 0, 3, 0); fs.closeSync(fd); return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff; } catch { return false; }
};

async function main() {
  const server = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<title>Live demo</title><body style="margin:0;background:#1d4ed8;color:#fff;font:64px sans-serif"><h1>Live demo</h1></body>'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const site = `http://127.0.0.1:${server.address().port}/`;
  const [pDemo, pStripe] = await h.freePorts(2);
  world.writeConfig({
    browserProfiles: [
      { name: 'demo', port: pDemo, browser: 'brave', mode: 'headless', url: site },
      { name: 'stripe', port: pStripe, browser: 'brave', mode: 'headless', url: site },
    ],
  });

  const { app, win } = await h.launch(world, { width: 1440, height: 900 });
  const api = (fn, ...args) => win.evaluate(([f, a]) => window.portpilot.browsers[f](...a), [fn, args]);
  try {
    console.log('step: start two headless Brave profiles');
    for (const name of ['demo', 'stripe']) {
      const r = await api('start', name);
      check(`${name} starts`, r.success === true, r.error || '');
    }

    console.log('step: ask for the index until the first picture lands');
    let first = null;
    await until(async () => {
      const r = await api('liveIndex');
      if (r.byProfile && r.byProfile.demo && r.byProfile.demo.key) first = { ...r.byProfile.demo, stripe: r.byProfile.stripe, seenAt: Date.now() };
      return !!first;
    }, 20000, 'a first picture of demo').catch(() => {});
    check('a picture arrives within 20 s of the first ask', !!first);
    if (!first) return;
    check('the index names the page host and title, not the full URL', first.host === '127.0.0.1' && first.title === 'Live demo', JSON.stringify(first));
    check('the sensitive profile is off by default', first.stripe && first.stripe.off === true && first.stripe.why === 'default', JSON.stringify(first.stripe));
    const got = await api('liveGet', [first.key]);
    const url = got.thumbs && got.thumbs[first.key];
    check('the picture is a JPEG data URL', typeof url === 'string' && url.startsWith('data:image/jpeg;base64,/9j/'));
    check('the picture is not a blank frame', typeof url === 'string' && url.length > 2000, `${url ? url.length : 0} chars`);

    console.log('step: keep asking (every 3 s, as a visible surface would) until the picture changes');
    let fresh = null;
    const deadline = first.seenAt + 35000;
    while (Date.now() < deadline && !fresh) {
      await sleep(3000);
      const r = await api('liveIndex');
      const k = r.byProfile && r.byProfile.demo && r.byProfile.demo.key;
      if (k && k !== first.key) fresh = { key: k, after: Date.now() - first.seenAt };
    }
    check('a fresh picture within 35 s while visible', !!fresh, fresh ? `${Math.round(fresh.after / 1000)} s` : 'none');
    check('the replaced key no longer resolves', fresh && Object.keys((await api('liveGet', [first.key])).thumbs).length === 0);

    console.log('step: hide the window and stop asking for 40 s');
    const held = fresh ? fresh.key : first.key;
    await app.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) w.hide(); });
    await sleep(40000);
    // liveGet does not renew the demand; a new capture would have replaced (and so removed) this key.
    const still = await api('liveGet', [held]);
    check('no new picture while hidden (the held key still resolves)', !!(still.thumbs && still.thumbs[held]));

    console.log('step: nothing on disk');
    const skip = ['demo', 'stripe'].map((n) => profiles.userDataDirFor(world.configPath, { name: n }));
    const jpegs = walk(world.configDir, skip).filter(isJpeg);
    check('no JPEG in the config folder outside the browsers\' own profile folders', jpegs.length === 0, jpegs.slice(0, 3).join(', '));
  } finally {
    for (const name of ['demo', 'stripe']) { try { await api('stop', name); } catch { /* app may be gone */ } }
    await h.closeBrowserOn(pDemo);
    await h.closeBrowserOn(pStripe);
    await h.closeApp(app);
    server.close();
  }
}

main().then(() => process.exit(finish() ? 0 : 1), (err) => { console.error(err); finish(); process.exit(1); });
