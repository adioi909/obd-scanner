/* v1.7.7: drive playback timing — gauge hold, GPS interpolation, tap-to-seek, speed walls. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Drive = require('../js/drive.js');

test('v1.7.7: gauge sample is the last row at or before the playhead', () => {
  const rows = [{ t: 1000, v: { '0C': 1 } }, { t: 2000, v: { '0C': 2 } }, { t: 3000, v: { '0C': 3 } }];
  assert.equal(Drive.rowAt(rows, 500).v['0C'], 1);
  assert.equal(Drive.rowAt(rows, 2000).v['0C'], 2);
  assert.equal(Drive.rowAt(rows, 2500).v['0C'], 2);
  assert.equal(Drive.rowAt(rows, 9000).v['0C'], 3);
  assert.equal(Drive.rowAt([], 0), null);
});

test('v1.7.7: GPS position is interpolated, and the playhead stops at the ends', () => {
  const fixes = [{ t: 0, lat: 29, lng: -97, spd: 0 }, { t: 1000, lat: 30, lng: -96, spd: 10 }];
  const mid = Drive.fixAt(fixes, 500);
  assert.ok(Math.abs(mid.lat - 29.5) < 1e-9 && Math.abs(mid.lng - (-96.5)) < 1e-9);
  assert.equal(Drive.fixAt(fixes, -10).lat, 29);
  assert.equal(Drive.fixAt(fixes, 5000).lat, 30);
  const end = Drive.advance(900, 500, 4, 1, 0, 1000);
  assert.equal(end.t, 1000);
  assert.equal(end.edge, 'end');
  const start = Drive.advance(100, 500, 2, -1, 0, 1000);
  assert.equal(start.t, 0);
  assert.equal(start.edge, 'start');
  assert.equal(Drive.advance(100, 10, 2, 1, 0, 1000).t, 120);
});

test('v1.7.7: speed steps go 1, 2, 3, 4, 8, 16 and stay at 16', () => {
  assert.deepEqual(Drive.SPEEDS, [1, 2, 3, 4, 8, 16]);
  let s = 1;
  const seen = [s];
  while (s < 16) { s = Drive.nextSpeed(s); seen.push(s); }
  assert.deepEqual(seen, [1, 2, 3, 4, 8, 16]);
  assert.equal(Drive.nextSpeed(16), 16);
});

test('v1.7.7: a map tap seeks the nearest fix only when it is close to the route', () => {
  const fixes = [{ t: 10, lat: 29.88, lng: -97.94 }, { t: 20, lat: 29.89, lng: -97.94 }];
  const hit = Drive.tapSeek(fixes, 29.88, -97.94, 16);
  assert.equal(hit.t, 10);
  const miss = Drive.tapSeek(fixes, 30.2, -97.94, 16);
  assert.equal(miss, null);
  assert.equal(Drive.haversine(fixes[0], fixes[0]), 0);
});

test('v1.7.7: the demo route moves and comes back around the loop', () => {
  const a = Drive.demoFix(0);
  const b = Drive.demoFix(40000);
  assert.ok(Drive.haversine(a, b) > 200, 'east side is not the start');
  assert.equal(a.head, 90);
  assert.equal(b.head, 0);
  const lap = Drive.demoFix(160000);
  assert.ok(Drive.haversine(a, lap) < 1);
});
