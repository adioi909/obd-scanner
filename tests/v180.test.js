/* v1.8.0 tests: backups, IndexedDB migration, readiness, snapshots, wedged-link early stop and live metrics. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const V = require('../js/v180.js');
const PIDS = require('../js/pids.js');
const ELM = require('../js/elm.js');
const { Obd } = require('../js/obd.js');
const { BleTransport, MockTransport, ElmSession, detectWedged, formatAttemptSummary } = require('../js/transport.js');
const { createFakeGattDongle } = require('./fake-gatt.js');
const { createFakeIdb } = require('./fake-idb.js');
const root = path.join(__dirname, '..');

function freshStore(idb) {
  idb = idb || createFakeIdb();
  global.indexedDB = idb.indexedDB; global.IDBKeyRange = idb.IDBKeyRange;
  delete require.cache[require.resolve('../js/storage.js')];
  return { S: require('../js/storage.js').Store, idb };
}
const meta = (id, start = 1000) => ({ id, name: id, profile: 'Quick look', pids: ['0C', '0D'], start, end: start + 5000, samples: 3, vin: 'JA32U2FU9DU010476', adapter: 'ble' });
async function seed(S, id, start) {
  await S.putSession(meta(id, start));
  await S.addRows([0, 1, 2].map(i => ({ sid: id, t: start + i * 1000, v: { '0C': 800 + i, '0D': i } })));
  await S.addGps([{ sid: id, t: start, lat: 29.88, lng: -97.94, spd: 0 }]);
}
function openRaw(idb, version, upgrade) {
  return new Promise((res, rej) => {
    const r = idb.indexedDB.open('obdscanner', version);
    r.onupgradeneeded = () => upgrade && upgrade(r.result);
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
function rawTx(db, stores, fn) {
  return new Promise((res, rej) => { const t = db.transaction(stores, 'readwrite'); t.oncomplete = res; t.onerror = () => rej(t.error); fn(t); });
}

test('v1.8.0: backup round trip keeps sessions, rows, GPS and snapshots in a chunked envelope', async () => {
  const a = freshStore().S;
  await seed(a, 's-1', 1000); await seed(a, 's-2', 9000);
  await a.putSnapshot({ id: 'snap-1', t: 5, codes: {} });
  const seen = [];
  const out = await a.exportBackup('v1.8.0', (i, n) => seen.push(i + '/' + n));
  assert.deepEqual(seen, ['1/2', '2/2']);
  assert.ok(out.chunks >= 5);
  const text = await out.blob.text();
  const env = JSON.parse(text);
  assert.equal(env.schemaVersion, 1); assert.equal(env.appVersion, 'v1.8.0'); assert.ok(!isNaN(Date.parse(env.exportedAt)));
  const before = { s: await a.listSessions(), r: await a.getRows('s-1'), g: await a.getGps('s-2') };
  const b = freshStore().S;
  const res = await b.importBackup(text);
  assert.equal(res.imported, 2); assert.equal(res.snapshotsImported, 1);
  assert.deepEqual(await b.listSessions(), before.s);
  assert.deepEqual(await b.getRows('s-1'), before.r);
  assert.deepEqual(await b.getGps('s-2'), before.g);
  assert.equal((await b.listSnapshots())[0].id, 'snap-1');
});

test('v1.8.0: import skips an existing session id entirely and strips auto-increment keys on new ones', async () => {
  const { S, idb } = freshStore();
  await seed(S, 's-1', 1000);
  const backup = { schemaVersion: 1, sessions: [
    { meta: Object.assign(meta('s-1', 1000), { name: 'changed' }), rows: [{ sid: 's-1', t: 1, v: {} }], gps: [{ sid: 's-1', t: 1 }] },
    { meta: meta('s-9', 2000), rows: [{ id: 1, key: 1, sid: 'wrong', t: 2000, v: { '0C': 1 } }], gps: [{ id: 1, sid: 'wrong', t: 2000, lat: 1, lng: 2 }] },
  ] };
  const res = await S.importBackup(backup);
  assert.equal(res.skipped, 1); assert.equal(res.imported, 1); assert.equal(res.snapshotsImported, 0);
  assert.equal((await S.listSessions()).find(s => s.id === 's-1').name, 's-1');
  assert.equal((await S.getRows('s-1')).length, 3); assert.equal((await S.getGps('s-1')).length, 1);
  const rows = await S.getRows('s-9');
  assert.deepEqual(rows, [{ sid: 's-9', t: 2000, v: { '0C': 1 } }]);
  assert.equal((await S.getGps('s-9'))[0].id, undefined);
  assert.equal(idb.dbs.get('obdscanner').stores.get('rows').data.size, 4);
  const again = await S.importBackup(backup);
  assert.equal(again.imported, 0); assert.equal(again.skipped, 2);
  await assert.rejects(S.importBackup('{"foo":1}'), /not an OBD Scanner backup/);
});

test('v1.8.0: v2 to v3 migration keeps seeded sessions, rows and GPS and adds snapshots', async () => {
  const idb = createFakeIdb();
  const v2 = await openRaw(idb, 2, (db) => {
    db.createObjectStore('sessions', { keyPath: 'id' });
    db.createObjectStore('rows', { autoIncrement: true }).createIndex('sid', 'sid');
    db.createObjectStore('gps', { autoIncrement: true }).createIndex('sid', 'sid');
  });
  const m = meta('s-old', 100), r = { sid: 's-old', t: 100, v: { '0C': 750 } }, g = { sid: 's-old', t: 100, lat: 1, lng: 2 };
  await rawTx(v2, ['sessions', 'rows', 'gps'], (t) => { t.objectStore('sessions').put(m); t.objectStore('rows').add(r); t.objectStore('gps').add(g); });
  const { S } = freshStore(idb);
  const blocked = [];
  S.setBlockedHandler((msg) => blocked.push(msg));
  const pending = S.listSessions();
  await new Promise(res => setTimeout(res, 20));
  assert.match(blocked[0], /Close other OBD Scanner tabs/);
  v2.close();
  assert.deepEqual(await pending, [m]);
  assert.equal(blocked[1], null, 'banner is cleared once the upgrade finishes');
  assert.deepEqual(await S.getRows('s-old'), [r]);
  assert.deepEqual(await S.getGps('s-old'), [g]);
  assert.deepEqual(await S.listSnapshots(), []);
  const db = idb.dbs.get('obdscanner');
  assert.equal(db.version, 3);
  assert.deepEqual([...db.stores.keys()].sort(), ['gps', 'rows', 'sessions', 'snapshots']);
  // A newer tab upgrading later: this connection closes itself on versionchange.
  const v4 = await openRaw(idb, 4);
  assert.equal(v4.version, 4);
  v4.close();
});

test('v1.8.0: readiness decoding for spark and diesel', () => {
  const s = V.decodeReadiness([0x82, 0x17, 0x65, 0x05]);
  assert.equal(s.mil, true); assert.equal(s.dtcCount, 2); assert.equal(s.ignition, 'spark');
  const st = (r, n) => r.monitors.find(m => m.name === n).status;
  assert.equal(st(s, 'Misfire'), 'notready');
  assert.equal(st(s, 'Fuel system'), 'ready');
  assert.equal(st(s, 'Catalyst'), 'notready');
  assert.equal(st(s, 'Evaporative system'), 'notready');
  assert.equal(st(s, 'Oxygen sensor'), 'ready');
  assert.equal(st(s, 'Heated catalyst'), 'unsupported');
  const unsup = V.decodeReadiness([0x00, 0x70, 0x00, 0xFF]);
  assert.ok(unsup.monitors.every(m => m.status === 'unsupported'), 'supported bit is checked first');
  const dsl = V.decodeReadiness([0x01, 0x0F, 0xEB, 0x40]);
  assert.equal(dsl.ignition, 'diesel'); assert.equal(dsl.mil, false); assert.equal(dsl.dtcCount, 1);
  assert.equal(st(dsl, 'NMHC catalyst'), 'ready');
  assert.equal(st(dsl, 'NOx / SCR aftertreatment'), 'ready');
  assert.equal(st(dsl, 'Boost pressure'), 'ready');
  assert.equal(st(dsl, 'PM filter'), 'notready');
  assert.ok(!dsl.monitors.some(m => m.name === 'Catalyst'));
  assert.equal(V.decodeReadiness([0, 0]), null);
});

test('v1.8.0: readiness prefers engine ECU 7E8 when several modules reply', async () => {
  const reps = V.monitorReplies('7E9 06 41 01 00 00 00 00\r7E8 06 41 01 81 07 E5 00');
  assert.equal(V.pickMonitorReply(reps).ecu, '7E8');
  const sent = []; let h = false;
  const obd = { isCan: true, adapter: ELM.createAdapterState(), async cmd(c) {
    sent.push(c);
    if (c === 'ATH1') { h = true; return 'OK'; }
    if (c === 'ATH0') { h = false; return 'OK'; }
    return h ? '7E90641010007FF00\r7E806410181070100' : '41010007FF00\r410181070100';
  } };
  const r = await V.readReadiness(obd);
  assert.equal(r.ecu, '7E8'); assert.equal(r.dtcCount, 1);
  assert.deepEqual(sent, ['0101', 'ATH1', '0101', 'ATH0']);
  assert.equal(obd.adapter.dirty, false);
});

test('v1.8.0: lambda 0124 decoding and dynamic O2 selection', () => {
  const out = V.decodeO2('24', [0x80, 0x00, 0x40, 0x00]);
  assert.equal(out[0].value, 1); assert.equal(out[0].unit, 'λ');
  assert.equal(out[1].value, 2); assert.equal(out[1].unit, 'V');
  assert.equal(PIDS.decode('24', [0x80, 0x00, 0x40, 0x00]), 1);
  assert.deepEqual(V.o2Pids(['0C', '15', '24']), ['15', '24']);
  assert.deepEqual(V.o2Pids(['14', '34']), ['14', '34']);
});

async function mockObd(opts) {
  const mock = new MockTransport(Object.assign({ latency: 0 }, opts));
  await mock.connect();
  const obd = new Obd(new ElmSession(mock, { timeout: 500 }), { pidTimeout: 500 });
  await obd.init('0'); await obd.readSupported();
  mock.cmdLog.length = 0;
  return { mock, obd };
}

test('v1.8.0: snapshot reads codes, readiness, freeze frame and O2 with read-only commands; CSV is flat', async () => {
  const { mock, obd } = await mockObd();
  const s = await V.takeSnapshot(obd, { appVersion: 'v1.8.0', vehicleLabel: '2013 Lancer', rounds: 2 });
  assert.deepEqual(s.codes.stored.codes.map(c => c.code), ['P0133', 'P0442']);
  assert.equal(s.codes.pending.codes[0].code, 'P0171');
  assert.equal(s.codes.permanent.codes[0].code, 'P0133');
  assert.equal(s.freezeFrame.dtc, 'P0133');
  assert.equal(s.readiness.dtcCount, 2);
  assert.equal(s.live.samples.length, 2);
  assert.ok(s.live.samples[0].values.some(v => v.pid === '15'));
  mock.cmdLog.forEach(c => assert.ok(/^(01|02|03|07|0A)/.test(c), c));
  const lines = V.snapshotCsv(s).trim().split('\r\n');
  assert.ok(lines[0].endsWith('section,item,code,value,unit,timestamp'));
  const cols = (l) => l.replace(/"([^"]|"")*"/g, 'x').split(',').length;
  lines.forEach(l => assert.equal(cols(l), 6, l));
});

test('v1.8.0: snapshot on the Lancer profile samples 24 and 15, not 14, and skips Mode 02 without a freeze-frame DTC', async () => {
  const { mock, obd } = await mockObd({ car: 'mitsubishi2013' });
  const orig = mock._pidData.bind(mock);
  mock._pidData = (p) => (p === '24' ? '80004000' : orig(p));
  const s = await V.takeSnapshot(obd, { rounds: 1 });
  assert.ok(s.live.pids.includes('24') && s.live.pids.includes('15') && !s.live.pids.includes('14'));
  assert.ok(s.live.samples[0].values.some(v => v.key === '24.lambda' && v.value === 1));
  assert.deepEqual(mock.cmdLog.filter(c => c.startsWith('02')), ['020200']);
});

const FAST = { postConnectDelay: 0, postSubscribeDelay: 0, subscribeRetryDelay: 5, reconnectWait: 5, notifyTimeout: 30, writeTimeout: 30, opTimeout: 30, descTimeout: 30, gattTimeout: 400, writeFirstDelay: 1 };
function ble(fakeOpts, tOpts) {
  const fake = createFakeGattDongle(fakeOpts);
  const t = new BleTransport(Object.assign({}, FAST, tOpts));
  t.device = fake.device; t.name = fake.device.name;
  return { fake, t };
}
function connectTimes(fake, fn) {
  const orig = fake.device.gatt.connect; let i = 0;
  fake.device.gatt.connect = function () { const ms = fn(++i); return new Promise(r => setTimeout(r, ms)).then(() => orig.call(this)); };
}

test('v1.8.0: wedged GATT stops after 3 attempts, keeps the remembered winner, and Continue trying resumes', async () => {
  const store = { 'obd.bleVariant': 'fff1-s1500-nodiag-direct' };
  const variantStore = { get: k => store[k] || null, set: (k, v) => { store[k] = v; } };
  const { fake, t } = ble({ wedgeFn: () => true }, { variantStore });
  connectTimes(fake, i => (i === 1 ? 80 : 5));
  let err;
  await assert.rejects(t.connect(), e => { err = e; return e.wedged && e.fatal; });
  assert.equal(fake.stats.connects, 3);
  assert.match(err.message, /Toggle Bluetooth/); assert.match(err.message, /unplug and replug/);
  assert.equal(store['obd.bleVariant'], 'fff1-s1500-nodiag-direct');
  assert.equal(err.attempts.length, 3);
  assert.equal(formatAttemptSummary(err.attempts).split('\n').length, 3);
  await assert.rejects(t.connect({ resume: true }), e => e.fatal && !e.wedged && /after 10 attempts/.test(e.message));
  assert.equal(fake.stats.connects, 10);
  assert.ok(t.attempts.some(a => /writefirst/.test(a.variant)), 'Continue trying reaches the write-first variant');
  assert.equal(fake.stats.concurrentRejections, 0);
});

test('v1.8.0: intermittent hangs that later succeed are not stopped early', async () => {
  // Two fast hangs then success.
  const a = ble({ wedgeFirstConnects: 2 });
  assert.equal(await a.t.connect(), true);
  assert.equal(a.fake.stats.connects, 3);
  // Several hangs, but each reconnect is a real reset.
  const b = ble({ wedgeFirstConnects: 4 });
  connectTimes(b.fake, () => 60);
  assert.equal(await b.t.connect(), true);
  assert.equal(b.fake.stats.connects, 5);
  // A hang after a successful subscribe is not a first-op hang.
  const U = createFakeGattDongle().U;
  const c = ble({ hangStartNotificationsAlways: [U.fff1], respondOn: U.ffea });
  assert.equal(await c.t.connect(), true);
  assert.equal(c.t.attempts[0].firstOpHang, false);
});

test('v1.8.0: early stop needs two distinct variants; Cancel still works on Continue trying', async () => {
  const h = (n, variant, connectMs = 10) => ({ n, variant, connectMs, firstOpHang: true });
  assert.equal(detectWedged([h(1, 'a'), h(2, 'a'), h(3, 'a')]), false);
  assert.equal(detectWedged([h(1, 'a', 120), h(2, 'b'), h(3, 'a')]), true);
  assert.equal(detectWedged([h(1, 'a'), h(2, 'b', 120), h(3, 'c')]), false);
  const { t } = ble({ wedgeFn: () => true });
  await assert.rejects(t.connect(), e => e.wedged);
  const p = t.connect({ resume: true });
  setTimeout(() => t.cancel(), 10);
  await assert.rejects(p, e => e.cancelled);
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /id="btn-continue-connect"[^>]*>Continue trying</);
  assert.match(html, /id="btn-copy-summary"/);
});

test('v1.8.0: MPG formulas and smoothing', () => {
  assert.ok(Math.abs(V.mpgFromMaf(100, 20) - 35.505) < 1e-9);
  assert.ok(Math.abs(V.mpgFromFuelRate(100, 8) - 29.4) < 1e-9);
  assert.equal(V.mpgFromMaf(0, 20), null); assert.equal(V.mpgFromMaf(50, 0), null); assert.equal(V.mpgFromFuelRate(50, 0), null);
  assert.equal(V.estimateMpg({ '0D': 100, '10': 20, '5E': 8 }).source, '5E');
  assert.equal(V.estimateMpg({ '0D': 100, '10': 20 }).source, '10');
  const sm = V.createSmoother(3000);
  assert.equal(sm.push(20, 0), 20);
  const mid = sm.push(40, 1000);
  assert.ok(mid > 20 && mid < 40);
  assert.equal(sm.push(null, 2000), null);
});

test('v1.8.0: fuel-trim drift is gated on closed loop and held before flagging', () => {
  const m = V.createTrimMonitor();
  const s = { stft: 4, ltft: 8, fuelStatus: 1 };
  assert.equal(m.update(s, 0).level, 'open');
  assert.equal(m.update(s, 20000).level, 'open');
  s.fuelStatus = 2;
  assert.equal(m.update(s, 21000).level, 'watch');
  const amber = m.update(s, 26000);
  assert.equal(amber.level, 'amber'); assert.equal(amber.direction, 'Lean'); assert.equal(amber.total, 12);
  const rich = { stft: -6, ltft: -10, fuelStatus: 2 };
  assert.equal(m.update(rich, 27000).level, 'watch');
  const red = m.update(rich, 32000);
  assert.equal(red.level, 'red'); assert.equal(red.direction, 'Rich');
  assert.equal(m.update({ stft: 1, ltft: 2, fuelStatus: 2 }, 33000).level, 'ok');
  const f = V.createTrimMonitor();
  const cold = { stft: 6, ltft: 6, rpm: 900, coolant: 40 };
  assert.equal(f.update(cold, 0).level, 'open');
  const warm = { stft: 6, ltft: 6, rpm: 900, coolant: 80 };
  assert.equal(f.update(warm, 1000).level, 'open');
  assert.equal(f.update(warm, 10000).level, 'open');
  assert.equal(f.update(warm, 11000).level, 'watch');
  assert.equal(f.update(warm, 16000).level, 'amber');
  assert.equal(f.update({ stft: 6, ltft: 6, rpm: 400, coolant: 80 }, 17000).level, 'open');
});

test('v1.8.0: 0-60 auto-arms after 2 s stopped and interpolates the 96.56 km/h crossing', () => {
  assert.equal(V.crossTime(0, 90, 1000, 100, 95), 500);
  const z = V.createZeroSixty();
  z.push(0, 0); assert.equal(z.push(1000, 0).state, 'waiting');
  assert.equal(z.push(2000, 0).state, 'armed');
  z.push(3000, 0); // still waiting at the light: launch is anchored here
  z.push(4000, 20); z.push(6000, 50); z.push(8000, 70); z.push(10000, 90);
  const r = z.push(11000, 100);
  assert.equal(r.state, 'done');
  assert.equal(r.last.start, 3000);
  assert.ok(Math.abs(r.last.seconds - 7.656) < 1e-9, String(r.last.seconds));
  assert.ok(r.last.resolution > 0);
  const short = V.createZeroSixty();
  short.push(0, 0); short.push(1000, 0); short.push(2000, 50);
  assert.equal(short.push(3000, 110).last, null, 'not armed after only 1 s stopped');
  const rows = [[0, 0], [1000, 0], [2000, 0], [4000, 50], [6000, 70], [8000, 90], [9000, 100]].map(([t, v]) => ({ t, v: { '0D': v } }));
  const saved = V.zeroSixtyFromSession(rows, []);
  assert.equal(saved.source, '0D'); assert.equal(saved.runs.length, 1);
  assert.ok(Math.abs(saved.best.seconds - 6.656) < 1e-9);
  const gappy = [[0, 0], [1000, 0], [2000, 0], [3000, 30], [6000, 90], [7000, 100]].map(([t, v]) => ({ t, v: { '0D': v } }));
  assert.equal(V.zeroSixtyFromSession(gappy, []).runs.length, 0, 'a 3 s gap rejects the run');
});

test('v1.8.0: unplug reminder arms only after the engine has run', () => {
  const u = V.createUnplugReminder();
  assert.equal(u.update(0, null, 0), false);
  assert.equal(u.update(0, null, 60000), false, 'key-on engine-off never fires');
  assert.equal(u.update(null, 'NO DATA', 90000), false);
  u.update(800, null, 100000);
  assert.equal(u.update(0, null, 101000), false);
  assert.equal(u.update(0, null, 116000), false);
  assert.equal(u.update(0, null, 116001), true);
  assert.equal(u.update(750, null, 117000), false, 'clears when the engine runs again');
  u.update(null, 'NO DATA', 120000);
  assert.equal(u.update(null, 'UNABLE TO CONNECT', 136000), true);
  u.dismiss();
  assert.equal(u.update(0, null, 150000), false);
});

test('v1.8.0: slow PIDs every 5 s, default unchanged; vehicle label is copied at creation', () => {
  const s = V.createSlowScheduler(5000);
  const list = ['0C', '05'];
  assert.equal(s.filter(list, [], 0), list);
  assert.deepEqual(s.filter(list, ['05'], 0), ['0C', '05']);
  s.fill({ '05': 80 }, ['05']);
  assert.deepEqual(s.filter(list, ['05'], 4999), ['0C']);
  assert.deepEqual(s.fill({ '0C': 800 }, ['05']), { '0C': 800, '05': 80 });
  assert.deepEqual(s.filter(list, ['05'], 5000), ['0C', '05']);
  const p = { vehicleLabel: '2013 Lancer' };
  const m = V.stampVehicle({}, p);
  p.vehicleLabel = 'Other';
  assert.equal(m.vehicleLabel, '2013 Lancer');
  assert.deepEqual(V.stampVehicle({}, {}), {});
});

test('v1.8.0: page wiring and download URL lifetime', () => {
  const rd = f => fs.readFileSync(path.join(root, f), 'utf8');
  assert.match(rd('sw.js'), /js\/v180\.js/);
  const app = rd('js/app.js');
  assert.equal((app.match(/revokeObjectURL/g) || []).length, 1);
  assert.match(app, /revokeObjectURL\(url\); a\.remove\(\); \}, 60000\)/);
  assert.match(app, /navigator\.storage\.persist\(\)/);
  assert.ok(!/wedgeStop:\s*false/.test(app));
});

// ---------------- review fixes ----------------
test('v1.8.0 review: ATH0 is restored when the headered 0101 rejects', async () => {
  for (const why of ['TIMEOUT', 'CANCELLED']) {
    const sent = []; let h = false;
    const obd = { isCan: true, adapter: ELM.createAdapterState(), async cmd(c) {
      sent.push(c);
      if (c === 'ATH1') { h = true; return 'OK'; }
      if (c === 'ATH0') { h = false; return 'OK'; }
      if (h) throw new Error(why);
      return '41010007FF00\r410181070100';
    } };
    if (why === 'CANCELLED') await assert.rejects(V.readReadiness(obd), /CANCELLED/);
    else assert.ok(await V.readReadiness(obd));
    assert.equal(sent[sent.length - 1], 'ATH0');
    assert.equal(h, false); assert.equal(obd.adapter.dirty, false);
  }
  const reps = V.monitorReplies('7E80641018207E501');
  assert.deepEqual(reps, [{ ecu: '7E8', bytes: [0x82, 0x07, 0xE5, 0x01] }]);
  const dirty = { isCan: true, adapter: ELM.createAdapterState(), async cmd(c) { assert.equal(c, '0101'); return '41010007FF00\r410181070100'; } };
  ELM.markDirty(dirty.adapter, 'ATH1');
  await V.readReadiness(dirty);
});

test('v1.8.0 review: 0103 values 2 and 16 are closed loop; open loop never falls back', () => {
  const warm = { stft: 6, ltft: 6, rpm: 2000, coolant: 90 };
  for (const a of [2, 16]) assert.equal(V.createTrimMonitor().update(Object.assign({ fuelStatus: a }, warm), 0).closed, true);
  for (const a of [1, 4, 8]) {
    const m = V.createTrimMonitor();
    m.update(Object.assign({ fuelStatus: a }, warm), 0);
    const r = m.update(Object.assign({ fuelStatus: a }, warm), 30000);
    assert.equal(r.closed, false); assert.equal(r.level, 'open'); assert.equal(r.gate, '0103');
  }
});

test('v1.8.0 review: each O2 family has its own decoder', () => {
  const nb = V.decodeO2('15', [100, 0xFF]);
  assert.equal(nb[0].value, 0.5); assert.equal(nb[1].value, null);
  assert.equal(V.decodeO2('14', [100, 128])[1].value, 0);
  const cur = V.decodeO2('34', [0x80, 0x00, 0x81, 0x00]);
  assert.equal(cur[0].value, 1); assert.equal(cur[1].value, 1); assert.equal(cur[1].unit, 'mA');
  assert.equal(V.decodeO2('2B', [0x80, 0x00, 0x20, 0x00])[1].value, 1);
  const csv = V.snapshotCsv({ id: 'x', t: 1, vehicleLabel: 'a,"b"\nc', live: { samples: [{ t: 1, values: nb }] } });
  assert.ok(csv.includes('"a,""b""\nc"'));
  assert.ok(csv.includes(',N/A,%,'));
});

test('v1.8.0 review: Dec 25 trace stops at attempt 3 and write-first is tried first', async () => {
  const { variantStrategy } = require('../js/transport.js');
  const winner = 'fff1-s1500-nodiag-direct';
  const store = { 'obd.bleVariant': winner };
  const variantStore = { get: k => store[k] || null, set: (k, v) => { store[k] = v; } };
  const order = new BleTransport({ variantStore })._variantOrder();
  assert.equal(order[0].id, winner);
  assert.deepEqual(order.slice(0, 3).map(variantStrategy), ['notify:fff1', 'notify:ffea', 'write-first']);
  assert.equal(new Set(order.map(v => v.id)).size, 10);
  const times = [122, 18, 24, 15];
  const hist = times.map((ms, i) => ({ n: i + 1, variant: order[i].id, strategy: variantStrategy(order[i]), connectMs: ms, firstOpHang: true }));
  assert.equal(detectWedged(hist.slice(0, 2)), false);
  assert.equal(detectWedged(hist.slice(0, 3)), true);
  const same = [1, 2, 3].map(n => ({ n, variant: 'v' + n, strategy: 'notify:fff1', connectMs: 10, firstOpHang: true }));
  assert.equal(detectWedged(same), false, 'different ids on the same channel are not diverse');
  const { fake, t } = ble({ wedgeFn: () => true }, { variantStore });
  connectTimes(fake, i => times[i - 1] || 10);
  await assert.rejects(t.connect(), e => e.wedged && e.attempts.length === 3);
  assert.equal(t.attempts[2].strategy, 'write-first');
  assert.equal(store['obd.bleVariant'], winner);
  const wf = order[2].id;
  const o2 = new BleTransport({ variantStore: { get: () => wf, set() {} } })._variantOrder();
  assert.equal(o2[0].id, wf);
  assert.equal(new Set(o2.slice(0, 3).map(variantStrategy)).size, 3);
});

test('v1.8.0 review: import uses one transaction per session and skips existing snapshots', async () => {
  const { S, idb } = freshStore();
  await S.putSnapshot({ id: 'snap-1', t: 1, vin: 'keep' });
  const conn = [...idb.dbs.get('obdscanner').conns][0];
  const calls = []; const orig = conn.transaction.bind(conn);
  conn.transaction = (names, mode) => { calls.push([].concat(names).sort().join('+')); return orig(names, mode); };
  const res = await S.importBackup({ schemaVersion: 1, sessions: [{ meta: meta('s-a'), rows: [{ t: 1, v: {} }], gps: [{ t: 1 }] }], snapshots: [{ id: 'snap-1', t: 1, vin: 'new' }, { id: 'snap-2', t: 2 }] });
  assert.equal(calls[0], 'gps+rows+sessions');
  assert.equal(res.snapshotsSkipped, 1); assert.equal(res.snapshotsImported, 1);
  assert.equal((await S.listSnapshots()).find(s => s.id === 'snap-1').vin, 'keep');
});

test('v1.8.0 review: a 010C timeout also advances the unplug timer', () => {
  const u = V.createUnplugReminder();
  u.update(800, null, 0);
  assert.equal(u.update(null, 'TIMEOUT', 1000), false);
  assert.equal(u.update(null, 'TIMEOUT', 17000), true);
});

test('v1.8.0 final: an unconfirmed ATH0 is resent before the next read', async () => {
  for (const bad of ['TIMEOUT', 'CANCELLED', '7E80641010007E500']) {
    const sent = []; let h = false, failNext = true;
    const session = { async send(c) {
      sent.push(c);
      if (c === 'ATH1') { h = true; return 'OK'; }
      if (c === 'ATH0') {
        if (failNext) { failNext = false; if (bad.startsWith('7E8')) return bad; throw new Error(bad); }
        h = false; return 'OK';
      }
      if (c === '0101') return h ? '7E906410100000000\r7E80641018107E500' : '410100000000\r41018107E500';
      return '4300';
    } };
    const obd = new Obd(session); obd.isCan = true;
    if (bad === 'CANCELLED') await assert.rejects(V.readReadiness(obd), /CANCELLED/); else await V.readReadiness(obd);
    assert.equal(obd.headersPending, true);
    sent.length = 0;
    await obd.readDtcs();
    assert.deepEqual(sent, ['ATH0', '03', '07', '0A']);
    assert.equal(h, false); assert.equal(obd.headersPending, false);
  }
  const stuck = new Obd({ async send(c) { if (c === 'ATH0') return '?'; throw new Error('read ran with headers on'); } });
  stuck.headersPending = true;
  await assert.rejects(stuck.cmd('03'), /Could not turn adapter headers off/);
});
