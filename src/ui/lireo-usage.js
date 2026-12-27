/* ABGELEITET aus packages/lireo-kit/src/usage.js (sha256 39b6e380e2e79439…) – nicht von Hand ändern.
 * Neu erzeugen: node packages/lireo-kit/tools/export-usage.mjs esm <ziel> */
/**
 * Lireo-Zaehler (docs/PLAN Nutzungsstatistik): anonyme Aufrufe und wenige Ereignisse, gesammelt und gebuendelt gesendet.
 * BEWUSST ES5 und ohne Import: dieselbe Datei laeuft in den Kit-Labs (Vite) und - als Kopie ueber
 * tools/export-usage.mjs - in Trak, OsciLab (Safari 9), EnergyLab und Lernspiel.
 *
 * Datenschutz (nicht aufweichen):
 *  - keine Cookies, kein Kennzeichen im Speicher; gelesen/geschrieben wird nur der vom Nutzer gesetzte Abschalter
 *    `lireo.messung-aus` (unbedingt erforderlich im Sinn von § 25 TDDDG);
 *  - nie Query oder Fragment senden (sie tragen Lab-Zustand und Lehrkraft-Links) - ein Fragment zaehlt nur als `link`;
 *  - keine Fenstergroesse, kein Touch, keine Sprache: den Geraetetyp leitet der Server grob ab und verwirft den User-Agent;
 *  - offline wird nichts gepuffert, fehlgeschlagene Sendungen verfallen;
 *  - ohne Endpunkt oder mit gesetztem Abschalter ist alles ein No-op.
 * Server: website/api/hit.php (Whitelist der Ereignisse, nur Tagesaggregate).
 */
export var USAGE_ENDPOINT_PROD = 'https://lireo.de/api/hit.php';
export var USAGE_OPT_OUT_KEY = 'lireo.messung-aus';
export var USAGE_EVENTS = ['aufruf', 'modul', 'niveau', 'dauer', 'kachel', 'link', 'teilen', 'vollbild', 'export', 'buehne-hell', 'feedback', 'fehler'];
var MAX_PER_SEND = 30;
var MAX_ERRORS = 3;
var FLUSH_MS = 60000;
var MIN_DURATION_MS = 3000;
var PLAIN = ['link', 'teilen', 'vollbild', 'export', 'buehne-hell', 'feedback', 'fehler'];

function safeStorage() {
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (e) { return null; }
}

/** Nur Pfad (ohne ? und #): Fragmente und Query tragen Zustand/Lehrkraft-Links und gehoeren nicht in die Statistik. */
export function usagePath(loc) {
  var p = (loc && loc.pathname) || '/';
  p = String(p).slice(0, 120);
  return /^\/[A-Za-z0-9._\/-]*$/.test(p) ? p : '/';
}

/** Klasse der sichtbaren Nutzungsdauer: '<1' | '1-5' | '5-15' | '15-45' | '>45' (Minuten). */
export function durationClass(ms) {
  var m = ms / 60000;
  if (m < 1) return '<1';
  if (m < 5) return '1-5';
  if (m < 15) return '5-15';
  if (m < 45) return '15-45';
  return '>45';
}

export function isOptedOut(storage) {
  var s = storage || safeStorage();
  try { return !!s && s.getItem(USAGE_OPT_OUT_KEY) === '1'; } catch (e) { return false; }
}

/** Schaltet die Messung fuer dieses Geraet aus (true) oder wieder ein (false). */
export function setUsageOptOut(off, storage) {
  var s = storage || safeStorage();
  try {
    if (!s) return false;
    if (off) s.setItem(USAGE_OPT_OUT_KEY, '1');
    else if (s.removeItem) s.removeItem(USAGE_OPT_OUT_KEY);
    else s.setItem(USAGE_OPT_OUT_KEY, '0');
    return true;
  } catch (e) { return false; }
}

/** Werte vorpruefen (spiegelt die Server-Whitelist; der Server prueft trotzdem). Liefert '' fuer ereignisse ohne Wert, null = verwerfen. */
export function cleanValue(name, value) {
  if (USAGE_EVENTS.indexOf(name) < 0) return null;
  if (PLAIN.indexOf(name) >= 0) return '';
  var v = value === undefined || value === null ? '' : String(value);
  if (name === 'aufruf') return /^\/[A-Za-z0-9._\/-]{0,119}$/.test(v) ? v : '/';
  if (name === 'modul') { v = v.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40); return v ? v : null; }   // rohe Modul-IDs ('a_b', 'a/b') werden zum Slug
  if (name === 'niveau') return /^(einfach|erweitert|vertiefung|frei)$/.test(v) ? v : null;
  if (name === 'dauer') return /^(<1|1-5|5-15|15-45|>45)$/.test(v) ? v : null;
  if (name === 'kachel') return /^[a-z]{3,20}$/.test(v) ? v : null;
  return null;
}

/** Baut die Sendungen (je hoechstens 30 Ereignisse) aus einer Zaehlerliste [[name, wert, anzahl], ...]. */
export function buildBatches(opts, list) {
  var out = [], i = 0;
  while (i < list.length) {
    out.push({ app: opts.app, version: opts.version ? String(opts.version).slice(0, 20) : '', ev: list.slice(i, i + MAX_PER_SEND) });
    i += MAX_PER_SEND;
  }
  return out;
}

function beaconSend(endpoint, payload, done) {
  var body = JSON.stringify(payload);
  try {
    if (typeof navigator !== 'undefined' && navigator.sendBeacon && typeof Blob !== 'undefined') {
      if (navigator.sendBeacon(endpoint, new Blob([body], { type: 'text/plain;charset=UTF-8' }))) { if (done) done('ok'); return; }
    }
  } catch (e) { /* weiter mit XHR */ }
  try {
    var x = new XMLHttpRequest();
    x.open('POST', endpoint, true);
    x.setRequestHeader('Content-Type', 'text/plain;charset=UTF-8');
    x.timeout = 8000;
    x.onload = function () { if (done) done(x.status >= 200 && x.status < 300 ? 'ok' : 'drop'); };
    x.onerror = x.ontimeout = function () { if (done) done('drop'); };
    x.send(body);
  } catch (e2) { if (done) done('drop'); }
}

/**
 * o: { app, version, endpoint, send?, storage?, now?, location?, listen? }
 * Liefert { start, event, flush, stop, enabled }. `start()` zaehlt den Aufruf (und `link`, wenn ein Fragment vorhanden ist).
 */
export function createUsage(o) {
  var endpoint = o && o.endpoint;
  var send = (o && o.send) || beaconSend;
  var now = (o && o.now) || function () { return new Date().getTime(); };
  var loc = (o && o.location) || (typeof location !== 'undefined' ? location : null);
  var counts = {}, order = [], errors = 0, last = {}, visibleSince = now(), visibleMs = 0, started = false, timer = 0, stopped = false;
  var hooks = [];

  function enabled() { return !!endpoint && !stopped && !isOptedOut(o && o.storage); }

  function event(name, value) {
    if (!enabled()) return;
    var v = cleanValue(name, value);
    if (v === null) return;
    if ((name === 'modul' || name === 'niveau') && last[name] === v) return;   // gleiches Modul/Niveau nicht doppelt zaehlen
    last[name] = v;
    var k = name + '\u0001' + v;
    if (!counts[k]) { counts[k] = [name, v, 0]; order.push(k); }
    counts[k][2]++;
  }

  function flush() {
    if (!order.length) return;
    var list = [], i;
    for (i = 0; i < order.length; i++) list.push(counts[order[i]]);
    counts = {}; order = [];
    if (!enabled()) return;
    var batches = buildBatches({ app: o.app, version: o.version }, list);
    for (i = 0; i < batches.length; i++) send(endpoint, batches[i]);
  }

  function pause() {
    if (visibleSince) { visibleMs += now() - visibleSince; visibleSince = 0; }
    if (visibleMs >= MIN_DURATION_MS) event('dauer', durationClass(visibleMs));
    visibleMs = 0;
    flush();
  }
  function resume() { if (!visibleSince) visibleSince = now(); }

  function listen(target, type, fn) {
    if (!target || !target.addEventListener) return;
    target.addEventListener(type, fn, false);
    hooks.push([target, type, fn]);
  }

  function start() {
    if (started) return;
    started = true;
    event('aufruf', usagePath(loc));
    if (loc && ((loc.hash && String(loc.hash).length > 1) || (loc.search && String(loc.search).length > 1))) event('link');
    if (o && o.listen === false) return;
    if (typeof window === 'undefined') return;
    listen(document, 'visibilitychange', function () { if (document.visibilityState === 'hidden') pause(); else resume(); });
    listen(window, 'pagehide', pause);
    listen(window, 'error', function () { if (errors < MAX_ERRORS) { errors++; event('fehler'); } });
    timer = setInterval(flush, FLUSH_MS);
  }

  function stop() {
    pause();
    stopped = true;
    for (var i = 0; i < hooks.length; i++) hooks[i][0].removeEventListener(hooks[i][1], hooks[i][2], false);
    hooks = [];
    if (timer) clearInterval(timer);
  }

  return { start: start, event: event, flush: flush, stop: stop, enabled: enabled, pause: pause, resume: resume };
}
