/* v1.7.9: record-all walks every supported standard PID without dropping the on-screen profile. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const PIDS = require('../js/pids.js');

test('v1.7.9: recordSet is every supported library PID, plus a profile extra, and skips N/S experimental', () => {
  const supported = ['04', '05', '0C', '0D', '10'];
  const all = PIDS.recordSet(['0C', 'MCVT'], supported, {});
  assert.deepEqual(all, ['04', '05', '0C', '0D', '10', 'MCVT']);
  const dropped = PIDS.recordSet(['MCVT'], supported, { MCVT: true });
  assert.deepEqual(dropped, ['04', '05', '0C', '0D', '10']);
  assert.ok(!PIDS.recordSet(['0C'], ['0C'], {}).includes('MCVT'));
});

test('v1.7.9: recordBatch keeps the profile every sample and wraps through the rest', () => {
  const all = ['0C', '0D', '05', '04', '11', '42', '10', '0B'];
  const pri = ['0C', '0D'];
  const a = PIDS.recordBatch(all, pri, 0, 2);
  assert.deepEqual(a.pids, ['0C', '0D', '05', '04']);
  assert.equal(a.next, 2);
  assert.equal(a.total, 8);
  const b = PIDS.recordBatch(all, pri, a.next, 2);
  assert.deepEqual(b.pids, ['0C', '0D', '11', '42']);
  const c = PIDS.recordBatch(all, pri, 5, 2);
  assert.deepEqual(c.pids, ['0C', '0D', '0B', '05']);
  assert.equal(c.next, 1);
  const full = PIDS.recordBatch(all, pri, 0, 99);
  assert.deepEqual(full.pids, all);
  assert.equal(PIDS.recordBatch(['0C'], ['0C'], 3, 6).next, 0);
});
