/* v1.8.0 browser smoke test: real IndexedDB migration, backup, snapshot, metrics, profiles and the early-stop card.
   Usage: node tests/e2e-v180.js (needs puppeteer-core and Chrome). */
const puppeteer = require('puppeteer-core');
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
(async () => {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html';
    const f = path.join(root, p);
    if (!f.startsWith(root) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
  }).listen(0);
  const base = 'http://127.0.0.1:' + server.address().port + '/';
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 412, height: 915, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const check = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const click = s => page.$eval(s, e => e.click());
  const text = s => page.$eval(s, e => e.textContent);
  const visible = s => page.$eval(s, e => !e.classList.contains('hidden'));
  const dl = fs.mkdtempSync(path.join(os.tmpdir(), 'obd180-'));
  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });

  // Seed a real v2 database before the app opens it.
  await page.goto(base + 'manifest.webmanifest');
  await page.evaluate(() => new Promise((res, rej) => {
    const r = indexedDB.open('obdscanner', 2);
    r.onupgradeneeded = () => {
      const db = r.result;
      db.createObjectStore('sessions', { keyPath: 'id' });
      db.createObjectStore('rows', { autoIncrement: true }).createIndex('sid', 'sid');
      db.createObjectStore('gps', { autoIncrement: true }).createIndex('sid', 'sid');
    };
    r.onsuccess = () => {
      const db = r.result, t = db.transaction(['sessions', 'rows', 'gps'], 'readwrite');
      t.objectStore('sessions').put({ id: 's-v2', name: 'Old v2 drive', profile: 'Quick look', pids: ['0D'], start: 1000, end: 10000, samples: 6 });
      [[0, 0], [1000, 0], [2000, 0], [4000, 50], [6000, 70], [8000, 90], [9000, 100]].forEach(([dt, v]) => t.objectStore('rows').add({ sid: 's-v2', t: 1000 + dt, v: { '0D': v } }));
      t.objectStore('gps').add({ sid: 's-v2', t: 1000, lat: 29.88, lng: -97.94, spd: 0 });
      t.oncomplete = () => { db.close(); res(); }; t.onerror = () => rej(t.error);
    };
  }));
  errors.length = 0; // favicon 404 on the bare manifest page
  await page.goto(base, { waitUntil: 'networkidle0' });
  await click('.tabs [data-view=logs]');
  await page.waitForSelector('[data-view-s="s-v2"]');
  const mig = await page.evaluate(async () => {
    const rows = await Store.getRows('s-v2'), gps = await Store.getGps('s-v2');
    const dbs = await indexedDB.databases();
    return { rows: rows.length, gps: gps.length, db: dbs.find(d => d.name === 'obdscanner') };
  });
  check(mig.rows === 7 && mig.gps === 1 && mig.db.version === 3, 'real v2 -> v3 migration kept data: ' + JSON.stringify(mig));
  await page.waitForFunction(() => /persistent/.test(document.querySelector('#storage-status').textContent));
  check(/used of/.test(await text('#storage-status')), 'storage status: ' + await text('#storage-status'));
  await click('[data-view-s="s-v2"]');
  await page.waitForSelector('#sd-060');
  check(/6\.7s/.test(await text('#sd-060')), 'saved 0-60: ' + await text('#sd-060'));
  await click('#sd-close');
  for (let i = 0; i < 5; i++) {
    await click('[data-play-s="s-v2"]');
    await page.waitForFunction(() => !document.querySelector('#session-detail').classList.contains('hidden') && document.querySelector('#play-map.leaflet-container'));
    await click('#sd-close');
  }
  await wait(400);
  check(errors.length === 0 && await visible('#session-list'), 'opening and closing the drive map quickly 5 times is clean ' + errors.join(' | '));

  // Export all, delete, import, import again.
  await click('#btn-export-all');
  let file;
  for (let i = 0; i < 50 && !file; i++) { await wait(100); file = fs.readdirSync(dl).find(f => f.endsWith('.json')); }
  check(!!file, 'Export all downloaded ' + file);
  const backupPath = path.join(dl, file);
  const env = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
  check(env.schemaVersion === 1 && env.appVersion === 'v1.8.0' && env.sessions.length === 1, 'backup envelope');
  await page.evaluate(() => Store.deleteSession('s-v2'));
  const input = await page.$('#import-file');
  await input.uploadFile(backupPath);
  await page.waitForFunction(async () => (await Store.listSessions()).length === 1);
  check(await page.evaluate(async () => (await Store.getRows('s-v2')).length === 7 && (await Store.getGps('s-v2')).length === 1), 'import restored rows and GPS');
  await page.$eval('#import-file', e => { e.value = ''; });
  await input.uploadFile(backupPath);
  await page.waitForFunction(() => /Skipped 1/.test(document.querySelector('#toast').textContent));
  check(await page.evaluate(async () => (await Store.getRows('s-v2')).length === 7), 'second import skipped the existing session');

  // Profile label and slow PID.
  await click('.tabs [data-view=profiles]');
  await click('[data-edit="preset-quick"]');
  await page.type('#pe-vehicle', '2013 Lancer');
  await click('[data-slow="05"]');
  await click('#pe-save');
  const prof = await page.evaluate(() => JSON.parse(localStorage.getItem('obd.profiles.v1')).find(p => p.id === 'preset-quick'));
  check(prof.vehicleLabel === '2013 Lancer' && prof.slowPids.join() === '05', 'profile label and slow PID saved');

  await click('.tabs [data-view=connect]');
  check(await page.$eval('#s-unplug', e => e.checked), 'unplug reminder defaults on');
  await click('#btn-mock');
  await page.waitForFunction(() => document.querySelector('#status').classList.contains('on'), { timeout: 15000 });

  await click('.tabs [data-view=live]');
  await click('#metric-sensors');
  await click('#btn-live');
  await page.waitForFunction(() => document.querySelector('#m-trim').textContent !== '—', { timeout: 10000 });
  check(true, 'fuel trim metric: ' + await text('#m-trim') + ' ' + await text('#m-trim-sub'));
  check(/From MAF/.test(await text('#m-mpg-sub')), 'MPG source: ' + await text('#m-mpg'));
  await click('#btn-rec');
  await wait(1500);
  const rec = await page.evaluate(() => window.__app.state.recording.meta);
  check(rec.vehicleLabel === '2013 Lancer' && !rec.pids.includes('10'), 'recording stamped with label; metric extras not recorded');
  await click('.tabs [data-view=codes]');
  await click('#btn-snapshot');
  check(/Stop recording/.test(await text('#toast')), 'snapshot refused while recording');
  await click('.tabs [data-view=live]');
  await click('#btn-rec');
  await wait(500);
  const leak = await page.evaluate(async (sid) => {
    const m = (await Store.listSessions()).find(s => s.id === sid), rows = await Store.getRows(sid);
    const keys = new Set(); rows.forEach(r => Object.keys(r.v).forEach(k => keys.add(k)));
    const csv = window.__buildCsv(m, rows, 'imperial');
    return { n: rows.length, keys: [...keys], bad: /undefined|NaN|\[0110\]|\[0106\]/.test(csv) };
  }, rec.id);
  check(leak.n > 0 && !leak.keys.includes('10') && !leak.keys.includes('06') && !leak.bad, 'metric extras stay out of rows and CSV: ' + leak.keys.join(','));

  await click('.tabs [data-view=codes]');
  check((await page.$$('#readiness .rd')).length === 11, 'readiness dashboard shows 11 monitors');
  await click('#btn-snapshot');
  await page.waitForSelector('[data-snap-csv]', { timeout: 30000 });
  check(await page.evaluate(() => window.__app.state.live && !window.__app.state.snapping), 'snapshot saved and Live resumed');
  await click('[data-snap-csv]');
  await click('[data-snap-json]');
  await wait(800);
  const files = fs.readdirSync(dl);
  check(files.some(f => /^obd-snapshot_.*\.csv$/.test(f)) && files.some(f => /^obd-snapshot_.*\.json$/.test(f)), 'snapshot CSV and JSON downloaded');

  // Unplug reminder: engine off in the mock.
  await page.evaluate(() => { const m = window.__app.state.transport, o = m._pidData.bind(m); m._pidData = p => (p === '0C' ? '0000' : o(p)); });
  await page.waitForFunction(() => !document.querySelector('#unplug-toast').classList.contains('hidden'), { timeout: 25000 });
  check(true, 'unplug reminder shown after engine off');
  await click('#btn-unplug-dismiss');
  await wait(800);
  check(!(await visible('#unplug-toast')), 'unplug reminder dismissed');
  await click('.tabs [data-view=connect]');
  await click('#btn-disconnect');

  // Early-stop card with a fake wedged Bluetooth device.
  await page.evaluate(() => {
    const u = s => '0000' + s + '-0000-1000-8000-00805f9b34fb';
    const hang = () => new Promise(() => {});
    const ch = (id, p) => ({ uuid: u(id), properties: p, addEventListener() {}, startNotifications: hang, writeValueWithoutResponse: hang, writeValueWithResponse: hang });
    const chars = [ch('ffea', { notify: true }), ch('fff1', { notify: true }), ch('fff2', { write: true, writeWithoutResponse: true })];
    const svc = { uuid: u('fff0'), getCharacteristics: async () => chars };
    const srv = { getPrimaryServices: async () => [svc], getPrimaryService: async () => svc };
    const dev = { name: 'OBDII', id: 'x', addEventListener() {}, gatt: { connected: false, async connect() { this.connected = true; return srv; }, disconnect() { this.connected = false; } } };
    Object.defineProperty(navigator, 'bluetooth', { value: { requestDevice: async () => dev }, configurable: true });
    const Orig = Transport.BleTransport;
    Transport.BleTransport = function (o) { return new Orig(Object.assign({}, o, { postConnectDelay: 0, notifyTimeout: 30, opTimeout: 30, writeTimeout: 30, descTimeout: 30, reconnectWait: 5 })); };
    Transport.BleTransport.isSupported = () => true;
  });
  await click('#btn-connect');
  await page.waitForFunction(() => !document.querySelector('#conn-help').classList.contains('hidden'), { timeout: 10000 });
  check(await visible('#conn-wedge') && await visible('#btn-continue-connect') && await visible('#btn-copy-summary'), 'early-stop card with Continue trying and Copy summary');
  check((await text('#conn-summary')).split('\n').length === 4, 'summary lists 3 attempts');
  await click('#btn-continue-connect');
  await page.waitForFunction(() => !document.querySelector('#conn-help').classList.contains('hidden') && document.querySelector('#conn-summary').textContent.split('\n').length === 11, { timeout: 10000 });
  check(!(await visible('#btn-continue-connect')), 'Continue trying ran the remaining attempts');

  // Blocked upgrade in a separate browser profile.
  const ctx = await browser.createBrowserContext();
  const old = await ctx.newPage();
  await old.goto(base + 'manifest.webmanifest');
  await old.evaluate(() => new Promise(res => { const r = indexedDB.open('obdscanner', 2); r.onupgradeneeded = () => { r.result.createObjectStore('sessions', { keyPath: 'id' }); r.result.createObjectStore('rows', { autoIncrement: true }).createIndex('sid', 'sid'); r.result.createObjectStore('gps', { autoIncrement: true }).createIndex('sid', 'sid'); }; r.onsuccess = () => { window.held = r.result; res(); }; }));
  const fresh = await ctx.newPage();
  fresh.on('pageerror', e => errors.push(e.message));
  await fresh.goto(base, { waitUntil: 'networkidle0' });
  await fresh.waitForFunction(() => !document.querySelector('#db-blocked').classList.contains('hidden'), { timeout: 5000 });
  check(true, 'blocked upgrade banner shown');
  await old.evaluate(() => window.held.close());
  await fresh.waitForFunction(() => document.querySelector('#db-blocked').classList.contains('hidden'), { timeout: 5000 });
  check(true, 'blocked upgrade banner clears');
  await ctx.close();

  check(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); server.close();
  console.log('E2E V180 PASS');
})().catch(e => { console.error(e); process.exit(1); });
