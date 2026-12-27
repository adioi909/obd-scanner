/* v1.8.2 tests: confirmed disconnect and longer pause between connect attempts. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { BleTransport, formatAttemptSummary } = require('../js/transport.js');
const { createFakeGattDongle } = require('./fake-gatt.js');

const FAST = { postConnectDelay: 0, postSubscribeDelay: 0, subscribeRetryDelay: 5, reconnectWait: 5, notifyTimeout: 30, writeTimeout: 30, opTimeout: 30, descTimeout: 30, gattTimeout: 400, writeFirstDelay: 1 };

function ble(fakeOpts, tOpts) {
  const fake = createFakeGattDongle(fakeOpts);
  const logs = [];
  const t = new BleTransport(Object.assign({ log: (k, m) => logs.push(k + ': ' + m) }, FAST, tOpts));
  t.device = fake.device; t.name = fake.device.name;
  return { fake, t, logs };
}

/** Replace the device's disconnect event delivery. delay null means the event never arrives. */
function controlEvents(fake, delay) {
  const listeners = [], events = [];
  fake.device.addEventListener = (ev, fn) => { if (ev === 'gattserverdisconnected') listeners.push(fn); };
  const g = fake.device.gatt, disc = g.disconnect.bind(g), conn = g.connect.bind(g);
  g.disconnect = () => {
    const was = g.connected;
    disc();
    if (!was) return;
    events.push({ type: 'disconnect', at: Date.now() });
    if (delay != null) setTimeout(() => { events.push({ type: 'event', at: Date.now() }); listeners.forEach(fn => fn()); }, delay);
  };
  g.connect = () => { events.push({ type: 'connect', at: Date.now() }); return conn(); };
  return events;
}

test('v1.8.2: waits for the disconnect event, then pauses, before the next connect', async () => {
  const { fake, t, logs } = ble({ wedgeFirstConnects: 1 }, { disconnectWait: 2000, reconnectWait: 60 });
  const events = controlEvents(fake, 120);
  assert.equal(await t.connect(), true);
  assert.deepEqual(events.map(e => e.type), ['connect', 'disconnect', 'event', 'connect']);
  assert.ok(events[3].at - events[2].at >= 55, 'pause follows the event');
  assert.ok(logs.some(l => /Attempt 2\/10: disconnect event arrived after \d+ms/.test(l)));
  assert.ok(logs.some(l => /Attempt 2\/10: pausing 60ms before reconnecting/.test(l)));
  assert.equal(t.attempts[0].disconnect.arrived, true);
  assert.equal(t.attempts[0].pauseMs, 60);
});

test('v1.8.2: proceeds after the cap when the disconnect event never arrives', async () => {
  const { fake, t, logs } = ble({ wedgeFirstConnects: 1 }, { disconnectWait: 80, reconnectWait: 30 });
  const events = controlEvents(fake, null);
  assert.equal(await t.connect(), true);
  assert.deepEqual(events.map(e => e.type), ['connect', 'disconnect', 'connect']);
  assert.ok(events[2].at - events[1].at >= 105, 'cap plus pause elapsed');
  assert.ok(logs.some(l => /Attempt 2\/10: no disconnect event; wait hit its 80ms cap/.test(l)));
  assert.ok(logs.some(l => /Attempt 2\/10: pausing 30ms/.test(l)));
  assert.equal(t.attempts[0].disconnect.arrived, false);
  assert.match(formatAttemptSummary(t.attempts), /disconnect cap \d+ms \| pause 30ms/);
});

test('v1.8.2: a disconnect that already happened during the attempt is not waited for again', async () => {
  const { fake, t } = ble({});
  t._watchDisconnect();
  await fake.device.gatt.connect();
  fake.device.gatt.disconnect();
  await new Promise(r => setTimeout(r, 10));
  t.opts.disconnectWait = 2000;
  const r = await t._disconnectAndConfirm();
  assert.equal(r.arrived, true);
  assert.ok(r.ms < 500);
});

test('v1.8.2: Cancel aborts the disconnect wait', async () => {
  const { fake, t } = ble({ wedgeFn: () => true }, { disconnectWait: 5000 });
  const events = controlEvents(fake, null);
  const t0 = Date.now();
  const p = t.connect();
  const iv = setInterval(() => { if (events.some(e => e.type === 'disconnect')) { clearInterval(iv); t.cancel(); } }, 5);
  await assert.rejects(p, e => e.cancelled === true);
  assert.ok(Date.now() - t0 < 2000);
  assert.equal(fake.stats.connects, 1);
});

test('v1.8.2: all 10 attempts still run and every gap is logged', async () => {
  const { fake, t, logs } = ble({ wedgeFn: () => true });
  let err;
  await assert.rejects(t.connect(), e => { err = e; return e.fatal && /after 10 attempts/.test(e.message); });
  assert.equal(fake.stats.connects, 10);
  assert.equal(err.attempts.length, 10);
  assert.equal(new Set(err.attempts.map(a => a.variant)).size, 10);
  assert.equal(logs.filter(l => /disconnect event arrived/.test(l)).length, 9);
  assert.equal(logs.filter(l => /pausing 5ms before reconnecting/.test(l)).length, 9);
  const lines = formatAttemptSummary(err.attempts).split('\n');
  assert.equal(lines.length, 10);
  assert.ok(lines.slice(0, 9).every(l => /disconnect event \d+ms \| pause 5ms/.test(l)));
  assert.ok(!/disconnect/.test(lines[9]));
});

test('v1.8.2: does not stop early after 3 hangs', async () => {
  const { fake, t } = ble({ wedgeFirstConnects: 3 });
  assert.equal(await t.connect(), true);
  assert.equal(fake.stats.connects, 4);
  assert.ok(t.attempts.slice(0, 3).every(a => a.firstOpHang));
  assert.equal(t.attempts[3].ok, true);
});

test('v1.8.2: default pauses are longer than 3 s and the budget fits all 10 attempts', () => {
  const t = new BleTransport({});
  let pauses = 0;
  for (let n = 1; n < 10; n++) { assert.ok(t._waitFor(n) > 3000); pauses += t._waitFor(n); }
  assert.equal(pauses, 51000);
  // Worst case: every disconnect wait hits the 3 s cap and every attempt takes about 10 s.
  const src = require('fs').readFileSync(require('path').join(__dirname, '../js/transport.js'), 'utf8');
  const budget = Number(/_opt\('totalBudget', (\d+)\)/.exec(src)[1]);
  const cap = Number(/var DISCONNECT_WAIT = (\d+);/.exec(src)[1]);
  assert.equal(cap, 3000);
  assert.ok(budget > pauses + 9 * cap + 10 * 10000);
});
