/* Drive playback math: GPS track, gauge sample at a time, tap-to-seek, speed steps.
   No DOM and no Leaflet here so the timing rules can be tested without a map. */
(function (root) {
  'use strict';
  var SPEEDS = [1, 2, 3, 4, 8, 16];

  /** Last sample at or before t. Before the first sample, returns 0. Empty → -1. */
  function indexAt(points, t) {
    if (!points || !points.length) return -1;
    if (t <= points[0].t) return 0;
    var lo = 0, hi = points.length - 1;
    while (lo < hi) {
      var mid = (lo + hi + 1) >> 1;
      if (points[mid].t <= t) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  function rowAt(rows, t) {
    var i = indexAt(rows, t);
    return i < 0 ? null : rows[i];
  }

  /** Position along the track at time t, interpolated between GPS fixes. */
  function fixAt(fixes, t) {
    if (!fixes || !fixes.length) return null;
    if (t <= fixes[0].t) return fixes[0];
    var i = indexAt(fixes, t);
    var a = fixes[i], b = fixes[i + 1];
    if (!b || t >= fixes[fixes.length - 1].t) return fixes[fixes.length - 1];
    var span = b.t - a.t;
    var u = span > 0 ? (t - a.t) / span : 0;
    return {
      t: t,
      lat: a.lat + (b.lat - a.lat) * u,
      lng: a.lng + (b.lng - a.lng) * u,
      spd: a.spd == null || b.spd == null ? (a.spd != null ? a.spd : b.spd) : a.spd + (b.spd - a.spd) * u,
      head: a.head,
      acc: a.acc
    };
  }

  function haversine(a, b) {
    var R = 6371000;
    var p1 = a.lat * Math.PI / 180, p2 = b.lat * Math.PI / 180;
    var dphi = (b.lat - a.lat) * Math.PI / 180;
    var dl = (b.lng - a.lng) * Math.PI / 180;
    var s = Math.sin(dphi / 2) * Math.sin(dphi / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  function nearestFix(fixes, lat, lng) {
    if (!fixes || !fixes.length) return null;
    var best = fixes[0], bestD = Infinity;
    for (var i = 0; i < fixes.length; i++) {
      var d = haversine(fixes[i], { lat: lat, lng: lng });
      if (d < bestD) { bestD = d; best = fixes[i]; }
    }
    return { fix: best, meters: bestD };
  }

  /** Tap counts only when it is near the route at the current zoom (about a finger's width). */
  function tapSeek(fixes, lat, lng, zoom) {
    var hit = nearestFix(fixes, lat, lng);
    if (!hit) return null;
    var mpp = 156543.03 * Math.cos(lat * Math.PI / 180) / Math.pow(2, zoom || 15);
    var limit = Math.max(80, mpp * 56);
    if (hit.meters > limit) return null;
    return hit.fix;
  }

  function clampTime(t, start, end) {
    if (t < start) return start;
    if (t > end) return end;
    return t;
  }

  /** Move the playhead. edge is 'start' or 'end' when it hits a wall. */
  function advance(t, dtMs, speed, dir, start, end) {
    var n = t + dtMs * (speed || 1) * (dir < 0 ? -1 : 1);
    var edge = n < start ? 'start' : n > end ? 'end' : '';
    return { t: clampTime(n, start, end), edge: edge };
  }

  function nextSpeed(cur) {
    var i = SPEEDS.indexOf(cur);
    if (i < 0) return SPEEDS[0];
    return SPEEDS[Math.min(SPEEDS.length - 1, i + 1)];
  }

  /**
   * Demo route so a simulated recording still has a map. A rectangle near San Marcos, TX.
   * One side is 40 s, about 35 mph. elapsedMs is time since the recording started.
   */
  function demoFix(elapsedMs) {
    var lat0 = 29.8833, lng0 = -97.9414;
    var leg = 40, dLat = 0.008, dLng = 0.010;
    var u = ((elapsedMs || 0) / 1000) % (leg * 4);
    if (u < 0) u += leg * 4;
    var side = Math.floor(u / leg);
    var f = (u - side * leg) / leg;
    var lat = lat0, lng = lng0, head = 90;
    if (side === 0) { lng = lng0 + dLng * f; head = 90; }
    else if (side === 1) { lng = lng0 + dLng; lat = lat0 + dLat * f; head = 0; }
    else if (side === 2) { lng = lng0 + dLng * (1 - f); lat = lat0 + dLat; head = 270; }
    else { lat = lat0 + dLat * (1 - f); lng = lng0; head = 180; }
    return { lat: lat, lng: lng, spd: 15.6, head: head, acc: 8, demo: true };
  }

  var api = {
    SPEEDS: SPEEDS, indexAt: indexAt, rowAt: rowAt, fixAt: fixAt, haversine: haversine,
    nearestFix: nearestFix, tapSeek: tapSeek, clampTime: clampTime, advance: advance,
    nextSpeed: nextSpeed, demoFix: demoFix
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Drive = api;
})(this);
