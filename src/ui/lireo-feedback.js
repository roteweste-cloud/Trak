/* ABGELEITET aus packages/lireo-kit/src/feedback.js (sha256 a81d1ee437454c7b…) – nicht von Hand ändern.
 * Neu erzeugen: node packages/lireo-kit/tools/export-feedback.mjs esm <ziel> */
/**
 * Lireo-Feedback (docs/DESIGN.md 4.4): Knopf oben rechts im Kopf + Dialog (Sterne, Art, kurzer Text).
 * BEWUSST ES5 und ohne Import: dieselbe Datei laeuft in den Kit-Labs (Vite) und - als Kopie ueber
 * tools/export-feedback.mjs - in Trak, OsciLab (Safari 9), EnergyLab und Lernspiel.
 * Gestaltung: nur Klassen `.lr-*` und `.lr-fb-*` aus theme.css. Der Server (website/api/feedback.php) kennt keine
 * personenbezogenen Daten: kein Name, keine Adresse, keine IP. Mitgesendet wird nur, was in buildPayload steht.
 */
export var FEEDBACK_ENDPOINT_PROD = 'https://lireo.de/api/feedback.php';
export var FEEDBACK_MAX = 1000;
export var FEEDBACK_KINDS = [
  { id: 'lob', label: 'Lob' },
  { id: 'wunsch', label: 'Wunsch' },
  { id: 'verbesserung', label: 'Verbesserung' },
  { id: 'fehler', label: 'Fehler' }
];
export var FEEDBACK_ICON = 'M5.5 4h13A1.5 1.5 0 0 1 20 5.5v9a1.5 1.5 0 0 1-1.5 1.5H11l-4 4v-4H5.5A1.5 1.5 0 0 1 4 14.5v-9A1.5 1.5 0 0 1 5.5 4ZM8 9h8M8 12h5';
var STAR = 'M12 3.2l2.6 5.5 6 .8-4.4 4.2 1.1 6-5.3-2.9-5.3 2.9 1.1-6L3.4 9.5l6-.8Z';
var CLOSE = 'M6 6l12 12M18 6 6 18';

/** Nur Pfad (ohne ? und #): Fragmente und Query tragen Zustand/Lehrkraft-Links und gehoeren nicht ins Feedback. */
export function pagePath(loc) {
  var p = (loc && loc.pathname) || '/';
  return String(p).slice(0, 120);
}

export function deviceClass(width, touch) {
  if (width < 600) return 'phone';
  if (width < 1100 && touch) return 'tablet';
  return 'desktop';
}

/** Baut die Nutzlast. `form` = { kind, rating, text, website }. Liefert null, wenn nichts Sinnvolles drinsteht. */
export function buildPayload(opts, form, env) {
  env = env || {};
  var text = String(form.text || '').replace(/^\s+|\s+$/g, '').slice(0, FEEDBACK_MAX);
  var rating = form.rating >= 1 && form.rating <= 5 ? Math.floor(form.rating) : null;
  if (!rating && text.length < 3) return null;
  var ctx = {};
  try { if (opts.context) ctx = opts.context() || {}; } catch (e) { ctx = {}; }
  return {
    app: opts.app,
    version: opts.version ? String(opts.version).slice(0, 20) : '',
    kind: form.kind || 'verbesserung',
    rating: rating,
    text: text,
    page: String(ctx.page || opts.page || pagePath(env.location)).slice(0, 120),
    modul: ctx.modul ? String(ctx.modul).slice(0, 60) : '',
    niveau: ctx.niveau ? String(ctx.niveau).slice(0, 30) : '',
    device: deviceClass(env.width || 1024, !!env.touch),
    viewport: (env.width || 0) + 'x' + (env.height || 0),
    stage: env.stage === 'light' ? 'light' : 'dark',
    website: form.website || ''
  };
}

/* ───────────── Warteschlange (offline) ───────────── */

function qRead(opts) {
  try {
    var v = JSON.parse(opts.storage.getItem(opts.queueKey) || '[]');
    return v instanceof Array ? v : [];
  } catch (e) { return []; }
}
function qWrite(opts, q) {
  try { opts.storage.setItem(opts.queueKey, JSON.stringify(q.slice(-20))); } catch (e) { /* voll oder gesperrt */ }
}

function withDefaults(o) {
  var s = null;
  try { s = typeof localStorage !== 'undefined' ? localStorage : null; } catch (e) { s = null; }
  var r = {};
  for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) r[k] = o[k];
  r.storage = o.storage || s || { getItem: function () { return null; }, setItem: function () {} };
  r.queueKey = o.queueKey || (String(o.app || 'lireo').toLowerCase() + '.feedback-queue');
  r.post = o.post || xhrPost;
  return r;
}

export function queueLength(opts) { return qRead(withDefaults(opts)).length; }

/** Ergebnis an `done`: 'ok' | 'retry' (Netz/Server) | 'reject' (Server lehnt die Eingabe ab, nicht wiederholen). */
function xhrPost(endpoint, payload, done) {
  var x;
  try {
    x = new XMLHttpRequest();
    x.open('POST', endpoint, true);
    x.setRequestHeader('Content-Type', 'text/plain;charset=UTF-8');
    x.timeout = 12000;
    x.onload = function () {
      done(x.status >= 200 && x.status < 300 ? 'ok' : (x.status >= 400 && x.status < 500 && x.status !== 429 ? 'reject' : 'retry'));
    };
    x.onerror = x.ontimeout = function () { done('retry'); };
    x.send(JSON.stringify(payload));
  } catch (e) { done('retry'); }
}

export function flushFeedbackQueue(o) {
  var opts = withDefaults(o);
  if (!opts.endpoint) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  var q = qRead(opts), rest = [], i = 0;
  if (!q.length) return;
  qWrite(opts, []);
  (function next() {
    if (i >= q.length) { if (rest.length) qWrite(opts, rest.concat(qRead(opts))); return; }
    var p = q[i++];
    opts.post(opts.endpoint, p, function (res) { if (res === 'retry') rest.push(p); next(); });
  })();
}

/** Sendet oder reiht ein. `cb(res)`: 'sent' | 'queued' | 'reject'. */
export function submitFeedback(o, payload, cb) {
  var opts = withDefaults(o);
  opts.post(opts.endpoint, payload, function (res) {
    if (res === 'ok') return cb('sent');
    if (res === 'reject') return cb('reject');
    qWrite(opts, qRead(opts).concat([payload]));
    cb('queued');
  });
}

/* ───────────── Oberflaeche ───────────── */

function el(tag, cls, attrs) {
  var e = document.createElement(tag);
  if (cls) e.className = cls;
  if (attrs) for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) e.setAttribute(k, attrs[k]);
  return e;
}
function icon(d, size) {
  var ns = 'http://www.w3.org/2000/svg';
  var s = document.createElementNS(ns, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', String(size || 22));
  s.setAttribute('height', String(size || 22));
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '2');
  s.setAttribute('stroke-linecap', 'round');
  s.setAttribute('stroke-linejoin', 'round');
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('class', 'lr-icon');
  var p = document.createElementNS(ns, 'path');
  p.setAttribute('d', d);
  s.appendChild(p);
  return s;
}

var toastEl = null, toastTimer = 0;
function toast(text) {
  if (!toastEl || !toastEl.parentNode) {
    toastEl = el('div', 'lr-toast', { role: 'status' });
    document.body.appendChild(toastEl);
  }
  toastEl.textContent = text;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { if (toastEl) toastEl.hidden = true; }, 3200);
}

var openState = null;

function readEnv() {
  return {
    location: window.location,
    width: window.innerWidth,
    height: window.innerHeight,
    touch: ('ontouchstart' in window) || (navigator.maxTouchPoints > 0),
    stage: document.documentElement.getAttribute('data-stage')
  };
}

function arrowDir(e) {
  var k = e.key;
  if (k === 'ArrowRight' || k === 'ArrowDown' || k === 'Right' || k === 'Down') return 1;
  if (k === 'ArrowLeft' || k === 'ArrowUp' || k === 'Left' || k === 'Up') return -1;
  return 0;
}

/** Oeffnet den Dialog. `o`: { app, appName, version, endpoint, queueKey?, page?, context?(), kind? } */
export function openFeedback(o) {
  if (openState || typeof document === 'undefined') return;
  var opts = withDefaults(o);
  if (!opts.endpoint) return;
  var prev = document.activeElement;
  var kind = opts.kind || 'verbesserung', rating = 0, busy = false;
  var name = opts.appName || opts.app;

  var back = el('div', 'lr-backdrop');
  var dlg = el('div', 'lr-dialog lr-fb', { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'lr-fb-title' });
  back.appendChild(dlg);

  var closeBtn = el('button', 'lr-btn is-ghost is-icon lr-close', { type: 'button', 'aria-label': 'Schließen' });
  closeBtn.appendChild(icon(CLOSE));
  dlg.appendChild(closeBtn);
  var h = el('h2', '', { id: 'lr-fb-title' });
  h.textContent = 'Feedback zu ' + name;
  dlg.appendChild(h);
  var lead = el('p', 'lr-fb-lead');
  lead.textContent = 'Was gefällt dir, was fehlt, was sollte besser werden? Zwei Klicks und ein Satz genügen.';
  dlg.appendChild(lead);

  /* Sterne */
  var gStars = el('div', 'lr-fb-group');
  var lStars = el('div', 'lr-fb-label', { id: 'lr-fb-l1' });
  lStars.textContent = 'Wie gefällt dir ' + name + '?';
  var stars = el('div', 'lr-fb-stars', { role: 'radiogroup', 'aria-labelledby': 'lr-fb-l1' });
  var starBtns = [];
  var starNote = el('span', 'lr-fb-note');
  var NOTES = ['Optional – antippen zum Bewerten', 'Gefällt mir gar nicht', 'Gefällt mir wenig', 'Geht so', 'Gefällt mir gut', 'Gefällt mir sehr'];
  function paintStars() {
    for (var i = 0; i < starBtns.length; i++) {
      starBtns[i].setAttribute('aria-checked', String(i + 1 === rating));
      starBtns[i].className = 'lr-fb-star' + (i + 1 <= rating ? ' is-on' : '');
      starBtns[i].tabIndex = (rating ? i + 1 === rating : i === 0) ? 0 : -1;
    }
    starNote.textContent = NOTES[rating];
  }
  function addStar(n) {
    var b = el('button', 'lr-fb-star', { type: 'button', role: 'radio', 'aria-label': n + (n === 1 ? ' Stern' : ' Sterne') });
    b.appendChild(icon(STAR, 30));
    b.addEventListener('click', function () { rating = rating === n ? 0 : n; paintStars(); });
    starBtns.push(b);
    stars.appendChild(b);
  }
  for (var si = 1; si <= 5; si++) addStar(si);
  stars.addEventListener('keydown', function (e) {
    var d = arrowDir(e);
    if (!d) return;
    e.preventDefault();
    rating = Math.max(1, Math.min(5, (rating || (d > 0 ? 0 : 6)) + d));
    paintStars();
    starBtns[rating - 1].focus();
  });
  gStars.appendChild(lStars); gStars.appendChild(stars); gStars.appendChild(starNote);
  dlg.appendChild(gStars);

  /* Art */
  var gKind = el('div', 'lr-fb-group');
  var lKind = el('div', 'lr-fb-label', { id: 'lr-fb-l2' });
  lKind.textContent = 'Worum geht es?';
  var kinds = el('div', 'lr-fb-kinds', { role: 'radiogroup', 'aria-labelledby': 'lr-fb-l2' });
  var kindBtns = [];
  function paintKinds() {
    for (var i = 0; i < kindBtns.length; i++) {
      var on = FEEDBACK_KINDS[i].id === kind;
      kindBtns[i].setAttribute('aria-checked', String(on));
      kindBtns[i].className = 'lr-fb-kind' + (on ? ' is-on' : '');
      kindBtns[i].tabIndex = on ? 0 : -1;
    }
  }
  function addKind(kd, idx) {
    var b = el('button', 'lr-fb-kind', { type: 'button', role: 'radio' });
    b.textContent = kd.label;
    b.addEventListener('click', function () { kind = kd.id; paintKinds(); });
    b.addEventListener('keydown', function (e) {
      var d = arrowDir(e);
      if (!d) return;
      e.preventDefault();
      var n = (idx + d + FEEDBACK_KINDS.length) % FEEDBACK_KINDS.length;
      kind = FEEDBACK_KINDS[n].id;
      paintKinds();
      kindBtns[n].focus();
    });
    kindBtns.push(b);
    kinds.appendChild(b);
  }
  for (var ki = 0; ki < FEEDBACK_KINDS.length; ki++) addKind(FEEDBACK_KINDS[ki], ki);
  gKind.appendChild(lKind); gKind.appendChild(kinds);
  dlg.appendChild(gKind);

  /* Text */
  var gText = el('div', 'lr-fb-group');
  var lText = el('label', 'lr-fb-label', { 'for': 'lr-fb-text' });
  lText.textContent = 'Dein Gedanke dazu';
  var ta = el('textarea', 'lr-fb-text', {
    id: 'lr-fb-text', rows: '4', maxlength: String(FEEDBACK_MAX),
    placeholder: 'z. B. „Ich wünsche mir …“ oder „Bei … hat mich verwirrt, dass …“'
  });
  var count = el('div', 'lr-fb-count');
  function paintCount() { count.textContent = ta.value.length + ' / ' + FEEDBACK_MAX; }
  ta.addEventListener('input', paintCount);
  gText.appendChild(lText); gText.appendChild(ta); gText.appendChild(count);
  dlg.appendChild(gText);

  var hpWrap = el('div', 'lr-fb-hp', { 'aria-hidden': 'true' });
  var hp = el('input', '', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off' });
  hpWrap.appendChild(hp);
  dlg.appendChild(hpWrap);

  var priv = el('p', 'lr-fb-privacy');
  priv.textContent = 'Anonym: Bitte keine Namen oder privaten Angaben schreiben. Gesendet werden nur Bewertung, Text, App-Version und Gerätetyp.';
  dlg.appendChild(priv);
  var msg = el('p', 'lr-fb-msg', { role: 'status' });
  dlg.appendChild(msg);

  var actions = el('div', 'lr-fb-actions');
  var cancel = el('button', 'lr-btn', { type: 'button' });
  cancel.textContent = 'Abbrechen';
  var send = el('button', 'lr-btn is-primary', { type: 'button' });
  send.textContent = 'Senden';
  actions.appendChild(cancel); actions.appendChild(send);
  dlg.appendChild(actions);

  function say(t, bad) { msg.textContent = t; msg.className = 'lr-fb-msg' + (bad ? ' is-bad' : ''); }

  function focusables() {
    var all = dlg.querySelectorAll('button,textarea'), r = [];
    for (var i = 0; i < all.length; i++) if (!all[i].disabled && all[i].tabIndex >= 0 && all[i].offsetParent !== null) r.push(all[i]);
    return r;
  }
  function onKey(e) {
    if (e.key === 'Escape' || e.key === 'Esc') { e.stopPropagation(); close(); return; }
    if (e.key !== 'Tab') return;
    var list = focusables();
    if (!list.length) return;
    var first = list[0], last = list[list.length - 1];
    if (e.shiftKey && (document.activeElement === first || !dlg.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (document.activeElement === last || !dlg.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
  }
  function close() {
    if (!openState) return;
    window.removeEventListener('keydown', onKey, true);
    if (back.parentNode) back.parentNode.removeChild(back);
    openState = null;
    if (prev && prev.focus && document.body.contains(prev)) { try { prev.focus(); } catch (e) { /* */ } }
  }

  closeBtn.addEventListener('click', close);
  cancel.addEventListener('click', close);
  back.addEventListener('mousedown', function (e) { if (e.target === back) close(); });
  send.addEventListener('click', function () {
    if (busy) return;
    var payload = buildPayload(opts, { kind: kind, rating: rating, text: ta.value, website: hp.value }, readEnv());
    if (!payload) { say('Bitte vergib Sterne oder schreibe ein paar Worte.', true); return; }
    busy = true; send.disabled = true; send.textContent = 'Sende …'; say('', false);
    submitFeedback(opts, payload, function (res) {
      busy = false; send.disabled = false; send.textContent = 'Senden';
      if (res === 'sent') { close(); toast('Danke! Dein Feedback ist angekommen.'); }
      else if (res === 'queued') { close(); toast('Gerade nicht erreichbar – wird später automatisch gesendet.'); }
      else say('Das konnte nicht gesendet werden. Bitte kürze oder ändere den Text.', true);
    });
  });

  paintStars(); paintKinds(); paintCount();
  document.body.appendChild(back);
  window.addEventListener('keydown', onKey, true);
  openState = { close: close };
  try { ta.focus(); } catch (e) { /* */ }
}

/** Haengt den Knopf vorn an `container` (rechts im Kopf, vor „Teilen“). Ohne Endpunkt: null, kein Knopf (DESIGN 4.4). */
export function mountFeedbackButton(container, o) {
  if (!o.endpoint || !container) return null;
  var b = el('button', 'lr-btn is-ghost lr-fb-btn', { type: 'button', 'aria-label': 'Feedback geben'});
  b.appendChild(icon(FEEDBACK_ICON));
  var t = el('span', 'lr-fb-btn-text');
  t.textContent = 'Feedback';
  b.appendChild(t);
  b.addEventListener('click', function () { openFeedback(o); });
  container.insertBefore(b, container.firstChild);
  flushFeedbackQueue(o);
  if (typeof window !== 'undefined') window.addEventListener('online', function () { flushFeedbackQueue(o); });
  return b;
}
