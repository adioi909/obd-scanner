/* UI controller. */
(function () {
  'use strict';
  var APP_VERSION = 'v1.7.9';
  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); };

  var settings = Store.loadSettings();
  var profiles = Store.loadProfiles();
  var state = { lastDevice: null, transport: null, session: null, obd: null, connected: false, connecting: null, live: false, recording: null, supported: null, vin: null, probing: false, lastProbe: null };

  // ---------------- Console log ----------------
  var LOG_MAX = 1500, logLines = [];
  function log(kind, text) {
    if ((kind === 'rx' || kind === 'tx') && state.live && !$('#con-rx').checked) return;
    var t = new Date();
    var ts = t.toTimeString().slice(0, 8) + '.' + String(t.getMilliseconds()).padStart(3, '0');
    var shown = kind === 'rx' ? String(text).replace(/\r/g, '⏎').replace(/\n/g, '↵') : text;
    var prefix = kind === 'tx' ? '→ ' : kind === 'rx' ? '← ' : kind === 'warn' ? '! ' : '· ';
    logLines.push({ kind: kind, line: ts + ' ' + prefix + shown });
    if (logLines.length > LOG_MAX) logLines.splice(0, logLines.length - LOG_MAX);
    scheduleConsole();
  }
  var conTimer = null;
  function scheduleConsole() {
    if (conTimer) return;
    conTimer = setTimeout(function () {
      conTimer = null;
      var el = $('#console');
      if (!$('#view-console').classList.contains('active')) return;
      var atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 30;
      el.innerHTML = logLines.slice(-400).map(function (l) { return '<span class="' + l.kind + '">' + esc(l.line) + '</span>'; }).join('\n');
      if (atBottom) el.scrollTop = el.scrollHeight;
    }, 150);
  }

  function toast(msg, ms) {
    var t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.classList.remove('show'); }, ms || 2500);
  }
  function confirmDlg(title, body, okText) {
    return new Promise(function (resolve) {
      var d = $('#dlg'); $('#dlg-title').textContent = title; $('#dlg-body').textContent = body; $('#dlg-ok').textContent = okText || 'OK';
      d.onclose = function () { resolve(d.returnValue === 'ok'); };
      d.returnValue = ''; d.showModal();
      var c = d.querySelector('button[value=cancel]'); if (c) c.focus(); // Cancel is the default action
    });
  }
  function setStatus(cls, text) { var s = $('#status'); s.className = 'pill ' + cls; s.textContent = text; }

  // ---------------- Tabs ----------------
  document.querySelectorAll('.tabs button').forEach(function (b) {
    b.addEventListener('click', function () { showView(b.dataset.view); });
  });
  function showView(v) {
    if (v !== 'logs') stopDrivePlay();
    document.querySelectorAll('.tabs button').forEach(function (x) { x.classList.toggle('active', x.dataset.view === v); });
    document.querySelectorAll('.view').forEach(function (x) { x.classList.toggle('active', x.id === 'view-' + v); });
    if (v === 'console') scheduleConsole();
    if (v === 'logs') renderSessions();
    if (v === 'profiles') renderProfiles();
    if (v === 'live') { renderTiles(); if (liveMap && liveMap.map) setTimeout(function () { liveMap.map.invalidateSize(); }, 60); }
    window.scrollTo(0, 0);
  }

  // ---------------- Settings ----------------
  function bindSettings() {
    $('#s-units').value = settings.units; $('#s-proto').value = settings.protocol;
    $('#s-multi').checked = settings.multiPid; $('#s-fast').checked = settings.fastResponse;
    $('#s-write').value = settings.writeMode; $('#s-notify').value = settings.notifyChar || 'auto'; $('#s-timeout').value = settings.timeout; $('#s-cvtst').value = settings.cvtSt || 'FF';
    var save = function () {
      settings.units = $('#s-units').value; settings.protocol = $('#s-proto').value;
      settings.multiPid = $('#s-multi').checked; settings.fastResponse = $('#s-fast').checked;
      settings.writeMode = $('#s-write').value; settings.notifyChar = $('#s-notify').value; settings.timeout = Math.max(500, +$('#s-timeout').value || 2500);
      settings.cvtSt = OBD.normSt($('#s-cvtst').value); $('#s-cvtst').value = settings.cvtSt;
      Store.saveSettings(settings);
      if (state.obd) { state.obd.multiPid = settings.multiPid; state.obd.fastResponse = settings.fastResponse; }
      if (state.session) state.session.opts.timeout = settings.timeout;
      if (state.obd) { state.obd.opts.pidTimeout = settings.timeout; state.obd.enhancedSt = settings.cvtSt; }
      renderTiles();
    };
    ['#s-units', '#s-proto', '#s-multi', '#s-fast', '#s-write', '#s-notify', '#s-timeout', '#s-cvtst'].forEach(function (id) { $(id).addEventListener('change', save); });
  }

  // ---------------- Connect ----------------
  if (!Transport.BleTransport.isSupported()) $('#bt-warning').classList.remove('hidden');

  async function connect(kind, acceptAll) {
    if (state.connected) await disconnect();
    else if (state.transport) {
      // Link was lost or a previous attempt failed: drop leftover GATT/listeners before a new connect.
      var prev = state.transport;
      state.transport = null;
      if (state.session) { try { state.session.clearQueue(); } catch (e) { /* ignore */ } state.session = null; }
      prev.onDisconnect = function () {};
      try { await prev.disconnect(); } catch (e) { /* ignore */ }
      log('info', 'Cleaned up the previous GATT session; waiting 800ms before reconnecting');
      await sleep(800);
    }
    var t;
    try {
      if (kind === 'mock') t = new Transport.MockTransport({ log: log });
      else {
        if (!Transport.BleTransport.isSupported()) { toast('Web Bluetooth not available here. Use Chrome on Android.'); return; }
        t = new Transport.BleTransport({ log: log, writeMode: settings.writeMode, notifyChar: settings.notifyChar, onStatus: function (m) { setStatus('busy', m); var pt = $('#conn-progress-text'); if (pt) pt.textContent = m; } });
        await t.request(acceptAll); // must run directly from the click gesture
        state.lastDevice = t.device;
      }
      setStatus('busy', 'Connecting…');
      if (t.kind === 'ble') { state.connecting = t; $('#conn-progress-text').textContent = 'Connecting…'; $('#conn-progress').classList.remove('hidden'); $('#conn-help').classList.add('hidden'); }
      await t.connect();
    } catch (e) {
      log('warn', 'Connect failed: ' + (e && e.message));
      var userCancelled = e && (e.name === 'NotFoundError' || e.cancelled);
      setStatus(userCancelled ? 'off' : 'err', userCancelled ? 'Disconnected' : 'Connect failed');
      state.connecting = null; $('#conn-progress').classList.add('hidden');
      if (t && t.disconnect && t.device) { try { await t.disconnect(); } catch (x) { /* ignore */ } }
      if (e && e.cancelled) toast('Connect cancelled', 3000);
      else if (!userCancelled) { $('#conn-help').classList.remove('hidden'); toast('Connect failed: ' + (e && e.message), 8000); }
      return;
    }
    state.connecting = null; $('#conn-progress').classList.add('hidden');
    $('#conn-help').classList.add('hidden');
    state.transport = t;
    t.onDisconnect = function () { onLinkLost(); };
    state.session = new Transport.ElmSession(t, { log: log, timeout: settings.timeout, drainLateMs: 1000 });
    state.obd = new OBD.Obd(state.session, { log: log, multiPid: settings.multiPid, fastResponse: settings.fastResponse, pidTimeout: settings.timeout, enhancedSt: settings.cvtSt });
    state.connected = true;
    var bleLabel = t.kind === 'mock' ? 'Simulated' : (t.name + ' · ' + (t.profileName || '') + (t.subscribed && t.subscribed.length ? ' · ntf ' + t.subscribed.map(function (c) { return Transport.shortUuid(c.uuid); }).join('+') : ''));
    $('#i-ble').textContent = bleLabel;
    $('#btn-disconnect').classList.remove('hidden'); $('#btn-reinit').classList.remove('hidden');
    try {
      await initElm();
    } catch (e) {
      log('warn', 'Init failed: ' + (e && e.message));
      setStatus('err', e && e.fatal ? 'Bluetooth link failed' : 'Init failed');
      toast((e && e.fatal ? 'Bluetooth link failed: ' : 'Init failed: ') + (e && e.message) + ' Copy the Console log.', 6000);
    }
  }

  async function initElm() {
    var o = state.obd;
    setStatus('busy', 'Initializing ELM…');
    var info = await o.init(settings.protocol);
    showDirty(false);
    $('#i-elm').textContent = info.elm || '--';
    $('#i-volt').textContent = info.voltage || '--';
    if (!info.adapterOk) {
      $('#i-proto').textContent = 'No adapter response';
      setStatus('err', 'No adapter response');
      toast('Dongle did not answer. Open Console, Copy log, and send it.', 5000);
      return;
    }
    $('#i-proto').textContent = info.ecuOk ? info.protocol : ('No ECU response (' + (info.ecuError || '?') + ')');
    if (!info.ecuOk) {
      setStatus('err', 'Adapter OK, no ECU');
      toast('Adapter answered but the car did not. Key on? Try protocol ATSP6.', 4000);
      return;
    }
    setStatus('busy', 'Reading vehicle…');
    var sup = await o.readSupported();
    state.supported = sup;
    $('#i-sup').textContent = sup.length + ' (' + sup.filter(function (p) { return PIDS.get(p); }).length + ' in library)';
    var vin = await o.readVin();
    state.vin = vin; $('#i-vin').textContent = vin || 'not reported';
    var mon = await o.readMonitor();
    $('#i-mil').textContent = mon ? ((mon.mil ? 'MIL ON' : 'MIL off') + ' · ' + mon.count + ' stored') : '--';
    var ntf = state.transport.activeNotifyUuid ? (' · RX ' + Transport.shortUuid(state.transport.activeNotifyUuid)) : '';
    setStatus('on', (state.transport.kind === 'mock' ? 'Demo · ' : '') + (state.transport.name || 'Connected') + ntf);
    log('info', 'Init complete' + (state.transport.activeNotifyUuid ? ' (RX on ' + state.transport.activeNotifyUuid + ', ' + (state.transport.writeModeLabel ? state.transport.writeModeLabel() : '') + ')' : ''));
    state.labBaseline = (typeof LAB !== 'undefined') ? LAB.snapshotAdapter(state.obd) : null;
    if ($('#lab-revert')) $('#lab-revert').disabled = !state.labBaseline;
    renderTiles();
  }

  function onLinkLost() {
    if (!state.connected) return;
    state.connected = false;
    stopLive();
    if (state.session) { try { state.session.clearQueue(); } catch (e) { /* ignore */ } }
    var t = state.transport;
    if (t) {
      t.onDisconnect = function () {};
      try { t.disconnect(); } catch (e) { /* ignore */ }
    }
    setStatus('err', 'Link lost');
    toast('Bluetooth link lost. Wait a moment, then tap Connect.', 4000);
    $('#btn-disconnect').classList.add('hidden'); $('#btn-reinit').classList.add('hidden');
  }

  async function disconnect() {
    await stopLive();
    var t = state.transport; state.connected = false;
    if (state.session) state.session.clearQueue();
    if (t) { t.onDisconnect = function () {}; try { await t.disconnect(); } catch (e) { /* ignore */ } }
    state.transport = state.session = state.obd = null;
    setStatus('off', 'Disconnected');
    $('#btn-disconnect').classList.add('hidden'); $('#btn-reinit').classList.add('hidden');
  }

  $('#btn-cancel-connect').onclick = function () { if (state.connecting) { setStatus('busy', 'Cancelling…'); state.connecting.cancel(); } };
  $('#btn-connect').onclick = function () { connect('ble', false); };
  $('#btn-connect-all').onclick = function () { connect('ble', true); };
  $('#btn-mock').onclick = function () { connect('mock'); };
  $('#btn-disconnect').onclick = disconnect;
  $('#btn-forget').onclick = async function () {
    await disconnect();
    var n = 0;
    try {
      var ghost = new Transport.BleTransport({ log: log });
      ghost.device = state.lastDevice;
      n = await ghost.forget();
    } catch (e) { log('warn', 'Forget failed: ' + e.message); }
    state.lastDevice = null;
    log('info', 'Forgot ' + n + ' saved Bluetooth device permission(s)');
    $('#i-ble').textContent = '--'; $('#i-elm').textContent = '--'; $('#i-proto').textContent = '--'; $('#i-vin').textContent = '--';
    setStatus('off', 'Disconnected');
    toast(n ? 'Forgot ' + n + ' saved device(s). Tap Connect dongle and pick OBDII again.' : 'No saved device to forget here. If OBDII is listed in Android Bluetooth settings, unpair it, then Connect.', 7000);
  };
  $('#btn-reinit').onclick = function () { if (state.connected) initElm(); };

  function requireConn() { if (state.probing || state.labBusy) { toast('Wait for the current test to finish'); return false; } if (!state.connected) { toast('Connect the dongle first (or use Demo mode)'); return false; } return true; }

  // ---------------- Profiles ----------------
  function activeProfile() { return profiles.find(function (p) { return p.id === settings.activeProfile; }) || profiles[0]; }

  function renderProfileSelect() {
    var sel = $('#live-profile');
    sel.innerHTML = profiles.map(function (p) { return '<option value="' + esc(p.id) + '">' + esc(p.name) + ' (' + p.pids.length + ')</option>'; }).join('');
    var a = activeProfile(); if (a) sel.value = a.id;
  }
  function enhNS() { return (state.obd && state.obd.enhancedNS) || {}; }
  function livePids() {
    return PIDS.pollList((activeProfile() || { pids: [] }).pids, state.supported, enhNS());
  }
  /** Standard sensors the car supports, plus anything already on the profile (experimental PIDs are not added on their own). */
  function recordAllList() {
    var prof = (activeProfile() || { pids: [] }).pids;
    if (!state.supported) return PIDS.pollList(prof, state.supported, enhNS());
    return PIDS.recordSet(prof, state.supported, enhNS());
  }
  function paintRecordAll() {
    var box = $('#rec-all'), lbl = $('#rec-all-lbl');
    if (box) box.checked = !!settings.recordAll;
    if (!lbl) return;
    var n = (state.connected && state.supported) ? recordAllList().length : 0;
    lbl.textContent = n ? ('Record all sensors (' + n + ')') : 'Record all sensors';
  }
  function pidsThisCycle() {
    var shown = livePids();
    if (!(state.recording && settings.recordAll) || !state.supported) return shown;
    var batch = PIDS.recordBatch(recordAllList(), shown, state.recordCursor || 0, 6);
    state.recordCursor = batch.next;
    return batch.pids;
  }
  $('#live-profile').addEventListener('change', function (e) {
    settings.activeProfile = e.target.value; Store.saveSettings(settings); renderTiles();
    var pids = livePids();
    if (state.recording) {
      pids.forEach(function (x) { if (state.recording.meta.pids.indexOf(x) < 0) state.recording.meta.pids.push(x); });
      var p = activeProfile();
      if (p && state.recording.meta.profile.indexOf(p.name) < 0) state.recording.meta.profile += ' + ' + p.name;
    }
    if (state.live) log('info', 'Live profile changed to ' + ((activeProfile() || {}).name || e.target.value) + '; next poll list: ' + (pids.join(',') || '(empty)'));
  });

  function renderProfiles() {
    var el = $('#profile-list');
    el.innerHTML = '<div class="card"><h2>Profiles</h2>' + profiles.map(function (p) {
      return '<div class="list-item"><div><b>' + esc(p.name) + '</b><div class="meta">' + p.pids.map(function (x) { var d = PIDS.get(x); return d ? esc(d.short) : x; }).join(' · ') + '</div></div>' +
        '<div class="btn-row"><button class="btn small" data-edit="' + esc(p.id) + '">Edit</button><button class="btn small danger" data-del="' + esc(p.id) + '">Delete</button></div></div>';
    }).join('') + (profiles.length ? '' : '<div class="empty">No profiles.</div>') +
      '<div class="btn-row"><button class="btn primary big grow" id="btn-new-prof">+ New profile</button><button class="btn big" id="btn-restore">Restore presets</button></div></div>';
    el.querySelectorAll('[data-edit]').forEach(function (b) { b.onclick = function () { editProfile(b.dataset.edit); }; });
    el.querySelectorAll('[data-del]').forEach(function (b) {
      b.onclick = async function () {
        var p = profiles.find(function (x) { return x.id === b.dataset.del; });
        if (!(await confirmDlg('Delete profile?', 'Delete "' + p.name + '"? Recorded sessions are kept.', 'Delete'))) return;
        profiles = profiles.filter(function (x) { return x.id !== p.id; }); Store.saveProfiles(profiles); renderProfiles(); renderProfileSelect();
      };
    });
    $('#btn-new-prof').onclick = function () { editProfile(null); };
    $('#btn-restore').onclick = function () { profiles = Store.restorePresets(profiles); renderProfiles(); renderProfileSelect(); toast('Presets restored'); };
  }

  function editProfile(id) {
    var p = id ? profiles.find(function (x) { return x.id === id; }) : { id: 'p-' + Date.now().toString(36), name: '', pids: [] };
    var chosen = p.pids.slice();
    var ed = $('#profile-editor');
    var onlySup = !!state.supported;
    function draw() {
      var html = '<h2>' + (id ? 'Edit profile' : 'New profile') + '</h2>' +
        '<input type="text" id="pe-name" placeholder="Profile name, e.g. Cooling system" style="width:100%" value="' + esc(p.name) + '">' +
        '<label class="row">Only show PIDs this car supports' + (state.supported ? '' : ' (connect first)') + '<input type="checkbox" id="pe-only" ' + (onlySup ? 'checked' : '') + (state.supported ? '' : ' disabled') + '></label>' +
        '<div class="meta" id="pe-count">' + chosen.length + ' selected</div>';
      PIDS.CATEGORIES.forEach(function (cat) {
        var defs = PIDS.ALL.filter(function (d) { return d.cat === cat; });
        if (onlySup && state.supported) defs = defs.filter(function (d) { return PIDS.isSupported(d.pid, state.supported, enhNS()) || chosen.indexOf(d.pid) >= 0; });
        if (!defs.length) return;
        html += '<div class="pid-group"><h4>' + esc(cat) + '</h4>' + defs.map(function (d) {
          var sup = state.supported ? (d.enhanced ? (enhNS()[d.pid] ? false : null) : state.supported.indexOf(d.pid) >= 0) : null;
          return '<label class="pid-opt' + (sup === false ? ' unsup' : '') + '"><input type="checkbox" data-pid="' + d.pid + '" ' + (chosen.indexOf(d.pid) >= 0 ? 'checked' : '') + '>' +
            '<span class="nm">' + esc(d.name) + ' <span class="pidc">' + esc(PIDS.code(d.pid)) + '</span>' + (d.enhanced ? ' <span class="pidc">read-only, experimental</span>' : '') + '</span>' + (sup ? '<span class="badge">car ✓</span>' : '') + '</label>';
        }).join('') + '</div>';
      });
      html += '<div class="btn-row" style="position:sticky;bottom:72px;background:var(--card);padding:8px 0"><button class="btn big grow" id="pe-cancel">Cancel</button><button class="btn primary big grow" id="pe-save">Save</button></div>';
      ed.innerHTML = html;
      ed.querySelectorAll('[data-pid]').forEach(function (c) {
        c.onchange = function () {
          var pid = c.dataset.pid;
          if (c.checked) { if (chosen.indexOf(pid) < 0) chosen.push(pid); } else chosen = chosen.filter(function (x) { return x !== pid; });
          $('#pe-count').textContent = chosen.length + ' selected';
        };
      });
      var only = $('#pe-only'); if (only) only.onchange = function () { p.name = $('#pe-name').value; onlySup = only.checked; draw(); };
      $('#pe-cancel').onclick = function () { ed.classList.add('hidden'); $('#profile-list').classList.remove('hidden'); };
      $('#pe-save').onclick = function () {
        var name = $('#pe-name').value.trim();
        if (!name) { toast('Give the profile a name'); return; }
        if (!chosen.length) { toast('Pick at least one PID'); return; }
        p.name = name; p.pids = chosen;
        if (!id) profiles.push(p);
        Store.saveProfiles(profiles);
        ed.classList.add('hidden'); $('#profile-list').classList.remove('hidden');
        renderProfiles(); renderProfileSelect(); toast('Profile saved');
      };
    }
    draw();
    $('#profile-list').classList.add('hidden'); ed.classList.remove('hidden'); window.scrollTo(0, 0);
  }

  // ---------------- Live data ----------------
  var tileStats = {};
  function renderTiles() {
    renderProfileSelect();
    var p = activeProfile(); var el = $('#tiles');
    if (!p) { el.innerHTML = '<div class="empty">Create a profile first.</div>'; return; }
    el.innerHTML = p.pids.map(function (pid) {
      var d = PIDS.get(pid); if (!d) return '';
      var unsup = d.enhanced ? !!enhNS()[pid] : (state.supported && state.supported.indexOf(pid) < 0);
      return '<div class="tile' + (d.experimental ? ' exp' : '') + '" id="tile-' + pid + '"' + (unsup ? ' style="opacity:.5"' : '') + '><div class="lbl">' + esc(d.short) + (unsup ? ' (n/s)' : '') + '</div>' +
        '<div><span class="val">--</span><span class="unit">' + esc(PIDS.unitFor(pid, settings.units)) + '</span></div>' +
        '<div class="bar"><i></i></div><div class="mm"><span class="mn">min --</span><span class="mx">max --</span></div></div>';
    }).join('');
    tileStats = {};
    var rb = $('#btn-retry-cvt'); if (rb) rb.classList.toggle('hidden', !p.pids.some(function (x) { return PIDS.isEnhanced(x); }));
    liveValues = {};
    paintRecordAll();
    updateCvtNote();
  }
  function markTileNS(pid) {
    var el = document.getElementById('tile-' + pid); if (!el || el.dataset.ns) return;
    el.dataset.ns = '1'; el.style.opacity = '.5';
    var l = el.querySelector('.lbl'); if (l && l.textContent.indexOf('(n/s)') < 0) l.textContent += ' (n/s)';
    el.querySelector('.val').textContent = 'N/S';
  }
  var liveValues = {};
  function updateCvtNote() {
    var note = $('#cvt-note'); if (!note) return;
    var prof = activeProfile();
    var show = prof && prof.pids.some(function (x) { return PIDS.isEnhanced(x); });
    var pick = show ? PIDS.pickCvt(liveValues) : null;
    if (!pick) { note.classList.add('hidden'); note.textContent = ''; return; }
    var disp = PIDS.toDisplay(pick.pid, pick.value, settings.units);
    note.classList.remove('hidden');
    note.textContent = 'CVT estimate ' + PIDS.format(disp.value, disp.unit) + ' ' + disp.unit + ' from ' + pick.label + '. Experimental — on a cold car this should sit near coolant. The other tiles are the raw candidates.';
  }
  function updateTiles(values) {
    Object.keys(values).forEach(function (pid) {
      var el = document.getElementById('tile-' + pid); if (!el) return;
      var disp = PIDS.toDisplay(pid, values[pid], settings.units);
      var st = tileStats[pid] || (tileStats[pid] = { min: Infinity, max: -Infinity });
      if (disp.value != null) { st.min = Math.min(st.min, disp.value); st.max = Math.max(st.max, disp.value); }
      el.querySelector('.val').textContent = PIDS.format(disp.value, disp.unit);
      el.querySelector('.mn').textContent = 'min ' + PIDS.format(st.min, disp.unit);
      el.querySelector('.mx').textContent = 'max ' + PIDS.format(st.max, disp.unit);
      var pct = Math.max(0, Math.min(100, (disp.value - disp.min) / (disp.max - disp.min) * 100));
      el.querySelector('.bar i').style.width = (isNaN(pct) ? 0 : pct) + '%';
      liveValues[pid] = values[pid];
    });
    updateCvtNote();
  }

  $('#btn-retry-cvt').onclick = function () {
    if (!state.obd) { toast('Connect first'); return; }
    var n = state.obd.clearEnhancedNS();
    renderTiles();
    toast(n ? 'Retrying ' + n + ' CVT PID(s)' : 'No CVT PIDs were marked N/S', 2500);
  };

  var wakeLock = null;
  async function keepAwake(on) {
    try {
      if (on && 'wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', function () { wakeLock = null; }); }
      if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch (e) { /* ignore */ }
  }
  // v1.7.0: Chrome drops the wake lock whenever the tab is hidden or the screen locks, and throttles timers in the
  // background. On return: re-acquire the lock, abandon a stale in-flight command, note the gap, keep polling.
  var bg = { hiddenAt: null };
  function onHidden() {
    bg.hiddenAt = Date.now();
    if (state.recording) flush('hidden');
  }
  function onVisible() {
    var now = Date.now();
    if (state.live || state.recording) { wakeLock = null; keepAwake(true); }
    var since = bg.hiddenAt; bg.hiddenAt = null;
    if (!since || !state.live) return;
    var stalled = state.lastCycleAt ? now - state.lastCycleAt : now - since;
    var gap = Math.max(now - since, stalled);
    if (gap < 2000) return;
    var secs = Math.round(gap / 100) / 10;
    log('warn', '[BACKGROUND GAP: ' + secs + 's] app was in the background; polling was paused or throttled by Chrome');
    if (state.recording) {
      var m = state.recording.meta; m.gaps = m.gaps || [];
      m.gaps.push({ start: since, end: now, seconds: secs });
    }
    // A command sent just before the tab was hidden may never see its prompt in time: drop it so the queue moves on.
    if (state.session && state.session.abortPending('BACKGROUND')) log('info', 'Cancelled the stale in-flight command; resuming live polling');
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') onHidden(); else onVisible();
  });
  window.addEventListener('pagehide', function () { if (state.recording) flush('pagehide'); });
  window.__bg = { onHidden: onHidden, onVisible: onVisible, state: bg }; // for tests

  var liveLoop = null;
  async function startLive() {
    if (!requireConn() || state.live) return;
    var pids0 = livePids();
    if (!pids0.length) { toast('This car supports none of the PIDs in this profile'); return; }
    state.live = true; $('#btn-live').textContent = 'Stop live'; keepAwake(true);
    log('info', 'Live start: ' + pids0.join(',') + ' (raw request/response lines are always logged; switching profile mid-live rebuilds this list)');
    var cycles = 0, t0 = Date.now(), recent = [], lastKey = '', lastSweep = '';
    liveLoop = (async function () {
      while (state.live && state.connected) {
        if (state.obd.adapter.dirty) {
          try { if (await state.obd.resync()) { showDirty(false); toast('Adapter settings re-synced before live polling', 3000); } }
          catch (e) { if (e.message === 'CANCELLED') break; log('warn', 'Re-sync failed: ' + e.message); await sleep(500); continue; }
        }
        var shown = livePids(), key = shown.join(',');
        if (key !== lastKey) { log('info', 'Live poll list: ' + (key || '(empty)')); lastKey = key; }
        var pids = pidsThisCycle();
        if (state.recording && settings.recordAll) {
          var sweep = 'all:' + recordAllList().length;
          if (sweep !== lastSweep) {
            log('info', 'Record all sensors: ' + recordAllList().length + ' supported. Each sample keeps this profile and adds the next group.');
            lastSweep = sweep;
          }
        } else lastSweep = '';
        if (!pids.length) { await sleep(200); continue; }
        var vals;
        try { vals = await state.obd.queryPids(pids); } catch (e) { if (e.message === 'CANCELLED') break; log('warn', e.message); await sleep(300); continue; }
        var now = Date.now();
        state.lastCycleAt = now;
        ((activeProfile() || { pids: [] }).pids).forEach(function (p) { if (enhNS()[p]) markTileNS(p); });
        cycles++; recent.push(now); while (recent.length && now - recent[0] > 5000) recent.shift();
        updateTiles(vals);
        if (state.recording) recordRow(now, vals);
        var rate = recent.length > 1 ? (recent.length - 1) / ((recent[recent.length - 1] - recent[0]) / 1000) : 0;
        $('#st-rate').textContent = rate.toFixed(1) + ' Hz';
        var since = state.recording ? state.recording.meta.start : t0;
        $('#st-samples').textContent = (state.recording ? state.recording.meta.samples : cycles) + (state.recording ? ' recorded' : ' reads');
        $('#st-time').textContent = fmtDur(now - since);
        if (!Object.keys(vals).length) await sleep(200);
      }
    })();
  }
  async function stopLive() {
    if (state.recording) await stopRecording();
    if (!state.live) return;
    state.live = false; $('#btn-live').textContent = 'Start live'; keepAwake(false);
    if (liveLoop) { try { await liveLoop; } catch (e) { /* ignore */ } liveLoop = null; }
    // Never leave the adapter pointed at another module (e.g. ATSH 7E1) after live stops.
    if (state.connected && state.obd) { try { await state.obd.restoreDefaultHeader(); } catch (e) { log('warn', 'Header restore after live failed: ' + e.message); } }
  }
  $('#btn-live').onclick = function () { state.live ? stopLive() : startLive(); };

  // ---------------- Recording + live GPS ----------------
  var liveMap = null;
  function gpsSpeedText(mps) {
    if (mps == null || mps < 0 || isNaN(mps)) return '';
    return settings.units === 'metric' ? (mps * 3.6).toFixed(0) + ' km/h' : (mps * 2.23694).toFixed(0) + ' mph';
  }
  function tileLayer() {
    // OpenStreetMap's own tiles. No API key. CARTO's dark tiles now watermark "API key required".
    return L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
      maxZoom: 19
    });
  }
  function showLiveMap(on) {
    var card = $('#live-map-card'); if (!card) return;
    card.classList.toggle('hidden', !on);
    if (!on) return;
    if (typeof L === 'undefined') { var n = $('#live-map-note'); if (n) n.textContent = 'Map library did not load. Gauges still record.'; return; }
    if (!liveMap) {
      var map = L.map('live-map', { zoomControl: true }).setView([29.8833, -97.9414], 13);
      tileLayer().addTo(map);
      liveMap = {
        map: map,
        halo: L.polyline([], { color: '#3a2a08', weight: 9, opacity: 0.95 }).addTo(map),
        line: L.polyline([], { color: '#ffb020', weight: 5 }).addTo(map),
        mark: L.circleMarker([29.8833, -97.9414], { radius: 8, color: '#fff', weight: 2, fillColor: '#ffb020', fillOpacity: 1 }).addTo(map),
        n: 0
      };
    }
    setTimeout(function () { if (liveMap) liveMap.map.invalidateSize(); }, 60);
  }
  function pushLiveFix(fix) {
    showLiveMap(true);
    if (!liveMap) return;
    var ll = [fix.lat, fix.lng];
    liveMap.line.addLatLng(ll);
    if (liveMap.halo) liveMap.halo.addLatLng(ll);
    liveMap.mark.setLatLng(ll);
    if (liveMap.n++ === 0) liveMap.map.setView(ll, 16); else liveMap.map.panTo(ll);
  }
  function openTrack(meta, onFix) {
    var stopped = false, last = null;
    showLiveMap(true);
    if (liveMap) { liveMap.line.setLatLngs([]); if (liveMap.halo) liveMap.halo.setLatLngs([]); liveMap.n = 0; }
    if (state.transport && state.transport.kind === 'mock') {
      var note = $('#live-map-note'); if (note) note.textContent = 'Demo route near San Marcos. A real recording uses the phone GPS.';
      function tick() {
        if (stopped || typeof Drive === 'undefined') return;
        var g = Drive.demoFix(Date.now() - meta.start);
        onFix({ sid: meta.id, t: Date.now(), lat: g.lat, lng: g.lng, spd: g.spd, head: g.head, acc: g.acc });
      }
      tick();
      var timer = setInterval(tick, 1000);
      return { stop: function () { stopped = true; clearInterval(timer); } };
    }
    if (!navigator.geolocation) {
      var n0 = $('#live-map-note'); if (n0) n0.textContent = 'This browser has no GPS. Gauges still record.';
      return { stop: function () {} };
    }
    var n1 = $('#live-map-note'); if (n1) n1.textContent = 'Waiting for GPS…';
    var watch = navigator.geolocation.watchPosition(function (pos) {
      if (stopped) return;
      var c = pos.coords;
      if (c.latitude == null || c.longitude == null) return;
      var fix = { sid: meta.id, t: Date.now(), lat: c.latitude, lng: c.longitude, spd: c.speed, head: c.heading, acc: c.accuracy };
      if (last && fix.t - last.t < 800 && typeof Drive !== 'undefined' && Drive.haversine(last, fix) < 3) return;
      last = fix;
      onFix(fix);
      var spd = gpsSpeedText(c.speed);
      if (n1) n1.textContent = (spd || 'GPS on') + (c.accuracy != null ? ' · ±' + Math.round(c.accuracy) + ' m' : '');
    }, function (err) {
      if (n1) n1.textContent = 'GPS blocked (' + ((err && err.message) || 'denied') + '). The drive still records gauges.';
    }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 });
    return { stop: function () { stopped = true; try { navigator.geolocation.clearWatch(watch); } catch (e) { /* ignore */ } } };
  }
  async function startRecording() {
    if (!requireConn()) return;
    var p = activeProfile(); if (!p) return;
    var tag = settings.recordAll ? ' + all sensors' : '';
    var meta = { id: 's-' + Date.now(), name: p.name + tag + ' ' + new Date().toLocaleString(), profile: p.name + tag, pids: livePids().slice(), recordAll: !!settings.recordAll, start: Date.now(), end: null, samples: 0, gps: 0, vin: state.vin || null, adapter: state.transport.kind };
    var gb = Store.createRowBuffer({ maxRows: 20, intervalMs: 3000, write: Store.addGps,
      onError: function (e) { log('warn', 'GPS save failed (will retry): ' + (e && e.message)); },
      onFlushed: function () { meta.gps = gb.stats.rows; } });
    var track = openTrack(meta, function (fix) { gb.push(fix); pushLiveFix(fix); });
    try { await Store.putSession(meta); }
    catch (e) { track.stop(); toast('Could not start recording'); return; }
    var rb = Store.createRowBuffer({ maxRows: 25, intervalMs: 3000,
      onError: function (e) { log('warn', 'Save failed (will retry): ' + (e && e.message)); },
      onFlushed: function () { if (state.recording && state.recording.meta === meta) { meta.end = Date.now(); meta.gps = gb.stats.rows; Store.putSession(meta).catch(function () {}); } } });
    state.recordCursor = 0;
    state.recording = { meta: meta, rows: rb, gps: gb, track: track, hold: null };
    $('#btn-rec').textContent = '■ Stop recording'; $('#btn-rec').classList.add('on');
    if (!state.live) await startLive();
    toast('Recording started');
  }
  function recordRow(t, vals) {
    var r = state.recording, copy = {};
    if (settings.recordAll) {
      r.hold = r.hold || {};
      Object.keys(vals || {}).forEach(function (k) { if (vals[k] != null) r.hold[k] = vals[k]; });
      var allow = recordAllList();
      Object.keys(r.hold).forEach(function (k) {
        if (allow.indexOf(k) < 0) delete r.hold[k];
        else copy[k] = r.hold[k];
      });
    } else {
      Object.keys(vals || {}).forEach(function (k) { copy[k] = vals[k]; });
    }
    Object.keys(copy).forEach(function (k) {
      if (r.meta.pids.indexOf(k) < 0) r.meta.pids.push(k);
    });
    r.rows.push({ sid: r.meta.id, t: t, v: copy }); r.meta.samples++;
    r.meta.recordAll = !!settings.recordAll;
  }
  /** Force-flush buffered rows and GPS (Stop, tab hidden, pagehide, beforeunload). */
  function flush(reason) {
    var r = state.recording; if (!r) return Promise.resolve();
    r.meta.end = Date.now();
    var p = r.rows.flush(reason);
    if (r.gps) p = p.then(function () { return r.gps.flush(reason); });
    return p.then(function () { r.meta.gps = r.gps ? r.gps.stats.rows : (r.meta.gps || 0); return Store.putSession(r.meta); }).catch(function (e) { log('warn', 'Save failed: ' + e.message); });
  }
  async function stopRecording() {
    var r = state.recording; if (!r) return;
    if (r.track) r.track.stop();
    await r.rows.stop(); if (r.gps) await r.gps.stop();
    r.meta.end = Date.now(); r.meta.gps = r.gps ? r.gps.stats.rows : 0;
    await Store.putSession(r.meta);
    if (r.meta.gaps && r.meta.gaps.length) log('info', 'Session had ' + r.meta.gaps.length + ' background gap(s): ' + r.meta.gaps.map(function (g) { return g.seconds + 's'; }).join(', '));
    state.recording = null;
    $('#btn-rec').textContent = '● Record'; $('#btn-rec').classList.remove('on');
    var note = $('#live-map-note'); if (note && r.meta.gps) note.textContent = 'Route saved (' + r.meta.gps + ' GPS points). Open Logs and tap Play.';
    toast('Saved ' + r.meta.samples + ' samples to Logs');
  }
  $('#btn-rec').onclick = function () { state.recording ? stopRecording() : startRecording(); };
  var recAll = $('#rec-all');
  if (recAll) {
    recAll.checked = !!settings.recordAll;
    recAll.addEventListener('change', function () {
      settings.recordAll = recAll.checked;
      Store.saveSettings(settings);
      state.recordCursor = 0;
      if (state.recording) {
        state.recording.meta.recordAll = !!settings.recordAll;
        if (settings.recordAll && state.recording.meta.profile.indexOf('all sensors') < 0) state.recording.meta.profile += ' + all sensors';
      }
      paintRecordAll();
      log('info', settings.recordAll ? 'Record all sensors on' : 'Record all sensors off');
    });
  }

  // ---------------- Sessions / logs ----------------
  async function renderSessions() {
    var list = await Store.listSessions();
    var el = $('#session-list');
    el.innerHTML = '<div class="card"><h2>Recorded sessions</h2>' + (list.length ? list.map(function (s) {
      var dur = (s.end || s.start) - s.start; var rate = dur > 0 ? s.samples / (dur / 1000) : 0;
      return '<div class="list-item"><div><b>' + esc(s.name) + '</b><div class="meta">' + s.samples + ' samples · ' + fmtDur(dur) + ' · ' + rate.toFixed(1) + ' Hz' + (s.gps ? ' · map' : '') + (s.adapter === 'mock' ? ' · demo' : '') + '</div></div>' +
        '<div class="btn-row"><button class="btn small primary" data-play-s="' + s.id + '">Play</button><button class="btn small" data-view-s="' + s.id + '">Charts</button><button class="btn small" data-csv="' + s.id + '">CSV</button><button class="btn small danger" data-del-s="' + s.id + '">✕</button></div></div>';
    }).join('') : '<div class="empty">No sessions yet. Go to Live, pick a profile and hit Record.</div>') + '</div>';
    el.querySelectorAll('[data-view-s]').forEach(function (b) { b.onclick = function () { viewSession(b.dataset.viewS, false); }; });
    el.querySelectorAll('[data-play-s]').forEach(function (b) { b.onclick = function () { viewSession(b.dataset.playS, true); }; });
    el.querySelectorAll('[data-csv]').forEach(function (b) { b.onclick = function () { exportCsv(b.dataset.csv); }; });
    el.querySelectorAll('[data-del-s]').forEach(function (b) {
      b.onclick = async function () {
        if (!(await confirmDlg('Delete session?', 'This permanently deletes the recorded data.', 'Delete'))) return;
        await Store.deleteSession(b.dataset.delS); renderSessions(); $('#session-detail').classList.add('hidden');
      };
    });
  }

  async function sessionData(sid) {
    var list = await Store.listSessions();
    var meta = list.find(function (s) { return s.id === sid; });
    var rows = await Store.getRows(sid);
    var gps = [];
    try { gps = await Store.getGps(sid); } catch (e) { gps = []; }
    return { meta: meta, rows: rows, gps: gps };
  }

  var drivePlay = null;
  function stopDrivePlay() {
    if (!drivePlay) return;
    drivePlay.playing = false;
    if (drivePlay.raf) cancelAnimationFrame(drivePlay.raf);
    if (drivePlay.map) { try { drivePlay.map.remove(); } catch (e) { /* ignore */ } }
    drivePlay = null;
  }
  function paintDrive() {
    var d = drivePlay; if (!d) return;
    var row = (typeof Drive !== 'undefined') ? Drive.rowAt(d.rows, d.t) : null;
    d.pids.forEach(function (pid) {
      var el = document.getElementById('pg-' + pid); if (!el) return;
      var raw = row && row.v ? row.v[pid] : null;
      el.textContent = raw == null ? '--' : PIDS.format(PIDS.toDisplay(pid, raw, settings.units).value, PIDS.unitFor(pid, settings.units));
    });
    var fix = d.fixes.length && typeof Drive !== 'undefined' ? Drive.fixAt(d.fixes, d.t) : null;
    if (d.mark && fix) {
      var ll = [fix.lat, fix.lng];
      d.mark.setLatLng(ll);
      if (d.follow) d.map.panTo(ll, { animate: false });
    }
    var clock = $('#play-clock'); if (clock) clock.textContent = fmtDur(d.t - d.start) + ' / ' + fmtDur(d.end - d.start);
    var extra = $('#play-extra');
    if (extra) extra.textContent = (d.dir < 0 ? 'Rewind ' : '') + d.speed + '×' + (fix && fix.spd != null ? ' · ' + gpsSpeedText(fix.spd) : '') + (d.fixes.length ? '' : ' · no GPS on this drive');
    var scrub = $('#play-scrub');
    if (scrub && document.activeElement !== scrub) scrub.value = String(Math.round(d.t - d.start));
  }
  function driveLoop(ts) {
    var d = drivePlay; if (!d || !d.playing) return;
    var dt = d.last ? Math.min(250, ts - d.last) : 0;
    d.last = ts;
    var step = Drive.advance(d.t, dt, d.speed, d.dir, d.start, d.end);
    d.t = step.t;
    paintDrive();
    if (step.edge) { d.playing = false; var b = $('#play-toggle'); if (b) b.textContent = 'Play'; return; }
    d.raf = requestAnimationFrame(driveLoop);
  }
  function setDrivePlaying(on) {
    var d = drivePlay; if (!d) return;
    if (d.raf) cancelAnimationFrame(d.raf);
    d.raf = 0;
    d.playing = on;
    var b = $('#play-toggle'); if (b) b.textContent = on ? 'Pause' : 'Play';
    if (!on) { d.last = 0; return; }
    if (d.dir > 0 && d.t >= d.end) d.t = d.start;
    if (d.dir < 0 && d.t <= d.start) d.t = d.end;
    d.last = 0;
    d.raf = requestAnimationFrame(driveLoop);
  }
  function seekDrive(t, resume) {
    var d = drivePlay; if (!d) return;
    d.t = Drive.clampTime(t, d.start, d.end);
    d.last = 0;
    d.follow = true;
    paintDrive();
    if (resume) setDrivePlaying(true);
  }
  function mountPlayMap(fixes) {
    if (typeof L === 'undefined' || !fixes.length) return null;
    var map = L.map('play-map', { zoomControl: true });
    tileLayer().addTo(map);
    var latlngs = fixes.map(function (f) { return [f.lat, f.lng]; });
    L.polyline(latlngs, { color: '#3a2a08', weight: 9, opacity: 0.95 }).addTo(map);
    var line = L.polyline(latlngs, { color: '#ffb020', weight: 5 }).addTo(map);
    var mark = L.circleMarker(latlngs[0], { radius: 9, color: '#fff', weight: 2, fillColor: '#ffb020', fillOpacity: 1 }).addTo(map);
    if (latlngs.length > 1) map.fitBounds(line.getBounds().pad(0.25)); else map.setView(latlngs[0], 16);
    map.on('click', function (e) {
      if (!drivePlay) return;
      var hit = Drive.tapSeek(fixes, e.latlng.lat, e.latlng.lng, map.getZoom());
      if (!hit) { toast('Tap the route'); return; }
      seekDrive(hit.t, true);
    });
    map.on('dragstart', function () { if (drivePlay) drivePlay.follow = false; });
    setTimeout(function () { map.invalidateSize(); }, 80);
    return { map: map, mark: mark };
  }

  async function viewSession(sid, autoplay) {
    stopDrivePlay();
    var sd = await sessionData(sid); var m = sd.meta, rows = sd.rows, fixes = sd.gps || [];
    if (!m) { toast('Session not found'); return; }
    var el = $('#session-detail');
    var end = m.end || (rows.length ? rows[rows.length - 1].t : (fixes.length ? fixes[fixes.length - 1].t : m.start));
    if (end < m.start) end = m.start;
    var xs = rows.map(function (r) { return (r.t - m.start) / 1000; });
    var pids = (m.pids || []).filter(function (pid) { return PIDS.get(pid); });
    var speeds = (typeof Drive !== 'undefined' ? Drive.SPEEDS : [1, 2, 3, 4, 8, 16]);
    var html = '<div class="card"><div class="btn-row"><button class="btn small" id="sd-close">← Back</button><button class="btn small" id="sd-csv">Export CSV</button>' +
      (navigator.canShare ? '<button class="btn small" id="sd-share">Share</button>' : '') + '</div><h3 style="margin-top:10px">' + esc(m.name) + '</h3>' +
      '<div class="meta">' + rows.length + ' samples · ' + fmtDur(end - m.start) + (fixes.length ? ' · ' + fixes.length + ' GPS points' : ' · no GPS') + (m.vin ? ' · VIN ' + esc(m.vin) : '') + (m.gaps && m.gaps.length ? ' · ' + m.gaps.length + ' background gap(s): ' + m.gaps.map(function (g) { return g.seconds + 's'; }).join(', ') : '') + (rows.length > 1000 ? ' · charts downsampled for drawing (stats and CSV use all samples)' : '') + '</div>' +
      '<h2 style="margin-top:14px">Playback</h2>' +
      '<div id="play-map" class="drive-map' + (fixes.length ? '' : ' hidden') + '"></div>' +
      (fixes.length ? '<p class="hint">Tap the route to jump there and keep playing. Drag the map to look around.</p>' : '<p class="hint">This drive has no GPS track, so the map stays empty. Gauges still play back. New recordings save location while Record is on.</p>') +
      '<div class="tiles" id="play-gauges">' + pids.map(function (pid) {
        var d = PIDS.get(pid);
        return '<div class="tile"><div class="lbl">' + esc(d.short) + '</div><div><span class="val" id="pg-' + pid + '">--</span><span class="unit">' + esc(PIDS.unitFor(pid, settings.units)) + '</span></div></div>';
      }).join('') + '</div>' +
      '<input id="play-scrub" class="scrub" type="range" min="0" max="' + Math.max(0, Math.round(end - m.start)) + '" value="0" step="100">' +
      '<div class="stats"><span id="play-clock">0:00</span><span id="play-extra">1×</span></div>' +
      '<div class="btn-row"><button class="btn primary" id="play-toggle">Play</button><button class="btn" id="play-back">Rewind</button><button class="btn dir on" id="play-fwd">Forward</button><button class="btn small" id="play-follow">Follow</button></div>' +
      '<div class="btn-row">' + speeds.map(function (s) { return '<button class="btn small spd' + (s === 1 ? ' on' : '') + '" data-spd="' + s + '">' + s + '×</button>'; }).join('') + '</div>' +
      '<div class="btn-row"><button class="btn small" data-skip="-30000">−30s</button><button class="btn small" data-skip="-10000">−10s</button><button class="btn small" data-skip="10000">+10s</button><button class="btn small" data-skip="30000">+30s</button></div>' +
      '</div>';
    (m.pids || []).forEach(function (pid) {
      var d = PIDS.get(pid); if (!d) return;
      var ys = rows.map(function (r) { var v = r.v[pid]; return v == null ? null : PIDS.toDisplay(pid, v, settings.units).value; });
      var unit = PIDS.unitFor(pid, settings.units);
      var sm = Chart.summary(ys);
      html += '<div class="card chart-box"><div class="lbl"><b style="color:var(--text)">' + esc(d.name) + ' (' + esc(unit) + ')</b><span>min ' + PIDS.format(sm.min, unit) + ' · avg ' + PIDS.format(sm.avg, unit) + ' · max ' + PIDS.format(sm.max, unit) + '</span></div><canvas data-chart="' + pid + '"></canvas></div>';
    });
    el.innerHTML = html; el.classList.remove('hidden'); $('#session-list').classList.add('hidden');
    el.querySelectorAll('canvas[data-chart]').forEach(function (c) {
      var pid = c.dataset.chart;
      Chart.drawLine(c, xs, rows.map(function (r) { var v = r.v[pid]; return v == null ? null : PIDS.toDisplay(pid, v, settings.units).value; }));
    });
    var mounted = null;
    try { mounted = mountPlayMap(fixes); } catch (e) { log('warn', 'Map failed: ' + e.message); }
    drivePlay = { rows: rows, fixes: fixes, pids: pids, start: m.start, end: end, t: m.start, speed: 1, dir: 1, playing: false, follow: true, last: 0, raf: 0, map: mounted && mounted.map, mark: mounted && mounted.mark };
    paintDrive();
    $('#sd-close').onclick = function () { stopDrivePlay(); el.classList.add('hidden'); $('#session-list').classList.remove('hidden'); };
    $('#sd-csv').onclick = function () { exportCsv(sid); };
    var sh = $('#sd-share'); if (sh) sh.onclick = function () { exportCsv(sid, true); };
    $('#play-toggle').onclick = function () { if (drivePlay) setDrivePlaying(!drivePlay.playing); };
    function setDir(dir) {
      if (!drivePlay) return;
      drivePlay.dir = dir;
      $('#play-back').classList.toggle('on', dir < 0);
      $('#play-fwd').classList.toggle('on', dir > 0);
      paintDrive();
    }
    $('#play-back').onclick = function () { setDir(-1); };
    $('#play-fwd').onclick = function () { setDir(1); };
    var follow = $('#play-follow'); if (follow) follow.onclick = function () { if (drivePlay) { drivePlay.follow = true; paintDrive(); } };
    el.querySelectorAll('[data-spd]').forEach(function (b) {
      b.onclick = function () {
        if (!drivePlay) return;
        drivePlay.speed = +b.dataset.spd;
        el.querySelectorAll('[data-spd]').forEach(function (x) { x.classList.toggle('on', x === b); });
        paintDrive();
      };
    });
    el.querySelectorAll('[data-skip]').forEach(function (b) {
      b.onclick = function () { if (drivePlay) seekDrive(drivePlay.t + (+b.dataset.skip), drivePlay.playing); };
    });
    var scrub = $('#play-scrub');
    scrub.oninput = function () { if (drivePlay) { drivePlay.t = drivePlay.start + (+scrub.value); drivePlay.last = 0; paintDrive(); } };
    window.scrollTo(0, 0);
    if (autoplay) setDrivePlaying(true);
  }

  function csvPids(meta, rows) {
    var seen = {}, list = [];
    function add(p) { if (PIDS.get(p) && !seen[p]) { seen[p] = true; list.push(p); } }
    (meta.pids || []).forEach(add);
    (rows || []).forEach(function (r) { Object.keys(r.v || {}).forEach(add); });
    return list;
  }
  function buildCsv(meta, rows, units, gps) {
    var pids = csvPids(meta, rows);
    var withGps = gps && gps.length && typeof Drive !== 'undefined';
    var head = ['timestamp', 'elapsed_s'].concat(pids.map(function (p) { var d = PIDS.get(p); return d.name + ' (' + PIDS.unitFor(p, units) + ') [' + PIDS.code(p) + ']'; }));
    if (withGps) head.push('latitude', 'longitude');
    var q = function (s) { s = String(s); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    var lines = [head.map(q).join(',')];
    rows.forEach(function (r) {
      var cols = [new Date(r.t).toISOString(), ((r.t - meta.start) / 1000).toFixed(3)];
      pids.forEach(function (p) { var v = r.v[p]; cols.push(v == null ? '' : +PIDS.toDisplay(p, v, units).value.toFixed(3)); });
      if (withGps) { var f = Drive.fixAt(gps, r.t); cols.push(f ? f.lat.toFixed(6) : '', f ? f.lng.toFixed(6) : ''); }
      lines.push(cols.join(','));
    });
    return lines.join('\r\n');
  }
  window.__buildCsv = buildCsv; window.__csvPids = csvPids; window.__livePids = livePids; // for tests

  function csvFileName(meta) {
    var profile = String((meta && (meta.profile || meta.name)) || 'session').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'session';
    var d = new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    var ms = String(d.getMilliseconds());
    while (ms.length < 3) ms = '0' + ms;
    // Time first: Android Downloads cuts off the end of a long name, and the old name reused the session clock so a second save replaced the file.
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + ms + '_' + profile + '.csv';
  }
  window.__csvFileName = csvFileName;

  async function exportCsv(sid, share) {
    var sd = await sessionData(sid);
    var csv = buildCsv(sd.meta, sd.rows, settings.units, sd.gps);
    var fname = csvFileName(sd.meta);
    var blob = new Blob([csv], { type: 'text/csv' });
    if (share && navigator.canShare) {
      var file = new File([blob], fname, { type: 'text/csv' });
      if (navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file], title: fname }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    }
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = fname;
    document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    toast('Saved ' + fname);
  }

  // ---------------- Codes ----------------
  async function pauseLive() { var was = state.live && !state.recording; if (was) await stopLive(); return was; }

  $('#btn-read-dtc').onclick = async function () {
    if (!requireConn()) return;
    if (state.recording) { toast('Stop recording first'); return; }
    var resume = await pauseLive();
    $('#dtc-lists').innerHTML = '<div class="card">Reading…</div>';
    var mon = await state.obd.readMonitor();
    var d = await state.obd.readDtcs();
    var mil = $('#mil-line');
    if (mon) { mil.className = 'mil ' + (mon.mil ? 'on' : 'offc'); mil.textContent = (mon.mil ? 'Check engine light ON' : 'Check engine light off') + ' · ECU reports ' + mon.count + ' stored'; }
    var veh = (state.vin && /^(JA3|JA4|4A3|4A4|ML3|JMB|JMY)/.test(state.vin)) ? ' Mitsubishi' : '';
    var section = function (title, key, note) {
      var s = d[key];
      return '<div class="card"><h2>' + title + '</h2>' + (s.error ? '<div class="empty">Not available: ' + esc(s.error) + '</div>' :
        s.codes.length ? s.codes.map(function (c) {
          var meaning = DTC.describe(c);
          var faultName = meaning && meaning !== 'Manufacturer-specific code' ? meaning : '';
          var plain = DTC.meaning ? DTC.meaning(c) : '';
          if (!faultName && !plain) plain = 'No standard description for this code. Tap Look up to see what it means.';
          return '<div class="dtc"><div class="dtc-main"><div class="code">' + esc(c) + '</div>' +
            (faultName ? '<div class="desc">' + esc(faultName) + '</div>' : '') +
            (plain ? '<div class="mean">' + esc(plain) + '</div>' : '') +
            '</div><a target="_blank" rel="noopener" href="https://www.google.com/search?q=' + encodeURIComponent(c + ' OBD what does this code mean' + veh) + '">Look up ↗</a></div>';
        }).join('') : '<div class="empty">None</div>') + (note ? '<p class="hint">' + note + '</p>' : '') + '</div>';
    };
    $('#dtc-lists').innerHTML = section('Stored codes', 'stored', 'Confirmed faults. These usually turn the check-engine light on.') + section('Pending codes', 'pending', 'Failed once this drive, not confirmed yet. Do not replace a part on a pending code alone.') + section('Permanent codes', 'permanent', 'These stay until the car itself sees the test pass. A scan tool cannot delete them.');
    if (resume) startLive();
  };

  $('#btn-clear-dtc').onclick = async function () {
    if (!requireConn()) return;
    if (state.recording) { toast('Stop recording first'); return; }
    var ok = await confirmDlg('Clear codes?', 'This erases stored and pending codes, freeze frame data and resets all readiness monitors (the car will show "not ready" for emissions until a drive cycle completes). Engine should be OFF, key ON.', 'Clear codes');
    if (!ok) return;
    var resume = await pauseLive();
    try { var r = await state.obd.clearDtcs(); toast(r ? 'Codes cleared' : 'ECU did not confirm clear', 3000); } catch (e) { toast('Clear failed: ' + e.message); }
    if (resume) startLive();
    $('#btn-read-dtc').click();
  };

  $('#btn-freeze').onclick = async function () {
    if (!requireConn()) return;
    if (state.recording) { toast('Stop recording first'); return; }
    var resume = await pauseLive();
    var el = $('#freeze'); el.classList.remove('hidden'); el.innerHTML = 'Reading freeze frame…';
    var ff = null;
    try { ff = await state.obd.readFreezeFrame(); } catch (e) { log('warn', e.message); }
    if (!ff || !ff.dtc) {
      el.innerHTML = '<h2>Freeze frame</h2><div class="empty">No freeze frame stored (normal when there are only pending codes).</div>' +
        '<p class="hint">A freeze frame is a snapshot of sensor values at the moment a code is <b>confirmed and stored</b> (mode 03). Pending codes (mode 07) usually do not have one. Scroll here if you just tapped Freeze frame — the result is in this card, under the code lists.</p>';
      toast('No freeze frame stored (normal when there are only pending codes)', 5000);
    } else {
      el.innerHTML = '<h2>Freeze frame · ' + esc(ff.dtc) + '</h2><p class="desc">' + esc(DTC.describe(ff.dtc) || 'No published fault name for this code') + '</p>' +
        (DTC.meaning && DTC.meaning(ff.dtc) ? '<p class="mean">' + esc(DTC.meaning(ff.dtc)) + '</p>' : '') +
        '<table class="ff">' + Object.keys(ff.values).map(function (pid) {
        var d = PIDS.get(pid); var disp = PIDS.toDisplay(pid, ff.values[pid], settings.units);
        return '<tr><td>' + esc(d.name) + '</td><td>' + PIDS.format(disp.value, disp.unit) + ' ' + esc(disp.unit) + '</td></tr>';
      }).join('') + '</table>';
    }
    try { el.scrollIntoView({ behavior: 'auto', block: 'start' }); } catch (e) { /* ignore */ }
    if (resume) startLive();
  };

  // ---------------- Console ----------------
  var QUICK = ['ATI', 'ATRV', 'ATDPN', 'ATDP', '0100', '0101', '010C', '0105', '0902', '03', 'ATZ'];
  $('#con-quick').innerHTML = QUICK.map(function (c) { return '<button class="btn small mono" data-q="' + c + '">' + c + '</button>'; }).join('');
  $('#con-quick').querySelectorAll('[data-q]').forEach(function (b) { b.onclick = function () { sendManual(b.dataset.q); }; });
  /** v1.7.0: interlock for write-capable commands (Mode 04 and UDS 10/11/27/2E/2F/31/34/36/37). Cancel is the default. */
  function confirmWrite(cls) {
    return confirmDlg('Send a write / control command?',
      cls.cmd + ' is ' + cls.reason + '. It can change the vehicle: clear codes and readiness, reset or unlock a module, change coding, drive actuators or start reprogramming. ' +
      'A wrong command can disable functions or brick a module. This app has no undo. Only send it if you know exactly what it does. Engine off, key on, battery healthy.',
      'Send anyway');
  }
  function showDirty(on, cmds) {
    var b = $('#dirty-banner'); if (!b) return;
    if (on) { $('#dirty-cmds').textContent = (cmds || []).join(', '); b.classList.remove('hidden'); } else b.classList.add('hidden');
  }
  async function sendManual(cmd) {
    cmd = (cmd || '').trim().toUpperCase(); if (!cmd) return;
    if (!requireConn()) return;
    var cls = ELM.classifyCommand(cmd);
    if (cls.write) {
      log('warn', 'Console: ' + cls.cmd + ' is write-capable (' + cls.reason + '); asking for confirmation');
      if (!(await confirmWrite(cls))) { log('info', 'Console: ' + cls.cmd + ' cancelled, nothing sent'); toast('Not sent'); return; }
      log('warn', 'Console: user confirmed ' + cls.cmd);
    }
    try { var r = await state.session.send(cmd, 8000); log('info', 'Response: ' + JSON.stringify(r)); } catch (e) { log('warn', cmd + ': ' + e.message); }
    if (cls.atMutating && state.obd) {
      ELM.markDirty(state.obd.adapter, cls.cmd);
      log('warn', 'Console: ' + cls.cmd + ' changes adapter state; parser settings may no longer match. Re-run init, or Live will re-sync before polling.');
      showDirty(true, state.obd.adapter.dirtyCmds);
    }
  }
  window.__sendManual = sendManual; // for tests
  $('#btn-dirty-reinit').onclick = function () { if (state.connected) initElm(); };
  $('#con-send').onclick = function () { sendManual($('#con-input').value); $('#con-input').value = ''; };
  $('#con-input').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('#con-send').click(); });
  $('#con-clear').onclick = function () { logLines = []; scheduleConsole(); };
  $('#con-copy').onclick = async function () {
    var txt = 'OBD Scanner ' + APP_VERSION + ' log ' + new Date().toISOString() + '\nUA: ' + navigator.userAgent + '\n' + logLines.map(function (l) { return l.line; }).join('\n');
    try { await navigator.clipboard.writeText(txt); toast('Log copied'); } catch (e) {
      var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([txt], { type: 'text/plain' })); a.download = 'obd-log.txt'; a.click(); toast('Log downloaded');
    }
  };


  // ---------------- CVT probe (v1.7.1) ----------------
  var probeCtl = null;
  function probeCtx() {
    var info = (state.obd && state.obd.info) || {};
    return { app: APP_VERSION, ua: navigator.userAgent, info: { elm: info.elm, protocol: info.protocol, voltage: info.voltage, vin: state.vin } };
  }
  async function runProbe() {
    if (state.probing || state.labBusy) return;
    if (!requireConn()) return;
    if (state.recording) { toast('Stop recording first'); return; }
    if (state.live) { log('info', 'CVT probe: stopping Live first'); await stopLive(); }
    state.probing = true; probeCtl = { cancelled: false };
    $('#btn-probe').disabled = true; $('#btn-probe-cancel').classList.remove('hidden');
    $('#probe-summary').classList.add('hidden'); $('#btn-probe-copy').classList.add('hidden');
    var pg = $('#probe-progress'); pg.classList.remove('hidden'); pg.textContent = 'Starting…';
    setStatus('busy', 'CVT probe…');
    log('info', 'CVT probe started (read-only: AT setup + services 01 and 21; adapter is restored afterwards)');
    var rep = null;
    try {
      rep = await PROBE.run(state.obd, {
        log: log, version: APP_VERSION, control: probeCtl,
        onProgress: function (t, pct) { pg.textContent = t + (pct != null ? '  (' + pct + '%)' : ''); },
        onDirty: function () { showDirty(true, ['CVT probe restore incomplete']); },
        reinit: async function () { await initElm(); showDirty(false); }
      });
    } catch (e) { log('warn', 'CVT probe failed: ' + (e && e.message)); toast('Probe failed: ' + (e && e.message), 5000); }
    state.probing = false; probeCtl = null;
    $('#btn-probe').disabled = false; $('#btn-probe-cancel').classList.add('hidden'); pg.classList.add('hidden');
    if (rep) {
      var text = PROBE.formatReport(rep, probeCtx());
      state.lastProbe = text;
      try { localStorage.setItem('obd.probe.last', text); } catch (e) { /* ignore */ }
      log('info', 'CVT PROBE REPORT\n' + text);
      var sum = text.slice(0, text.indexOf('--- Full transcript'));
      var box = $('#probe-summary'); box.textContent = sum.trim(); box.classList.remove('hidden');
      $('#btn-probe-copy').classList.remove('hidden');
      toast(rep.aborted ? 'Probe stopped early: ' + rep.aborted : 'Probe done. Tap Copy probe report.', 4000);
    }
  }
  $('#btn-probe').onclick = runProbe;
  $('#btn-probe-cancel').onclick = function () { if (probeCtl) { probeCtl.cancelled = true; $('#probe-progress').textContent = 'Cancelling… restoring the adapter'; } };
  $('#btn-probe-copy').onclick = async function () {
    var txt = state.lastProbe; if (!txt) return;
    try { await navigator.clipboard.writeText(txt); toast('Probe report copied'); } catch (e) {
      var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([txt], { type: 'text/plain' })); a.download = 'cvt-probe-report.txt'; a.click(); toast('Probe report downloaded');
    }
  };
  window.__runProbe = runProbe; // for tests

  // ---------------- Lab (v1.7.3) ----------------
  function labSay(text) {
    var box = $('#lab-out'); if (!box) return;
    box.textContent = text || '';
    box.classList.toggle('hidden', !text);
    state.lastLab = text || '';
  }
  function labSnap() { return (typeof LAB !== 'undefined' && state.obd) ? LAB.snapshotAdapter(state.obd) : null; }
  async function runLab(fn) {
    if (state.labBusy || state.probing) return;
    if (!requireConn()) return;
    if (state.recording) { toast('Stop recording first'); return; }
    if (state.live) { log('info', 'Lab: stopping Live first'); await stopLive(); }
    state.labBusy = true;
    var before = labSnap();
    state.labBefore = before;
    $('#lab-revert').disabled = false;
    setStatus('busy', 'Lab…');
    try { await fn(before); }
    catch (e) { log('warn', 'Lab: ' + (e && e.message)); labSay('Lab failed: ' + (e && e.message)); toast('Lab failed: ' + (e && e.message), 5000); }
    state.labBusy = false;
    if (state.connected && state.transport) {
      var ntf = state.transport.activeNotifyUuid ? (' · RX ' + Transport.shortUuid(state.transport.activeNotifyUuid)) : '';
      setStatus('on', (state.transport.kind === 'mock' ? 'Demo · ' : '') + (state.transport.name || 'Connected') + ntf);
    }
  }
  $('#btn-lab-filter').onclick = function () {
    runLab(async function (snap) {
      log('info', 'Lab: receive-filter test (read-only)');
      var rep = await LAB.filterTest(state.obd, { log: log, snap: snap });
      labSay(rep.text);
      toast(rep.filterIgnored ? 'Dongle ignores ATCRA' : (rep.tcm7E9 ? '7E9 answered' : 'Filter test done'), 4000);
    });
  };
  $('#btn-lab-engine').onclick = function () {
    runLab(async function (snap) {
      log('info', 'Lab: engine service 21 sweep (read-only)');
      var rep = await LAB.engineSweep(state.obd, { log: log, snap: snap });
      labSay(rep.text);
      toast('Engine sweep done', 3000);
    });
  };
  $('#btn-lab-m8').onclick = function () {
    runLab(async function (snap) {
      log('info', 'Lab: Mode 08 supported tests (0800, read-only)');
      var rep = await LAB.mode08Supported(state.obd, { log: log, snap: snap });
      labSay(rep.text);
      var host = $('#lab-m8-tests');
      host.innerHTML = (rep.names || []).map(function (t) {
        return '<button class="btn small" data-m8="' + t.tid + '">Run ' + t.tid + '</button>';
      }).join('');
      host.querySelectorAll('[data-m8]').forEach(function (b) {
        b.onclick = function () { runMode8(b.dataset.m8); };
      });
      toast(rep.names && rep.names.length ? (rep.names.length + ' on-board test(s)') : 'No Mode 08 tests', 3000);
    });
  };
  async function runMode8(tid) {
    if (!requireConn()) return;
    var cls = ELM.classifyCommand('08' + tid);
    log('warn', 'Lab: 08' + tid + ' can start an on-board test; asking for confirmation');
    if (!(await confirmWrite(cls))) { log('info', 'Lab: 08' + tid + ' cancelled, nothing sent'); toast('Not sent'); return; }
    log('warn', 'Lab: user confirmed 08' + tid);
    await runLab(async function (snap) {
      var rep = await LAB.mode08Run(state.obd, tid, { log: log, snap: snap });
      labSay(rep.text);
    });
  }
  $('#btn-lab-snap').onclick = function () {
    if (!requireConn()) return;
    state.labBefore = labSnap();
    $('#lab-revert').disabled = false;
    var s = state.labBefore;
    var line = 'Snapshot ' + s.at + '\nHeader ' + (s.header ? s.header.tx + (s.header.rx ? ' / ' + s.header.rx : ' / no filter') : '?') +
      (s.headerKnown ? '' : ' (unknown)') + '\nTiming ATAT' + (s.timing ? s.timing.at : '?') + ' ATST' + (s.timing ? s.timing.st : '?') +
      '\nFlow control ' + (s.fc && s.fc.mode === 1 ? 'custom' : 'automatic') +
      '\nThis is the dongle, not the car. Revert sends those settings back. It does not undelete codes or undo a test that already ran.';
    labSay(line);
    log('info', 'Lab snapshot\n' + line);
    toast('Snapshot saved', 2000);
  };
  $('#lab-revert').onclick = function () {
    runLab(async function () {
      var snap = state.labBefore || state.labBaseline;
      log('info', 'Lab: revert dongle to ' + (state.labBefore ? 'the snapshot' : 'connect defaults'));
      var r = snap ? await LAB.restoreSnapshot(state.obd, snap) : await LAB.restoreDefaults(state.obd);
      showDirty(false);
      labSay('Revert (' + r.how + '): ' + (r.ok ? 'ok' : 'INCOMPLETE') + '\n' + (r.lines || []).join('\n') +
        '\nThe dongle is back to that adapter setup. Cleared codes, a Mode 08 test, and anything typed as Mode 10/11/2E are not undone.');
      toast(r.ok ? 'Dongle restored' : 'Restore incomplete — re-run init', 4000);
    });
  };
  $('#btn-lab-init').onclick = function () {
    if (!requireConn()) return;
    if (state.recording) { toast('Stop recording first'); return; }
    log('info', 'Lab: full re-init (ATZ and the normal setup)');
    initElm().then(function () { labSay('Full re-init finished. Adapter defaults are whatever init just set (7DF, no filter, ATAT1, ATST32).'); toast('Init done', 2500); }).catch(function (e) { toast('Init failed: ' + (e && e.message)); });
  };
  $('#btn-lab-copy').onclick = async function () {
    var txt = state.lastLab; if (!txt) return;
    try { await navigator.clipboard.writeText(txt); toast('Lab result copied'); } catch (e) {
      var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([txt], { type: 'text/plain' })); a.download = 'lab-result.txt'; a.click(); toast('Lab result downloaded');
    }
  };

  // ---------------- Utils & boot ----------------
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function fmtDur(ms) { var s = Math.floor(ms / 1000); var h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), ss = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(ss).padStart(2, '0'); }

  window.addEventListener('beforeunload', function (e) { if (state.recording) { flush('beforeunload'); e.preventDefault(); e.returnValue = ''; } });
  bindSettings(); renderProfileSelect(); renderTiles();
  if ($('#app-ver')) $('#app-ver').textContent = APP_VERSION;
  log('info', 'App loaded ' + APP_VERSION + '. Web Bluetooth ' + (Transport.BleTransport.isSupported() ? 'available' : 'NOT available'));
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(function () {});
  window.__app = { state: state, connect: connect, settings: settings, version: APP_VERSION };
})();
