/* Persistence: settings + profiles in localStorage, recorded sessions in IndexedDB. */
(function (root) {
  'use strict';
  var LS_SETTINGS = 'obd.settings.v1', LS_PROFILES = 'obd.profiles.v1';
  var DEFAULT_SETTINGS = { units: 'imperial', protocol: '0', multiPid: true, fastResponse: true, writeMode: 'auto', notifyChar: 'auto', timeout: 2500, cvtSt: 'FF', activeProfile: 'preset-quick', recordAll: false, unplugReminder: true, metricSensors: false };

  function loadSettings() {
    try { return Object.assign({}, DEFAULT_SETTINGS, JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}')); } catch (e) { return Object.assign({}, DEFAULT_SETTINGS); }
  }
  function saveSettings(s) { localStorage.setItem(LS_SETTINGS, JSON.stringify(s)); }

  var LS_PRESETS_SEEN = 'obd.presetsSeen.v1';
  function loadProfiles() {
    var raw = localStorage.getItem(LS_PROFILES);
    var all = root.PIDS.PRESETS.map(function (p) { return p.id; });
    if (!raw) { var p = JSON.parse(JSON.stringify(root.PIDS.PRESETS)); saveProfiles(p); localStorage.setItem(LS_PRESETS_SEEN, JSON.stringify(all)); return p; }
    var list;
    try { list = JSON.parse(raw); } catch (e) { return JSON.parse(JSON.stringify(root.PIDS.PRESETS)); }
    // v1.7.0: add presets introduced after this phone first ran the app (once; a preset you delete stays deleted).
    var seen;
    try { seen = JSON.parse(localStorage.getItem(LS_PRESETS_SEEN) || 'null'); } catch (e) { seen = null; }
    if (!seen) seen = ['preset-quick', 'preset-cooling', 'preset-fuel', 'preset-air', 'preset-cat', 'preset-elec'];
    var added = false;
    root.PIDS.PRESETS.forEach(function (pr) {
      if (seen.indexOf(pr.id) < 0 && !list.some(function (x) { return x.id === pr.id; })) { list.push(JSON.parse(JSON.stringify(pr))); added = true; }
    });
    // v1.7.1: refresh a stored preset that still has exactly the old default PID list.
    (root.PIDS.PRESET_UPGRADES || []).forEach(function (u) {
      var pr = list.find(function (x) { return x.id === u.id; });
      if (pr && JSON.stringify(pr.pids) === JSON.stringify(u.from)) { pr.pids = u.to.slice(); added = true; }
    });
    if (added) saveProfiles(list);
    localStorage.setItem(LS_PRESETS_SEEN, JSON.stringify(all));
    return list;
  }
  function saveProfiles(list) { localStorage.setItem(LS_PROFILES, JSON.stringify(list)); }
  function restorePresets(list) {
    root.PIDS.PRESETS.forEach(function (pr) {
      var i = list.findIndex(function (p) { return p.id === pr.id; });
      var copy = JSON.parse(JSON.stringify(pr));
      if (i >= 0) list[i] = copy; else list.push(copy);
    });
    saveProfiles(list); return list;
  }

  // ---- IndexedDB ----
  var dbp = null;
  var DB_VERSION = 3;
  var onBlocked = function () {};
  function db() {
    if (dbp) return dbp;
    dbp = new Promise(function (resolve, reject) {
      var req = indexedDB.open('obdscanner', DB_VERSION);
      req.onupgradeneeded = function () {
        var d = req.result;
        if (!d.objectStoreNames.contains('sessions')) d.createObjectStore('sessions', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('rows')) {
          var rows = d.createObjectStore('rows', { autoIncrement: true });
          rows.createIndex('sid', 'sid');
        }
        // v1.7.7: GPS fixes for the drive map. Old sessions simply have none.
        if (!d.objectStoreNames.contains('gps')) {
          var gps = d.createObjectStore('gps', { autoIncrement: true });
          gps.createIndex('sid', 'sid');
        }
        // v1.8.0: diagnostic snapshots. Only adds a store; existing stores are never touched.
        if (!d.objectStoreNames.contains('snapshots')) d.createObjectStore('snapshots', { keyPath: 'id' });
      };
      var wasBlocked = false;
      req.onblocked = function () { wasBlocked = true; onBlocked('Close other OBD Scanner tabs to finish updating'); };
      req.onsuccess = function () {
        var d = req.result;
        if (wasBlocked) onBlocked(null);
        d.onversionchange = function () { d.close(); dbp = null; };
        resolve(d);
      };
      req.onerror = function () { dbp = null; reject(req.error); };
    });
    return dbp;
  }
  function tx(stores, mode, fn) {
    return db().then(function (d) {
      return new Promise(function (resolve, reject) {
        var t = d.transaction(stores, mode);
        var result;
        t.oncomplete = function () { resolve(result); };
        t.onerror = function () { reject(t.error); };
        t.onabort = function () { reject(t.error || new Error('Storage transaction aborted')); };
        result = fn(t);
      });
    });
  }
  function putSession(meta) { return tx(['sessions'], 'readwrite', function (t) { t.objectStore('sessions').put(meta); }); }
  function addRows(rows) { return tx(['rows'], 'readwrite', function (t) { var s = t.objectStore('rows'); rows.forEach(function (r) { s.add(r); }); }); }
  function listSessions() {
    return tx(['sessions'], 'readonly', function (t) {
      var out = []; var req = t.objectStore('sessions').openCursor();
      req.onsuccess = function () { var c = req.result; if (c) { out.push(c.value); c.continue(); } };
      return out;
    }).then(function (l) { return l.sort(function (a, b) { return b.start - a.start; }); });
  }
  function getRows(sid) {
    return tx(['rows'], 'readonly', function (t) {
      var out = []; var req = t.objectStore('rows').index('sid').openCursor(IDBKeyRange.only(sid));
      req.onsuccess = function () { var c = req.result; if (c) { out.push(c.value); c.continue(); } };
      return out;
    }).then(function (rows) { return rows.sort(function (a, b) { return a.t - b.t; }); });
  }
  function addGps(points) { return tx(['gps'], 'readwrite', function (t) { var s = t.objectStore('gps'); points.forEach(function (p) { s.add(p); }); }); }
  function getGps(sid) {
    return tx(['gps'], 'readonly', function (t) {
      var out = []; var req = t.objectStore('gps').index('sid').openCursor(IDBKeyRange.only(sid));
      req.onsuccess = function () { var c = req.result; if (c) { out.push(c.value); c.continue(); } };
      return out;
    }).then(function (pts) { return pts.sort(function (a, b) { return a.t - b.t; }); });
  }
  function deleteSession(sid) {
    return tx(['sessions', 'rows', 'gps'], 'readwrite', function (t) {
      t.objectStore('sessions').delete(sid);
      ['rows', 'gps'].forEach(function (name) {
        var req = t.objectStore(name).index('sid').openCursor(IDBKeyRange.only(sid));
        req.onsuccess = function () { var c = req.result; if (c) { c.delete(); c.continue(); } };
      });
    });
  }

  // ---- v1.8.0: snapshots ----
  function putSnapshot(s) { return tx(['snapshots'], 'readwrite', function (t) { t.objectStore('snapshots').put(s); }); }
  function deleteSnapshot(id) { return tx(['snapshots'], 'readwrite', function (t) { t.objectStore('snapshots').delete(id); }); }
  function listSnapshots() {
    return tx(['snapshots'], 'readonly', function (t) {
      var out = []; var req = t.objectStore('snapshots').openCursor();
      req.onsuccess = function () { var c = req.result; if (c) { out.push(c.value); c.continue(); } };
      return out;
    }).then(function (l) { return l.sort(function (a, b) { return b.t - a.t; }); });
  }

  // ---- v1.8.0: backup ----
  var BACKUP_SCHEMA = 1;
  /** Builds one JSON Blob, serializing a single session at a time. */
  async function exportBackup(appVersion, onProgress) {
    var head = JSON.stringify({ format: 'obdscanner-backup', schemaVersion: BACKUP_SCHEMA, exportedAt: new Date().toISOString(), appVersion: appVersion || null });
    var chunks = [head.slice(0, -1) + ',"sessions":['];
    var list = await listSessions();
    for (var i = 0; i < list.length; i++) {
      var meta = list[i];
      var rows = await getRows(meta.id);
      var gps = await getGps(meta.id);
      var piece = (i ? ',' : '') + JSON.stringify({ meta: meta, rows: rows, gps: gps });
      chunks.push(new Blob([piece]));
      if (onProgress) onProgress(i + 1, list.length);
    }
    var snaps = await listSnapshots();
    chunks.push('],"snapshots":[');
    snaps.forEach(function (s, k) { chunks.push(new Blob([(k ? ',' : '') + JSON.stringify(s)])); });
    chunks.push(']}');
    return { blob: new Blob(chunks, { type: 'application/json' }), sessions: list.length, snapshots: snaps.length, chunks: chunks.length };
  }
  function validId(id) { return typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(id); }
  /** rows and gps use out-of-line autoIncrement keys; drop any key a backup may carry so IndexedDB assigns fresh ones. */
  function freshChild(rec, sid) {
    var c = Object.assign({}, rec, { sid: sid });
    delete c.id; delete c.key; delete c._id; delete c.rowid;
    return c;
  }
  function insertSessionIfNew(meta, rows, gps) {
    var added = { ok: false };
    return tx(['sessions', 'rows', 'gps'], 'readwrite', function (t) {
      var ss = t.objectStore('sessions');
      var req = ss.get(meta.id);
      req.onsuccess = function () {
        if (req.result) return;
        ss.add(meta);
        var rs = t.objectStore('rows'), gs = t.objectStore('gps');
        rows.forEach(function (r) { rs.add(freshChild(r, meta.id)); });
        gps.forEach(function (g) { gs.add(freshChild(g, meta.id)); });
        added.ok = true;
      };
      return added;
    }).then(function (a) { return a.ok; });
  }
  function insertSnapshotIfNew(s) {
    var added = { ok: false };
    return tx(['snapshots'], 'readwrite', function (t) {
      var st = t.objectStore('snapshots');
      var req = st.get(s.id);
      req.onsuccess = function () { if (!req.result) { st.add(s); added.ok = true; } };
      return added;
    }).then(function (a) { return a.ok; });
  }
  /** Merge a backup. Never deletes or overwrites: an id that already exists is skipped entirely. */
  async function importBackup(input) {
    var data = typeof input === 'string' ? JSON.parse(input) : input;
    if (!data || !Array.isArray(data.sessions)) throw new Error('This is not an OBD Scanner backup');
    if (data.schemaVersion != null && data.schemaVersion > BACKUP_SCHEMA) throw new Error('This backup was made by a newer version of the app');
    var res = { imported: 0, skipped: 0, invalid: 0, snapshotsImported: 0, snapshotsSkipped: 0 };
    for (var i = 0; i < data.sessions.length; i++) {
      var s = data.sessions[i] || {};
      var meta = s.meta || s.session;
      if (!meta || !validId(meta.id) || typeof meta.start !== 'number') { res.invalid++; continue; }
      var rows = (Array.isArray(s.rows) ? s.rows : []).filter(function (r) { return r && typeof r.t === 'number' && r.v && typeof r.v === 'object'; });
      var gps = (Array.isArray(s.gps) ? s.gps : []).filter(function (g) { return g && typeof g.t === 'number'; });
      var m = Object.assign({}, meta);
      if (!Array.isArray(m.pids)) m.pids = [];
      m.pids = m.pids.filter(function (p) { return typeof p === 'string' && /^[A-Za-z0-9]+$/.test(p); });
      if (await insertSessionIfNew(m, rows, gps)) res.imported++; else res.skipped++;
    }
    var snaps = Array.isArray(data.snapshots) ? data.snapshots : [];
    for (var k = 0; k < snaps.length; k++) {
      var sn = snaps[k];
      if (!sn || !validId(sn.id) || typeof sn.t !== 'number') { res.invalid++; continue; }
      if (await insertSnapshotIfNew(sn)) res.snapshotsImported++; else res.snapshotsSkipped++;
    }
    return res;
  }

  /**
   * v1.7.0: in-memory buffer for recorded rows. One IndexedDB transaction per batch instead of per poll:
   * flushes every maxRows samples or every intervalMs, and on demand (Stop recording, tab hidden, pagehide).
   * Flushes are chained so two transactions never race; a failed write puts the rows back for the next try.
   */
  function createRowBuffer(opts) {
    opts = opts || {};
    var write = opts.write || addRows;
    var maxRows = opts.maxRows || 25, intervalMs = opts.intervalMs != null ? opts.intervalMs : 3000;
    var onError = opts.onError || function () {};
    var onFlushed = opts.onFlushed || function () {};
    var buf = [], chain = Promise.resolve(), timer = null, stopped = false;
    var stats = { flushes: 0, rows: 0 };
    function flush(reason) {
      var rows = buf; buf = []; // snapshot now, so each batch is its own transaction
      chain = chain.then(function () {
        if (!rows.length) return;
        return Promise.resolve(write(rows)).then(function () {
          stats.flushes++; stats.rows += rows.length; onFlushed(rows.length, reason || 'manual');
        }, function (e) { buf = rows.concat(buf); onError(e); });
      });
      return chain;
    }
    function push(row) {
      if (stopped) return;
      buf.push(row);
      if (buf.length >= maxRows) flush('batch');
    }
    if (intervalMs > 0) timer = setInterval(function () { flush('timer'); }, intervalMs);
    function stop() { stopped = true; if (timer) clearInterval(timer); timer = null; return flush('stop'); }
    return { push: push, flush: flush, stop: stop, pending: function () { return buf.length; }, stats: stats };
  }

  root.Store = { loadSettings: loadSettings, saveSettings: saveSettings, loadProfiles: loadProfiles, saveProfiles: saveProfiles, restorePresets: restorePresets,
    putSession: putSession, addRows: addRows, addGps: addGps, getGps: getGps, createRowBuffer: createRowBuffer, listSessions: listSessions, getRows: getRows, deleteSession: deleteSession,
    DB_VERSION: DB_VERSION, ready: function () { return db().then(function () { return true; }); }, putSnapshot: putSnapshot, deleteSnapshot: deleteSnapshot, listSnapshots: listSnapshots,
    exportBackup: exportBackup, importBackup: importBackup, setBlockedHandler: function (fn) { onBlocked = fn || function () {}; } };
})(this);
