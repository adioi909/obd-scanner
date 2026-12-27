# OBD Scanner (v1.8.2)

A Torque / Car Scanner-style OBD-II app that runs in **Chrome on Android** and talks to a
**Bluetooth LE ELM327-style dongle** over Web Bluetooth. Plain HTML/JS/CSS with no build step, installable as a PWA.

**User manual and tips:** see [MANUAL.md](MANUAL.md) in this repo, or open **Help** in the app header
(https://adioi909.github.io/obd-scanner/manual.html). The manual covers every tab, what the app can and cannot change
on the vehicle (Clear codes is Mode 04; a Lab Mode 08 test can also start an on-board test after you confirm it; neither has an undo), diagnosis tips, Bluetooth troubleshooting, and a reference for the 2013 Mitsubishi test car.

## v1.8.2 Confirmed disconnect and longer reconnect pause

Between failed connect attempts the app now waits for Android's `gattserverdisconnected` event (up to 3 s), then pauses 4 s, 5 s, and 6 s for each later retry before reconnecting. The Console log and the attempt summary show whether the disconnect event arrived or the wait hit its cap, and the pause used. The same ten variants still run in full; the time budget is now 4 minutes to fit the longer pauses. Cache `obd-scanner-v1.8.2`.

## v1.8.1 Full connect retries

Connecting runs the full attempt budget again (up to 10 attempts, about 90 seconds), in the same order as v1.7.9. The v1.8.0 early stop after three hangs is gone. The failure card still lists each attempt with Copy summary. Cache `obd-scanner-v1.8.1`.

## v1.8.0 Backups, readiness and calculated metrics

- **Logs:** Export all saves every session and snapshot to one JSON backup. Import backup adds only what is missing and never overwrites. The tab shows whether storage is persistent and how much is used. Saved drives show any 0–60 mph runs.
- **Connect:** the failure card lists each attempt with a Copy summary button. (The early stop added here was removed in v1.8.1.)
- **Codes:** readiness monitors for gasoline and diesel, and a one-tap Diagnostic snapshot (stored, pending and permanent codes, readiness, freeze frame, O2/lambda sample) that exports as JSON or CSV.
- **Live:** Est. MPG, fuel-trim drift and an auto-arming 0–60 mph timer. An unplug reminder appears after the engine has run and then stays off for 15 seconds (Settings, on by default).
- **Profiles:** optional vehicle label, saved onto each new recording, and optional slow PIDs read every 5 seconds.

Everything new is read-only. Cache `obd-scanner-v1.8.0`.

## v1.7.9 Record all sensors

Live has a **Record all sensors** switch under Record. Leave it off and a drive still logs only the profile you picked (Quick look, Air intake, Fuel trims, and the rest). Turn it on and the same drive also saves every other standard sensor the car supports, with the GPS track. The tiles stay on the profile so they keep moving. Experimental CVT requests are not added unless that profile is already selected. Cache `obd-scanner-v1.7.9`.

## v1.7.8 OpenStreetMap, no API key

The drive map uses the free OpenStreetMap tiles. No account and no API key. CARTO's dark tiles had started painting "API key required" across the map. Cache `obd-scanner-v1.7.8`.

## v1.7.7 Drive map and playback

Record saves the phone GPS with the gauges (Demo mode draws a practice route near San Marcos). Live shows the route while you record. Logs → **Play** replays the drive on the map with the gauges, at 1×, 2×, 3×, 4×, 8×, or 16×, forward or rewind, with −30s / +10s skips. Tap the route to jump there and keep playing. Map tiles need a signal; the track stays on the phone. Cache `obd-scanner-v1.7.7`.

## v1.7.6 What the code means

Read codes still shows the number and the standard name. Under that, common faults get a sentence. **P0420** says the bank 1 catalytic converter is not cleaning the exhaust, and that a pending code is not a reason to replace the converter. The lists are labeled Stored, Pending, and Permanent. Cache `obd-scanner-v1.7.6`.

## v1.7.5 Fault names

- Each stored, pending, and permanent code still shows the number (P0420). Under it is the fault name, for example “Catalyst efficiency below threshold (Bank 1)”. The name list covers the generic SAE codes plus the Mitsubishi-specific ones this car uses. A code with no published name says so, instead of repeating the number.

## v1.7.4 Saved logs and code numbers

- Each CSV download gets its own name, with the date and time first (`20261128_231145482_Quick_look.csv`), so a second save does not replace the file already in Downloads. The phone cuts off the end of a long name; the unique part stays visible.
- Stored, pending, and permanent codes show the SAE number (P0420) on its own line. A padded CAN reply is no longer shifted into a different description. On a CAN car the count byte is trusted.

## v1.7.3 Lab, after the CVT probe
The probe on the car (headers on, no receive filter) showed only 7E8. 7E1 answered neither `0100` nor any service 21 temperature request. `7E0 211A` did answer, so physical addressing works. v1.7.3 does not invent a CVT temperature.

- **Lab tab:** receive-filter test (`ATCRA7E8` must show the engine, `ATCRA7E0` must hide it, `ATCRA7E9` looks for the TCM), a raw engine service-21 sweep, and Mode 08 TID 00. Running a Mode 08 test asks first.
- **Revert dongle** restores the pre-action snapshot. It does not undo clear-codes, a finished on-board test, or a Console Mode 10/11/2E. Those last ones stay behind the existing confirm because they are not reversible from this clone.
- Live CVT waits ~3.2 s so this clone's late `NO DATA` (about 2.1–2.8 s) is not paired with the next command. Cache `obd-scanner-v1.7.3`.

## v1.7.2 CVT temperature read
The 2013 Lancer test (`ATSH7E1` / `ATCRA7E9`, then `2103`) came back NO DATA, and the sources do not agree on one formula. v1.7.2 does not guess a write and does not change the Bluetooth connect logic.

- **ScanGauge `2122`** (first data byte minus 55) is polled with the other read-only candidates. The Live tab shows a **CVT estimate** — the candidate closest to coolant, labelled with which formula it used.
- **Torque flow control** (`ATFCSH7E1`, `ATFCSD30080A`, `ATFCSM1`) is on only while a CVT request is in flight, then `ATFCSM0` is restored with the header and the normal timeout.
- If a CVT request is NO DATA with the receive filter on, it is **retried once with the filter cleared**. A timeout is not retried.
- The CVT probe now includes `2122`. Still services 01 and 21 only. Cache `obd-scanner-v1.7.2`.

## v1.7.1 CVT probe and CVT timeout
- **CVT Probe** (Console tab, `js/probe.js`): read-only sequence (AT setup, services 01 and 21) that checks whether the CVT TCM (7E1/7E9) answers with a long timeout, a functional 0100, 2107/2106/2133/2102/2103, a custom flow-control retry and the other module addresses. Shows a summary with candidate temperatures and **Copy probe report** (full raw replies, also saved as a log entry). Always restores `ATSH7DF`, `ATCRA`, `ATH0`, `ATAT1`, `ATST32`, `ATFCSM0` and re-runs init. Max about 60 s, Cancel supported.
- **CVT preset:** `ATAT0` + `ATSTFF` (setting: CVT timeout) while on 7E1, restored to `ATAT1` + `ATST32`; new (Exp) PIDs 2133, 2102, cubic, J-55; **Retry CVT** clears N/S.
- `ATST/ATAT/ATFC` count as adapter-mutating in the Console. BLE connect/retry state machine unchanged. Cache `obd-scanner-v1.7.1`. Backup: branches `v1.7.0-stable`, `gh-pages-v1.7.0`.

## v1.7.0 safety, long drives, background recovery, enhanced PIDs
- **Service worker hygiene:** precache is the app shell plus `manual.html` only; `.md`, `.pdf`, `.zip` and `GROK_BUILD_BRIEF.md` are never precached or runtime-cached. Cache `obd-scanner-v1.7.0`.
- **Console interlock:** commands starting with `04`, `10`, `11`, `27`, `2E`, `2F`, `31`, `34`, `36`, `37` need an explicit confirm (Cancel is the default). `ELM.classifyCommand()` in `js/elm.js`.
- **Dirty adapter state:** manual `ATZ/ATD/ATE/ATH/ATS/ATSP/ATSH/ATCAF/ATCRA` marks the adapter dirty (`ELM.markDirty`), shows a banner with Re-run init, and Live calls `Obd.resync()` before polling.
- **Charts / storage:** `Chart.lttb()` downsamples sessions over 1,000 samples to 500-800 drawn points; `Chart.summary()` gives min/avg/max from the full data. `Store.createRowBuffer()` writes in batches (25 samples / 3 s) and force-flushes on stop, hidden, pagehide and beforeunload.
- **Background:** on return to visible the wake lock is re-acquired; a stale in-flight command is dropped with `ElmSession.abortPending()` (and `clearQueue()` no longer leaves the pump stuck); `[BACKGROUND GAP: Xs]` is logged and stored in `meta.gaps`.
- **Enhanced PIDs:** `PIDS.ENHANCED` entries carry `request`, `txHeader`, `rxFilter`, `byteIndex` and `decode(dataBytes)`. `Obd.queryPids` groups them by header, sends one request per header+request, only sends `ATSH`/`ATCRA` when the target changes (tracked in `obd.adapter`), always restores `ATSH7DF` + `ATCRA`, and marks a PID N/S after 3 consecutive failures. Experimental preset **Mitsubishi CVT (Experimental)**: `ATSH7E1`, `ATCRA7E9`, `2103`; N = data byte 13; main formula is the JF011E 5th-order polynomial, with N-55 and raw N alongside (sources and caveats in MANUAL.md section 17).
- BLE connect/retry state machine unchanged.

## v1.6.1 freeze frame empty state and Help
v1.6 already worked on the car. After a recorded Quick look session, Read codes and Freeze frame are
blocked with "Stop recording first" until you stop (a toast reports how many samples were saved).
Read codes found pending P0420 and 0 stored. Freeze frame is only stored with a confirmed (Mode 03)
code, so a pending-only P0420 usually has none — in v1.6 the "Reading freeze frame..." card could look
like nothing appeared. v1.6.1 shows a clear empty message: "No freeze frame stored (normal when there
are only pending codes)," plus a toast, and scrolls that card into view. A Help link in the header
opens the user manual.


## v1.6 live gauges and profile switching
v1.5 connected cleanly on the car, but live data only updated RPM. The poll loop captured the PID list once at "Start live" and never rebuilt it, so switching to Quick look or Air intake still polled the previous profile (the O2 / Catalyst supported subset: 0C, 15, 06, 07). Only RPM (0C) exists on those other screens, so every other tile stayed at "--". The replies themselves were fine (`410C0B0C`, `41151C80`, `410680`, `410781`, including one split `41151C8` + `1\r\r>`).

v1.6 rebuilds the poll list on every cycle from the selected profile (filtered to supported PIDs), so a mid-live profile change takes effect on the next request. Record stores a copy of every decoded value and grows the session PID list as new ones appear; CSV columns are the union of the session PIDs and every key actually recorded.

## v1.5 persistent connect (intermittent first-op hang)
On the real dongle (Realtek RTL8773BFR clone) the first GATT operation after discovery **hangs intermittently**, whichever characteristic is touched first (v1.3 got through on a later reconnect; v1.4 hung on ffea, fff1, ffea and a write in one run). A hung op wedges the whole link (even writes hang) until you disconnect, so channel order is not the fix. v1.5 instead keeps reconnecting and varies what it does:

- **Up to 10 attempts / ~90 s** (since v1.8.2: about 2 to 3 minutes, 4 minute budget), with a visible counter ("Connecting… attempt 4/10") and a **Cancel** button. Hang timeouts are ~4 s (a hang never recovers, so fail fast and reconnect fresh).
- **Ten variants**, cycled: which notify characteristic goes first (ffea/fff1), settle delay after connect before the first op (400 / 1500 / 3000 ms), discovery with `getPrimaryServices()` or directly `getPrimaryService('fff0')`, diagnostics (`getDescriptors` / `getDescriptor(0x2902)`) on or off, and one write-first variant. Wait after disconnect before reconnecting grew 1 s / 1.5 s / 2 s / 3 s so the dongle's own BLE stack can reset (since v1.8.2: wait for the disconnect event, then 4 s / 5 s / 6 s).
- If one notify characteristic subscribes and the next one hangs, the following attempt puts the one that worked first and keeps the other in reserve (init subscribes it only if no RX arrives).
- Every attempt logs its variant, settle, discovery mode, diagnostics on/off and the result. The **winning variant is stored in localStorage** (`obd.bleVariant`) and tried first next time.

## v1.4 live data and a faster connect
v1.3 connected on the real 2013 Mitsubishi (ELM327 v1.5, ISO 15765-4 CAN 11/500, 39 PIDs). The working BLE recipe is: subscribe **ffea first, then fff1**, and listen on **fff1** (writes go to fff2 with writeWithoutResponse). v1.4 does that on the first attempt instead of burning a 5s fff1 hang plus a 12s ATZ timeout on the wrong channel. Rotation and write-first stay as fallbacks. If a later subscribe hangs after an earlier one succeeded, the next reconnect retries only the characteristic that worked.

Live gauges showed "--" while the read counter climbed at about 0.5 Hz. Multi-PID requests (for example `010C0D05044211`) were waiting until the 1500ms command timeout and then **skipping** the single-PID fallback, so every tile stayed empty. v1.4 always falls back to single-PID requests (and drops the fast-response `1` suffix if that is the problem) when a multi-PID reply times out, returns NO DATA/?, or does not decode, and it logs every live request/response (for example `Live 010C0D05044211 -> TIMEOUT (no RX)`). Init also sends `ATAL` so long ISO-TP replies are allowed.

Pull-to-refresh is disabled (`overscroll-behavior: none`) so a swipe cannot reload the page and drop the GATT session. After an unexpected disconnect the previous GATT link is cleaned up and the app waits briefly before the next connect.

## v1.3 stuck-subscribe handling
Some dongles hang `startNotifications` (the CCCD write, which can also trigger bonding). v1.3 rotates strategies across up to 3 reconnects: (0) fff1 first, 5s; (1) **ffea first**, 10s; (2) fff1 first, 15s; (3) **write-first**: attach listeners, write `ATZ`, then startNotifications. The UI status says "possible pairing prompt - check phone" while it waits. Before each subscribe it logs full characteristic properties, descriptors (is there a CCCD 2902?) and readValue if the characteristic is readable. "Forget and re-pick device" (Connect tab) drops the browser's saved device permission so the picker starts clean.

## v1.2 Bluetooth reliability (Android GATT rules)
Android allows exactly **one** outstanding GATT operation per device. v1.1 subscribed to two notify characteristics in parallel, which made one fail instantly and the other hang, and the hung op then blocked every later write. v1.2:

- **One GATT queue.** Every GATT call (connect, discovery, startNotifications, writes) goes through a single serialized chain with a per-op timeout.
- **Sequential subscribe.** 400ms after connect, subscribe **fff1 first** (retry once after 500ms on failure). `ffea` is held in reserve and only subscribed if the adapter gives no RX at all, or fff1 cannot be enabled.
- **Hung op = poisoned link.** A timed-out GATT op is never followed by more GATT calls. The app disconnects, waits 1s, reconnects, rediscovers and resubscribes (max 2 attempts), then retries. If that fails the link is declared dead, the queue is aborted and the status shows "Bluetooth link failed". Init does not spray commands into a dead link.
- **"Already in progress" = busy.** Wait with backoff (150/300/600/1000/1500 ms) and retry the same op. It is never counted as no-RX and never switches write mode.
- **Write mode.** Prefers writeWithoutResponse. It switches (once, not per command) only if a write throws/hangs before any RX has ever arrived, after the reconnect, or once during init if the adapter is completely silent.
- **Settings:** BLE notify characteristic (Auto / fff1 only / ffea only) and write mode (Auto / with response / without response), applied on the next connect.

## Use
1. Open the site in Chrome on the phone (it has to be HTTPS for Web Bluetooth). Allow Bluetooth and Nearby devices.
2. Close Torque / Car Scanner. A BLE dongle only talks to one app at a time.
3. **Connect** tab, then **Connect dongle**, then pick `OBDII`. If it isn't listed, use **Show all Bluetooth devices**.
4. **Live**: pick a profile and tap Start live. **Record** saves a session (the screen stays awake while it records).
5. **Logs**: view the charts or export a session to CSV (or Share it to Gmail, Drive or Sheets).
6. **Codes**: read stored, pending and permanent codes, view the freeze frame, and clear codes (it asks you to confirm first).
7. **Console**: shows the raw TX/RX traffic and lets you type manual commands. Use **Copy log** to send it for debugging.
8. **Demo mode** runs against a simulated ELM327 and car, so no hardware is needed.

If live data stalls on a real car, turn off *Multi-PID requests* and *Fast response* in Settings and reconnect.

## Architecture
| File | Role |
|---|---|
| `js/elm.js` | Pure ELM327 response parsing: cleans prompt, echo and `SEARCHING...`, detects errors, handles ISO-TP multi-frame (`014` / `0:` `1:`), multi-PID and multi-ECU responses, supported-PID bitmasks, and VIN. |
| `js/pids.js` | Mode 01 PID library (formulas, units, ranges, categories), imperial/metric conversion, preset profiles. |
| `js/dtc.js` | DTC decoding for modes 03/07/0A (CAN count byte and legacy padded formats), MIL status, short descriptions. |
| `js/transport.js` | `BleTransport` (Web Bluetooth with the serialized GATT queue and reconnect logic described above; known services FFF0, FFE0, 18F0, E7810A71 (Vlink), Nordic UART, AE30, FF00, FFB0, then any notify+write pair), `MockTransport` (simulated ELM and car), `ElmSession` (serialized command queue that waits for the `>` prompt, with timeouts). |
| `js/obd.js` | High-level operations: init (`ATZ ATE0 ATL0 ATS0 ATH0 ATAT1 ATSPx 0100 ATDPN ATRV`), supported PIDs, VIN (0902), DTCs, clear (04), batched PID polling with automatic fallback, freeze frame (mode 02). |
| `js/storage.js` | Settings and profiles in localStorage. Recorded sessions in IndexedDB (`sessions` + `rows`), flushed every 2 s while recording. |
| `js/chart.js` | Dependency-free canvas line chart. |
| `js/app.js` | UI controller (tabs, live tiles, recording, logs, profile editor, codes, console). |
| `sw.js`, `manifest.webmanifest` | PWA. Network-first, so it updates when online and still works offline. |

Recorded values are stored in metric. Unit conversion happens at display and CSV-export time.

## Adding a PID
Add one entry to `DEFS` in `js/pids.js`:
```js
{ pid: '5C', name: 'Engine oil temperature', short: 'Oil temp', bytes: 1, unit: '°C', kind: 'temp',
  min: -40, max: 160, cat: 'Temperatures', f: function (A) { return A - 40; } },
```
`bytes` must match what the ECU returns, because multi-PID responses are split using it. `kind` picks the imperial conversion
(`temp`, `speed`, `pressure`, `flow`, `distance`, `volume_rate`, `none`). The PID then shows up in the profile editor
automatically. Add a mock value in `MockTransport.prototype._pidData` (and to `MockTransport.SUPPORTED`) to see it in Demo mode.
Manufacturer mode 21/22 PIDs go in `ENHANCED` in `js/pids.js` (request, txHeader, rxFilter, decode). They are read-only.

## Tests
```
node --test tests/core.test.js tests/ble.test.js tests/v17.test.js   # parsing, PIDs, DTCs, queue, mock dongle, fake Android GATT stack (tests/fake-gatt.js)
npm i --no-save puppeteer-core && node tests/e2e-mock.js [url]   # headless Chrome run in Demo mode
```

## Run locally
`python3 -m http.server 8080`, then open http://localhost:8080. localhost counts as a secure context, so Web Bluetooth works on desktop Chrome too.
