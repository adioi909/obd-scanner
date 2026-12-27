/* Minimal in-memory IndexedDB for the unit tests. Covers only what js/storage.js uses. */
function createFakeIdb() {
  const dbs = new Map();
  const clone = (v) => (v === undefined ? v : structuredClone(v));
  function later(fn) { setImmediate(fn); }
  function makeConn(db) {
    const conn = {
      name: db.name, version: db.version, closed: false, onversionchange: null,
      objectStoreNames: { contains: (n) => db.stores.has(n) },
      createObjectStore(n, o = {}) {
        if (db.stores.has(n)) throw new Error('exists ' + n);
        const s = { name: n, keyPath: o.keyPath || null, auto: !!o.autoIncrement, next: 1, data: new Map(), indexes: {} };
        db.stores.set(n, s);
        return { createIndex(i, k) { s.indexes[i] = k; } };
      },
      deleteObjectStore() { throw new Error('deleting stores is not allowed'); },
      close() { conn.closed = true; db.conns.delete(conn); if (!db.conns.size && db.waiting) { const w = db.waiting; db.waiting = null; later(w); } },
      transaction(names) {
        if (conn.closed) throw new Error('closed');
        names = [].concat(names);
        names.forEach(n => { if (!db.stores.has(n)) throw new Error('missing store ' + n); });
        const t = { pending: 0, oncomplete: null, onerror: null, onabort: null, error: null };
        const req = (fn) => {
          const r = { result: undefined, onsuccess: null, onerror: null };
          t.pending++;
          later(() => {
            try { r.result = fn(); if (r.onsuccess) r.onsuccess({ target: r }); }
            catch (e) { t.error = e; if (t.onerror) t.onerror(); }
            if (--t.pending === 0 && !t.error) later(() => { if (t.pending === 0 && t.oncomplete) t.oncomplete(); });
          });
          return r;
        };
        const cursor = (entries) => {
          let i = 0;
          const r = { result: null, onsuccess: null };
          const step = () => {
            t.pending++;
            later(() => {
              const e = entries[i];
              r.result = e ? { key: e.key, value: clone(e.value), continue() { i++; step(); }, delete() { e.store.data.delete(e.key); } } : null;
              if (r.onsuccess) r.onsuccess({ target: r });
              if (--t.pending === 0) later(() => { if (t.pending === 0 && t.oncomplete) t.oncomplete(); });
            });
          };
          step();
          return r;
        };
        t.objectStore = (n) => {
          if (!names.includes(n)) throw new Error('store not in transaction ' + n);
          const s = db.stores.get(n);
          const keyOf = (v) => (s.keyPath ? v[s.keyPath] : s.next++);
          return {
            add(v) { const k = keyOf(v); if (s.data.has(k)) throw new Error('ConstraintError ' + k); s.data.set(k, clone(v)); return req(() => k); },
            put(v) { const k = keyOf(v); s.data.set(k, clone(v)); return req(() => k); },
            get(k) { return req(() => clone(s.data.get(k))); },
            delete(k) { s.data.delete(k); return req(() => undefined); },
            openCursor() { return cursor([...s.data].map(([key, value]) => ({ key, value, store: s }))); },
            index(i) { const f = s.indexes[i]; return { openCursor(range) { return cursor([...s.data].filter(([, v]) => v[f] === range.only).map(([key, value]) => ({ key, value, store: s }))); } }; },
          };
        };
        return t;
      },
    };
    db.conns.add(conn);
    return conn;
  }
  const indexedDB = {
    open(name, version) {
      const r = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
      later(() => {
        let db = dbs.get(name);
        if (!db) { db = { name, version: 0, stores: new Map(), conns: new Set(), waiting: null }; dbs.set(name, db); }
        version = version || db.version || 1;
        if (version < db.version) { r.error = new Error('VersionError'); if (r.onerror) r.onerror(); return; }
        const finish = () => {
          const old = db.version;
          db.version = version;
          r.result = makeConn(db);
          if (version > old && r.onupgradeneeded) r.onupgradeneeded({ oldVersion: old, newVersion: version, target: r });
          if (r.onsuccess) r.onsuccess({ target: r });
        };
        if (version > db.version && db.conns.size) {
          db.waiting = finish;
          [...db.conns].forEach(c => { if (c.onversionchange) c.onversionchange({ oldVersion: db.version, newVersion: version }); });
          if (db.conns.size && r.onblocked) r.onblocked({});
          return;
        }
        finish();
      });
      return r;
    },
  };
  return { indexedDB, IDBKeyRange: { only: (v) => ({ only: v }) }, dbs };
}
module.exports = { createFakeIdb };
