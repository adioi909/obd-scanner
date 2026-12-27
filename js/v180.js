/* v1.8.0 helpers: readiness, diagnostic snapshot, live metrics, unplug reminder, slow PIDs. Pure logic, no DOM. */
(function (root) {
  'use strict';
  var isNode = typeof module !== 'undefined' && module.exports;
  var ELM = isNode ? require('./elm.js') : root.ELM;
  var PIDS = isNode ? require('./pids.js') : root.PIDS;
  var DTC = isNode ? require('./dtc.js') : root.DTC;

  // ---------------- Readiness (0101) ----------------
  var COMMON = ['Misfire', 'Fuel system', 'Components'];
  var SPARK = ['Catalyst', 'Heated catalyst', 'Evaporative system', 'Secondary air system', 'A/C refrigerant / GPF', 'Oxygen sensor', 'Oxygen sensor heater', 'EGR / VVT system'];
  var DIESEL = ['NMHC catalyst', 'NOx / SCR aftertreatment', null, 'Boost pressure', null, 'Exhaust gas sensor', 'PM filter', 'EGR / VVT system'];

  function monitor(name, supported, incomplete) {
    return { name: name, supported: supported, status: !supported ? 'unsupported' : (incomplete ? 'notready' : 'ready') };
  }
  function decodeReadiness(bytes) {
    if (!bytes || bytes.length < 4) return null;
    var A = bytes[0], B = bytes[1], C = bytes[2], D = bytes[3];
    var diesel = (B & 0x08) !== 0;
    var list = COMMON.map(function (n, i) { return monitor(n, !!(B & (1 << i)), !!(B & (0x10 << i))); });
    (diesel ? DIESEL : SPARK).forEach(function (n, i) {
      if (!n) return;
      list.push(monitor(n, !!(C & (1 << i)), !!(D & (1 << i))));
    });
    return { mil: (A & 0x80) !== 0, dtcCount: A & 0x7f, ignition: diesel ? 'diesel' : 'spark', monitors: list, bytes: [A, B, C, D] };
  }

  /** Every 41 01 reply in a raw response, with its ECU id when headers are on. */
  function monitorReplies(raw) {
    var out = [];
    ELM.cleanLines(raw, '0101').forEach(function (line) {
      var c = line.replace(/\s+/g, '');
      // Headers on: CAN id, then the ISO-TP PCI length byte (06), then 41 01 A B C D.
      var m = /^(7E[89A-F])06(4101[0-9A-F]{8})/.exec(c) || /^(18DAF1[0-9A-F]{2})06(4101[0-9A-F]{8})/.exec(c);
      if (m) { out.push({ ecu: m[1], bytes: ELM.hexToBytes(m[2]).slice(2, 6) }); return; }
      var n = /^4101([0-9A-F]{8})/.exec(c);
      if (n) out.push({ ecu: null, bytes: ELM.hexToBytes(n[1]) });
    });
    return out;
  }
  function supportedCount(b) {
    var r = decodeReadiness(b), n = 0;
    if (r) r.monitors.forEach(function (x) { if (x.supported) n++; });
    return n;
  }
  /** Prefer engine ECU 7E8 (or 18DAF110). Without ids, take the reply that reports the most monitors. */
  function pickMonitorReply(replies) {
    if (!replies || !replies.length) return null;
    var eng = replies.filter(function (r) { return r.ecu === '7E8' || r.ecu === '18DAF110'; })[0];
    if (eng) return eng;
    var best = replies[0];
    replies.forEach(function (r) { if (supportedCount(r.bytes) > supportedCount(best.bytes)) best = r; });
    return best;
  }

  async function readReadiness(obd) {
    var raw;
    try { raw = await obd.cmd('0101', 3000); } catch (e) { if (e.message === 'CANCELLED' || e.fatal) throw e; return null; }
    var replies = monitorReplies(raw);
    if (replies.length > 1 && !replies.some(function (r) { return r.ecu; }) && obd.isCan && !obd.adapter.dirty) {
      // Headers are off, so the ids are hidden. Look once with headers on, then always turn them back off.
      var abort = null;
      try {
        await obd.cmd('ATH1', 2000);
        var withIds = monitorReplies(await obd.cmd('0101', 3000));
        if (withIds.some(function (r) { return r.ecu; })) replies = withIds;
      } catch (e) {
        if (e.message === 'CANCELLED' || e.fatal) abort = e;
      } finally {
        var restored = false;
        if (!(abort && abort.fatal)) {
          try { restored = ELM.cleanLines(await obd.cmd('ATH0', 2000), 'ATH0').indexOf('OK') >= 0; }
          catch (e2) { if (e2.message === 'CANCELLED' || e2.fatal) abort = abort || e2; }
        }
        if (!restored) { obd.headersPending = true; ELM.markDirty(obd.adapter, 'ATH1'); }
      }
      if (abort) throw abort;
    }
    var pick = pickMonitorReply(replies);
    if (!pick) return null;
    var r = decodeReadiness(pick.bytes);
    r.ecu = pick.ecu || (replies.length > 1 ? 'unknown' : null);
    r.replies = replies.length;
    return r;
  }

  // ---------------- O2 / lambda ----------------
  function hex(n) { return ELM.toHex(n); }
  function o2Pids(supported) {
    var all = [];
    for (var i = 0x14; i <= 0x1B; i++) all.push(hex(i));
    for (var j = 0x24; j <= 0x2B; j++) all.push(hex(j));
    for (var k = 0x34; k <= 0x3B; k++) all.push(hex(k));
    return all.filter(function (p) { return (supported || []).indexOf(p) >= 0; });
  }
  function r3(v) { return Math.round(v * 1000) / 1000; }
  function decodeO2(pid, b) {
    var n = parseInt(pid, 16);
    if (!b || !b.length) return [];
    if (n >= 0x14 && n <= 0x1B) {
      var d = PIDS.get(pid);
      var out = [{ key: pid, name: d ? d.name : 'O2 ' + pid, value: r3(b[0] / 200), unit: 'V' }];
      if (b.length > 1) out.push({ key: pid + '.trim', name: (d ? d.short : 'O2 ' + pid) + ' fuel trim', value: b[1] === 0xFF ? null : r3((b[1] - 128) * 100 / 128), unit: '%' });
      return out;
    }
    if (b.length < 4) return [];
    var ab = b[0] * 256 + b[1], cd = b[2] * 256 + b[3];
    if (n >= 0x24 && n <= 0x2B) {
      var s = n - 0x23;
      return [{ key: pid + '.lambda', name: 'O2 sensor ' + s + ' lambda', value: r3(ab / 32768), unit: 'λ' },
        { key: pid + '.volts', name: 'O2 sensor ' + s + ' voltage', value: r3(cd / 8192), unit: 'V' }];
    }
    if (n >= 0x34 && n <= 0x3B) {
      var t = n - 0x33;
      return [{ key: pid + '.lambda', name: 'O2 sensor ' + t + ' lambda (current type)', value: r3(ab / 32768), unit: 'λ' },
        { key: pid + '.ma', name: 'O2 sensor ' + t + ' current', value: r3(cd / 256 - 128), unit: 'mA' }];
    }
    return [];
  }
  function o2Len(pid) { var n = parseInt(pid, 16); return n >= 0x14 && n <= 0x1B ? 2 : 4; }

  async function readRaw(obd, pid, len, timeout) {
    var cmd = '01' + pid, r;
    try { r = await obd.cmd(cmd, timeout || 2000); }
    catch (e) { if (e.message === 'CANCELLED' || e.fatal) throw e; return { bytes: null, error: e.message }; }
    var err = ELM.detectError(r, cmd);
    if (err) return { bytes: null, error: err };
    var parsed = ELM.parsePidResponse(r, 1, function (k) { return k === pid ? len : PIDS.length(k); }, cmd);
    return parsed[pid] ? { bytes: parsed[pid], error: null } : { bytes: null, error: 'NO DECODE' };
  }

  // ---------------- Diagnostic snapshot ----------------
  var CONTEXT = ['0C', '05', '06', '07', '42'];
  async function takeSnapshot(obd, opts) {
    opts = opts || {};
    var say = opts.onProgress || function () {};
    if (obd.adapter && obd.adapter.dirty) await obd.resync();
    if (obd.restoreDefaultHeader) await obd.restoreDefaultHeader();
    var supported = obd.supported || opts.supported || await obd.readSupported();
    var now = opts.now || Date.now();
    var snap = { id: 'snap-' + now, t: now, appVersion: opts.appVersion || null, vin: opts.vin || null, vehicleLabel: opts.vehicleLabel || null,
      adapter: opts.adapter || null, codes: null, readiness: null, freezeFrame: null, live: { pids: [], samples: [] } };
    say('Reading readiness…');
    snap.readiness = await readReadiness(obd);
    say('Reading stored, pending and permanent codes…');
    var codes = await obd.readDtcs();
    snap.codes = {};
    ['stored', 'pending', 'permanent'].forEach(function (k) {
      var c = codes[k] || { codes: [] };
      snap.codes[k] = { codes: c.codes.map(function (x) { return { code: x, description: DTC.describe(x) || '' }; }), error: c.error || null };
    });
    say('Checking freeze frame…');
    try { snap.freezeFrame = await obd.readFreezeFrame(); }
    catch (e) { if (e.message === 'CANCELLED' || e.fatal) throw e; snap.freezeFrame = { dtc: null, values: {}, error: e.message }; }
    var o2 = o2Pids(supported);
    var ctx = CONTEXT.filter(function (p) { return supported.indexOf(p) >= 0; });
    snap.live.pids = o2.concat(ctx);
    var rounds = opts.rounds || 3;
    for (var i = 0; i < rounds; i++) {
      say('Sampling O2 / lambda (' + (i + 1) + '/' + rounds + ')…');
      var sample = { t: Date.now(), values: [] };
      for (var j = 0; j < o2.length; j++) {
        var got = await readRaw(obd, o2[j], o2Len(o2[j]));
        decodeO2(o2[j], got.bytes).forEach(function (v) { v.pid = o2[j]; sample.values.push(v); });
      }
      if (ctx.length) {
        var vals = await obd.queryPids(ctx);
        ctx.forEach(function (p) {
          if (vals[p] == null) return;
          var d = PIDS.get(p);
          sample.values.push({ key: p, pid: p, name: d.name, value: vals[p], unit: d.unit });
        });
      }
      snap.live.samples.push(sample);
    }
    return snap;
  }

  function snapshotHasData(s) {
    if (s.readiness || (s.freezeFrame && s.freezeFrame.dtc)) return true;
    if (['stored', 'pending', 'permanent'].some(function (k) { return s.codes && s.codes[k] && s.codes[k].codes.length; })) return true;
    return s.live.samples.some(function (x) { return x.values.length; });
  }
  function csvCell(v) {
    var s = v == null ? '' : String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  var STATUS_TEXT = { ready: 'Ready', notready: 'Not ready', unsupported: 'Not supported' };
  /** One flat table: every row has the same columns. */
  function snapshotCsv(s) {
    var rows = [['section', 'item', 'code', 'value', 'unit', 'timestamp']];
    var iso = function (t) { return t ? new Date(t).toISOString() : ''; };
    var at = iso(s.t);
    function add(sec, item, code, value, unit, t) { rows.push([sec, item, code || '', value == null ? '' : value, unit || '', t || at]); }
    add('info', 'Snapshot id', '', s.id);
    add('info', 'VIN', '', s.vin || '');
    add('info', 'Vehicle', '', s.vehicleLabel || '');
    add('info', 'App version', '', s.appVersion || '');
    ['stored', 'pending', 'permanent'].forEach(function (k) {
      var c = s.codes && s.codes[k];
      if (!c) return;
      if (c.error) add('codes_' + k, 'Not available', '', c.error);
      else if (!c.codes.length) add('codes_' + k, 'None', '', '');
      else c.codes.forEach(function (x) { add('codes_' + k, x.description || x.code, x.code, 'present'); });
    });
    if (s.readiness) {
      add('readiness', 'MIL', '0101', s.readiness.mil ? 'ON' : 'OFF');
      add('readiness', 'DTC count', '0101', s.readiness.dtcCount);
      add('readiness', 'Ignition', '0101', s.readiness.ignition);
      s.readiness.monitors.forEach(function (m) { add('readiness', m.name, '0101', STATUS_TEXT[m.status]); });
    }
    var ff = s.freezeFrame;
    if (ff && ff.dtc) {
      add('freeze_frame', 'Freeze frame DTC', ff.dtc, DTC.describe(ff.dtc) || '');
      Object.keys(ff.values || {}).forEach(function (p) {
        var d = PIDS.get(p);
        add('freeze_frame', d ? d.name : p, '02' + p, ff.values[p], d ? d.unit : '');
      });
    } else add('freeze_frame', 'Freeze frame DTC', '0202', ff && ff.error ? ff.error : 'None');
    ((s.live && s.live.samples) || []).forEach(function (smp) {
      (smp.values || []).forEach(function (v) { add('live', v.name, '01' + (v.pid || v.key), v.value == null ? 'N/A' : v.value, v.unit, iso(smp.t)); });
    });
    return '\uFEFF' + rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n') + '\r\n';
  }

  // ---------------- Est. MPG ----------------
  function mpgFromMaf(vss, maf) {
    if (!(vss > 0) || !(maf > 0)) return null;
    return (7.101 * vss) / maf;
  }
  function mpgFromFuelRate(vss, lph) {
    if (!(vss > 0) || !(lph > 0)) return null;
    return (2.352 * vss) / lph;
  }
  function estimateMpg(v) {
    if (!v || v['0D'] == null) return { value: null, source: null };
    if (v['5E'] != null) return { value: mpgFromFuelRate(v['0D'], v['5E']), source: '5E' };
    if (v['10'] != null) return { value: mpgFromMaf(v['0D'], v['10']), source: '10' };
    return { value: null, source: null };
  }
  /** Time-based exponential smoothing. A null input clears it so idle shows — at once. */
  function createSmoother(tauMs) {
    var tau = tauMs || 3000, y = null, last = 0;
    return {
      push: function (x, t) {
        if (x == null || !isFinite(x)) { y = null; return null; }
        if (y == null) y = x;
        else { var a = 1 - Math.exp(-Math.max(0, t - last) / tau); y = y + a * (x - y); }
        last = t;
        return y;
      },
      reset: function () { y = null; }
    };
  }

  // ---------------- Fuel-trim drift ----------------
  function createTrimMonitor(opts) {
    opts = opts || {};
    var holdMs = opts.holdMs != null ? opts.holdMs : 5000;
    var warmMs = opts.warmMs != null ? opts.warmMs : 10000;
    var warmSince = null, overSince = null, overSign = 0, redSince = null;
    return {
      update: function (s, t) {
        var closed = false, gate;
        if (s.fuelStatus != null) { closed = s.fuelStatus === 2 || s.fuelStatus === 16; gate = '0103'; warmSince = null; }
        else {
          gate = 'fallback';
          if (s.rpm > 500 && s.coolant >= 70) { if (warmSince == null) warmSince = t; closed = t - warmSince >= warmMs; }
          else warmSince = null;
        }
        if (s.stft == null || s.ltft == null) { overSince = redSince = null; return { level: 'none', total: null, closed: closed, gate: gate }; }
        var total = Math.round((s.stft + s.ltft) * 10) / 10;
        var mag = Math.abs(total), sign = total < 0 ? -1 : 1;
        var out = { level: 'ok', total: total, closed: closed, gate: gate, direction: total > 0 ? 'Lean' : total < 0 ? 'Rich' : '' };
        if (!closed) { overSince = redSince = null; out.level = 'open'; return out; }
        if (mag < 10) { overSince = redSince = null; return out; }
        if (overSince == null || overSign !== sign) { overSince = t; overSign = sign; redSince = null; }
        if (mag >= 15) { if (redSince == null) redSince = t; } else redSince = null;
        if (t - overSince >= holdMs) out.level = (redSince != null && t - redSince >= holdMs) ? 'red' : 'amber';
        else out.level = 'watch';
        return out;
      },
      reset: function () { warmSince = overSince = redSince = null; }
    };
  }

  // ---------------- 0-60 mph ----------------
  var TARGET_KMH = 96.56;
  function crossTime(t0, v0, t1, v1, target) {
    if (v1 === v0) return t1;
    return t0 + (t1 - t0) * ((target - v0) / (v1 - v0));
  }
  function createZeroSixty(opts) {
    opts = opts || {};
    var armMs = opts.armMs != null ? opts.armMs : 2000, maxMs = opts.maxMs || 60000, gapMs = opts.gapMs || 2500;
    var st = 'idle', zeroSince = null, prev = null, start = 0, periods = [], last = null, runs = [];
    function median(a) { if (!a.length) return null; var b = a.slice().sort(function (x, y) { return x - y; }); return b[Math.floor(b.length / 2)]; }
    function push(t, v) {
      if (v == null || !isFinite(v)) return status(t);
      if (prev && t <= prev.t) return status(t);
      if (prev && t - prev.t > gapMs) {
        // A long gap hides what happened: drop the run and start the stop timer over.
        if (st === 'running' || st === 'armed' || st === 'waiting') st = last ? 'done' : 'idle';
        zeroSince = null;
      }
      if (v <= 0) {
        if (zeroSince == null) zeroSince = t;
        st = t - zeroSince >= armMs ? 'armed' : 'waiting';
      } else {
        if (st === 'armed' && prev) { st = 'running'; start = prev.t; periods = []; }
        else if (st === 'waiting') st = 'idle';
        zeroSince = null;
        if (st === 'running') {
          periods.push(t - prev.t);
          if (t - start > maxMs) st = 'idle';
          else if (v >= TARGET_KMH) {
            var end = crossTime(prev.t, prev.v, t, v, TARGET_KMH);
            last = { seconds: (end - start) / 1000, resolution: median(periods) / 1000, start: start, end: end };
            runs.push(last);
            st = 'done';
          }
        }
      }
      prev = { t: t, v: v };
      return status(t);
    }
    function status(t) { return { state: st, elapsed: st === 'running' ? (t - start) / 1000 : null, last: last, runs: runs }; }
    function interrupt() { st = last ? 'done' : 'idle'; zeroSince = null; prev = null; }
    return { push: push, status: status, interrupt: interrupt };
  }
  function zeroSixtyFromSession(rows, gps) {
    var pts = [], source = '0D';
    (rows || []).forEach(function (r) { if (r.v && r.v['0D'] != null) pts.push([r.t, r.v['0D']]); });
    if (!pts.length && gps && gps.length) {
      source = 'gps';
      gps.forEach(function (g) { if (g.spd != null && g.spd >= 0) pts.push([g.t, g.spd * 3.6 < 1 ? 0 : g.spd * 3.6]); });
    }
    var z = createZeroSixty();
    pts.forEach(function (p) { z.push(p[0], p[1]); });
    var runs = z.status(0).runs;
    var best = runs.reduce(function (a, b) { return !a || b.seconds < a.seconds ? b : a; }, null);
    return { source: pts.length ? source : null, runs: runs, best: best };
  }

  // ---------------- Unplug reminder ----------------
  function isEcuOffline(err) { return !!err && /NO DATA|UNABLE TO CONNECT|CAN ERROR|BUS ERROR|BUS INIT|TIMEOUT/i.test(String(err)); }
  function createUnplugReminder(opts) {
    var limit = (opts && opts.limitMs) || 15000;
    var armed = false, offSince = null, shown = false, dismissed = false;
    return {
      /** rpm: number, or null with err describing the 010C failure. Returns true when the reminder should show. */
      update: function (rpm, err, t) {
        if (rpm != null && rpm > 300) armed = true;
        if (!armed) return false;
        var off = rpm === 0 || (rpm == null && isEcuOffline(err));
        if (rpm != null && rpm > 0) { offSince = null; shown = false; return false; }
        if (!off) return shown && !dismissed;
        if (offSince == null) offSince = t;
        if (t - offSince > limit) shown = true;
        return shown && !dismissed;
      },
      dismiss: function () { dismissed = true; },
      pause: function () { offSince = null; shown = false; },
      armed: function () { return armed; },
      dismissed: function () { return dismissed; }
    };
  }

  // ---------------- Slow PIDs ----------------
  function createSlowScheduler(everyMs) {
    var every = everyMs || 5000, lastRead = {}, held = {};
    return {
      filter: function (pids, slow, t) {
        if (!slow || !slow.length) return pids;
        return pids.filter(function (p) {
          if (slow.indexOf(p) < 0) return true;
          if (lastRead[p] == null || t - lastRead[p] >= every) { lastRead[p] = t; return true; }
          return false;
        });
      },
      fill: function (vals, slow) {
        if (!slow || !slow.length) return vals;
        var out = Object.assign({}, vals);
        slow.forEach(function (p) {
          if (vals[p] != null) held[p] = vals[p];
          else if (held[p] != null) out[p] = held[p];
        });
        return out;
      },
      reset: function () { lastRead = {}; held = {}; }
    };
  }

  function stampVehicle(meta, profile) {
    var label = profile && profile.vehicleLabel ? String(profile.vehicleLabel).trim() : '';
    if (label) meta.vehicleLabel = label;
    return meta;
  }

  var api = { decodeReadiness: decodeReadiness, monitorReplies: monitorReplies, pickMonitorReply: pickMonitorReply, readReadiness: readReadiness, STATUS_TEXT: STATUS_TEXT,
    o2Pids: o2Pids, decodeO2: decodeO2, readRaw: readRaw, takeSnapshot: takeSnapshot, snapshotHasData: snapshotHasData, snapshotCsv: snapshotCsv,
    mpgFromMaf: mpgFromMaf, mpgFromFuelRate: mpgFromFuelRate, estimateMpg: estimateMpg, createSmoother: createSmoother,
    createTrimMonitor: createTrimMonitor, TARGET_KMH: TARGET_KMH, crossTime: crossTime, createZeroSixty: createZeroSixty, zeroSixtyFromSession: zeroSixtyFromSession,
    isEcuOffline: isEcuOffline, createUnplugReminder: createUnplugReminder, createSlowScheduler: createSlowScheduler, stampVehicle: stampVehicle };
  if (isNode) module.exports = api; else root.V180 = api;
})(this);
