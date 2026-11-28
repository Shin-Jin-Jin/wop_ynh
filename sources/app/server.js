'use strict';
// Wahrheit oder Pflicht 18+ – Multiplayer-Prototyp
// Node >= 18, keine Abhaengigkeiten. Start: node server.js  (PORT=8080)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const BASE = require('./cards');

const PORT = +process.env.PORT || 8080;
const HOST = process.env.HOST || '0.0.0.0';
const PUB = path.join(__dirname, 'public');
const XC = ['#9e1030', '#c2185b', '#7b2cbf', '#0f766e', '#b45309', '#1f1f1f'];
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const MAX_ROOMS = 500, MAX_PLAYERS = 16, MAX_EXTRA = 5;
const ASK_MS = 45000, VOTE_MS = 75000;

const rooms = new Map();
const tok = () => crypto.randomBytes(18).toString('base64url');
const rid = () => crypto.randomBytes(6).toString('hex');
const rnd = a => a[crypto.randomInt(a.length)];
const clip = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const int = (v, lo, hi, d) => { v = Math.round(+v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };

// ---------- Level & Karten ----------
const TOT = r => BASE.length + r.extra.length;
const meta = r => BASE.map(l => ({ n: l.n, c: l.c, ci: l.ci, ds: l.ds, x: false }))
  .concat(r.extra.map(x => ({ n: x.n, c: x.c, ci: '#ffffff', ds: 'Eigenes Level', x: true })));
const pool = (r, lv, type) => (lv <= BASE.length ? BASE[lv - 1][type] : [])
  .concat(r.custom.filter(c => c.lv === lv && c.type === type).map(c => c.text));
const hasCards = (r, lv) => pool(r, lv, 't').length + pool(r, lv, 'd').length > 0;
const lvName = (r, lv) => (meta(r)[lv - 1] || {}).n || '';

function parseImport(text) {
  const extra = [], custom = [], map = {};
  const lines = String(text || '').split('\n').slice(0, 2000);
  for (const line of lines) {
    const m = line.match(/^\s*L\s*\|\s*(\d{1,2})\s*\|\s*([^|]+?)\s*(?:\|\s*(#[0-9a-fA-F]{6})\s*)?$/);
    if (!m) continue;
    const num = +m[1], n = clip(m[2], 24);
    if (num <= BASE.length || !n || extra.length >= MAX_EXTRA || extra.some(x => x.n.toLowerCase() === n.toLowerCase())) continue;
    const col = (m[3] || '').toLowerCase();
    extra.push({ n, c: XC.includes(col) ? col : XC[extra.length % XC.length] });
    map[num] = BASE.length + extra.length;
  }
  for (const line of lines) {
    const m = line.match(/^\s*(\d{1,2})\s*\|\s*([WwPp])\s*\|\s*(.+?)\s*$/);
    if (!m) continue;
    let lv = +m[1];
    if (lv > BASE.length) lv = map[lv];
    if (!lv || lv < 1) continue;
    const type = /w/i.test(m[2]) ? 't' : 'd', text = clip(m[3], 200);
    if (text && !custom.some(c => c.lv === lv && c.type === type && c.text === text)) custom.push({ lv, type, text });
  }
  return { extra, custom };
}

// ---------- Raeume & Spieler ----------
function newCode() {
  let c;
  do c = Array.from({ length: 4 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join(''); while (rooms.has(c));
  return c;
}
function newRoom() {
  const r = {
    code: newCode(), created: Date.now(), touched: Date.now(), phase: 'lobby', end: null,
    players: [], order: [], hostId: null,
    settings: { start: 1, every: 2, gate: 4, jokers: 3, autoX: false },
    extra: [], custom: [], importText: '',
    level: 1, round: 1, turnId: null, confirmed: new Set(), used: {},
    card: null, ask: null, vote: null, notice: null, clients: new Set()
  };
  rooms.set(r.code, r);
  return r;
}
function addPlayer(r, name) {
  const p = { id: rid(), token: tok(), name, limit: 0, ready: false, plays: true, j: r.settings.jokers, conns: 0 };
  r.players.push(p); r.order.push(p.id);
  return p;
}
const byId = (r, id) => r.players.find(p => p.id === id);
const playing = r => r.order.map(id => byId(r, id)).filter(p => p && p.plays);
const cap = r => { const pl = playing(r); return pl.length ? Math.min(...pl.map(p => p.limit || 1)) : 1; };
const allowed = (r, L) => L <= cap(r) && (L < r.settings.gate || r.confirmed.has(L));
function highestAllowed(r, upto) {
  for (let L = Math.min(upto, TOT(r)); L >= 1; L--) if (allowed(r, L) && hasCards(r, L)) return L;
  return 1;
}
let nid = 0;
const notice = (r, text) => { r.notice = { id: ++nid, text }; };

// ---------- Spielablauf ----------
function clearAsk(r) { if (r.ask) { clearTimeout(r.ask.timer); r.ask = null; } }
function clearVote(r) { if (r.vote) { clearTimeout(r.vote.timer); r.vote = null; } }

function endGame(r, why) {
  clearAsk(r); clearVote(r);
  r.phase = 'ended'; r.end = why; r.card = null;
}

function startGame(r) {
  const s = r.settings;
  r.phase = 'game'; r.end = null; r.round = 1; r.used = {}; r.confirmed = new Set(); r.card = null;
  clearAsk(r); clearVote(r);
  r.players.forEach(p => { p.j = s.jokers; });
  r.turnId = playing(r)[0].id;
  r.level = Math.max(1, Math.min(s.start, s.gate - 1, cap(r)));
  while (r.level > 1 && !hasCards(r, r.level)) r.level--;
  notice(r, `Los geht's mit Level ${r.level}: ${lvName(r, r.level)}`);
  if (s.start > r.level) requestLevel(r, s.start);
}

function requestLevel(r, L) {
  if (r.vote || L === r.level || L < 1 || L > TOT(r)) return;
  if (!hasCards(r, L)) return notice(r, `Level ${L} hat noch keine Karten`);
  if (L < r.level) { r.level = L; return notice(r, `Zurück auf Level ${L}: ${lvName(r, L)}`); }
  if (L > cap(r)) return notice(r, `Level ${L} ist nicht freigegeben`);
  if (L >= r.settings.gate && !r.confirmed.has(L)) return startVote(r, L);
  r.level = L; notice(r, `Level ${L}: ${lvName(r, L)}`);
}

function startVote(r, L) {
  const ids = new Set(playing(r).map(p => p.id));
  r.vote = { level: L, ids, yes: new Set(), timer: setTimeout(() => { resolveVote(r, false); push(r); }, VOTE_MS) };
  notice(r, `Abstimmung: Level ${L} · ${lvName(r, L)}`);
}
function resolveVote(r, ok) {
  const v = r.vote; if (!v) return;
  clearVote(r);
  if (ok && cap(r) >= v.level) {
    r.confirmed.add(v.level); r.level = v.level;
    notice(r, `Alle sind dabei – Level ${v.level}: ${lvName(r, v.level)}`);
  } else notice(r, `Level ${v.level} wird nicht freigegeben. Es geht mit Level ${r.level} weiter.`);
}
function checkVote(r) {
  const v = r.vote; if (!v) return;
  for (const id of v.ids) if (!byId(r, id)) v.ids.delete(id);
  if ([...v.ids].every(id => v.yes.has(id))) resolveVote(r, true);
}

function setLimit(r, p, L) {
  const before = r.level;
  p.limit = int(L, 1, TOT(r), 1);
  if (r.phase !== 'game') return;
  const c = cap(r);
  for (const x of [...r.confirmed]) if (x > c) r.confirmed.delete(x);
  if (r.vote && r.vote.level > c) { clearVote(r); notice(r, 'Das nächste Level wird nicht freigegeben.'); }
  if (!allowed(r, r.level)) {
    r.level = highestAllowed(r, r.level);
    let t = `Level ${before} ist nicht mehr freigegeben – weiter mit Level ${r.level}.`;
    if (r.card && r.card.lv > r.level) { clearAsk(r); r.card = null; t += ' Die Karte wurde zurückgelegt.'; }
    notice(r, t);
  }
  if (r.ask && r.ask.partner === p.id && p.limit < r.card.lv) answerAsk(r, p.id, false);
}

function draw(r, p, type, noPartner) {
  if (type === 'z') {
    const ok = ['t', 'd'].filter(t => pool(r, r.level, t).length);
    if (!ok.length) return 'Dieses Level hat noch keine Karten.';
    type = rnd(ok);
  }
  let pl = pool(r, r.level, type);
  if (!pl.length) return `Keine ${type === 't' ? 'Wahrheit' : 'Pflicht'}-Karten in diesem Level.`;
  if (noPartner) { pl = pl.filter(t => !t.includes('{p}')); if (!pl.length) return 'Gerade ist niemand dabei – zieh nochmal.'; }
  const k = r.level + type;
  let u = (r.used[k] || []).filter(x => pl.includes(x)), free = pl.filter(x => !u.includes(x));
  if (!free.length) { u = []; free = pl; }
  const text = rnd(free); u.push(text); r.used[k] = u;
  r.card = { by: p.id, type, lv: r.level, text, partner: null, status: 'shown' };
  if (text.includes('{p}')) { r.card.status = 'waiting'; r.ask = { declined: new Set(), partner: null, timer: null }; nextAsk(r); }
  return null;
}
function nextAsk(r) {
  const a = r.ask, c = r.card;
  const cand = playing(r).filter(q => q.id !== c.by && q.conns > 0 && q.limit >= c.lv && !a.declined.has(q.id));
  if (!cand.length) {
    const by = byId(r, c.by), type = c.type;
    clearAsk(r); r.card = null;
    notice(r, 'Gerade ist niemand dabei – neue Karte.');
    if (by) draw(r, by, type, true);
    return;
  }
  a.partner = rnd(cand).id;
  a.timer = setTimeout(() => { answerAsk(r, a.partner, false); push(r); }, ASK_MS);
}
function answerAsk(r, pid, yes) {
  const a = r.ask; if (!a || a.partner !== pid) return;
  clearTimeout(a.timer);
  if (yes) { r.card.partner = pid; r.card.status = 'shown'; r.ask = null; }
  else { a.declined.add(pid); a.partner = null; nextAsk(r); }
}

function advance(r) {
  clearAsk(r); r.card = null;
  const pl = playing(r);
  if (pl.length < 2) return endGame(r, 'Zu wenige Spieler übrig.');
  const i = pl.findIndex(p => p.id === r.turnId), ni = (i + 1) % pl.length;
  r.turnId = pl[i < 0 ? 0 : ni].id;
  if (i >= 0 && ni === 0) {
    r.round++;
    const s = r.settings;
    if (s.every > 0 && (r.round - 1) % s.every === 0) {
      const top = s.autoX ? TOT(r) : BASE.length;
      let L = r.level + 1;
      while (L <= top && !hasCards(r, L)) L++;
      if (L <= top && L <= cap(r)) requestLevel(r, L);
    }
  }
}

function removePlayer(r, p, why) {
  if (r.phase === 'game' && r.turnId === p.id) advance(r);
  if (r.ask && r.ask.partner === p.id) answerAsk(r, p.id, false);
  if (r.card && r.card.partner === p.id) { clearAsk(r); r.card = null; }
  r.players = r.players.filter(q => q !== p);
  r.order = r.order.filter(id => id !== p.id);
  for (const cl of [...r.clients]) if (cl.pid === p.id) { try { cl.res.write('event: gone\ndata: {}\n\n'); cl.res.end(); } catch (e) {} r.clients.delete(cl); }
  notice(r, why);
  if (r.phase === 'game') {
    checkVote(r);
    if (playing(r).length < 2) endGame(r, 'Zu wenige Spieler übrig.');
    else if (r.turnId === p.id) r.turnId = playing(r)[0].id;
  }
}

function closeRoom(r, why) {
  r.phase = 'ended'; r.end = why; clearAsk(r); clearVote(r);
  push(r);
  for (const cl of r.clients) { try { cl.res.write('event: gone\ndata: {}\n\n'); cl.res.end(); } catch (e) {} }
  rooms.delete(r.code);
}

// ---------- Ansicht pro Spieler ----------
const fill = (t, n) => t.replace(/\{p\}/g, n);
function view(r, me) {
  const M = meta(r), c = r.card, nm = id => (byId(r, id) || {}).name || '?';
  const host = me.id === r.hostId;
  let myCard = null, ask = null;
  if (c && (c.by === me.id || c.partner === me.id)) {
    myCard = { type: c.type, lv: c.lv, status: c.status, mine: c.by === me.id,
      text: c.by === me.id ? fill(c.text, c.partner ? nm(c.partner) : 'jemand') : fill(c.text, me.name),
      partner: c.partner ? nm(c.partner) : null, by: nm(c.by) };
  }
  if (c && r.ask && r.ask.partner === me.id) ask = { by: nm(c.by), type: c.type, lv: c.lv, text: fill(c.text, me.name) };
  return {
    code: r.code, phase: r.phase, end: r.end, hostId: r.hostId,
    me: { id: me.id, host, name: me.name, limit: me.limit, ready: me.ready, plays: me.plays, j: me.j },
    settings: r.settings,
    levels: M.map((l, i) => ({ ...l, cards: pool(r, i + 1, 't').length + pool(r, i + 1, 'd').length })),
    players: r.order.map(id => byId(r, id)).filter(Boolean).map(p => ({ id: p.id, name: p.name, ready: p.ready, plays: p.plays, online: p.conns > 0, j: p.j })),
    turnId: r.turnId, round: r.round, level: r.level,
    cap: r.phase === 'game' ? cap(r) : null, confirmed: [...r.confirmed],
    card: c ? { by: c.by, type: c.type, lv: c.lv, status: c.status } : null,
    myCard, ask,
    vote: r.vote ? { level: r.vote.level, must: r.vote.ids.has(me.id), voted: r.vote.yes.has(me.id), yes: r.vote.yes.size, total: r.vote.ids.size } : null,
    notice: r.notice,
    importText: host ? r.importText : undefined
  };
}
function push(r) {
  r.touched = Date.now();
  for (const cl of r.clients) {
    const p = byId(r, cl.pid);
    if (!p) continue;
    try { cl.res.write(`data: ${JSON.stringify(view(r, p))}\n\n`); } catch (e) {}
  }
}

// ---------- Aktionen ----------
function act(r, p, b) {
  const a = b.a, host = p.id === r.hostId, s = r.settings, G = r.phase === 'game';
  const mine = G && r.turnId === p.id;
  switch (a) {
    case 'limit': setLimit(r, p, b.limit); if (b.ready !== undefined) p.ready = !!b.ready; return;
    case 'ready': if (!p.limit) return 'Wähl zuerst deine Grenze.'; p.ready = !!b.ready; return;
    case 'leave': if (host) return closeRoom(r, 'Der Master hat den Raum geschlossen.'); removePlayer(r, p, `${p.name} hat das Spiel verlassen.`); return;
    case 'draw':
      if (!mine) return 'Du bist nicht dran.';
      if (r.vote) return 'Erst die Abstimmung abwarten.';
      if (r.card) return 'Du hast schon eine Karte.';
      return draw(r, p, ['t', 'd', 'z'].includes(b.type) ? b.type : 'z');
    case 'done': case 'pass':
      if (!mine || !r.card) return;
      if (a === 'done' && r.card.status !== 'shown') return 'Warte noch auf die Zustimmung.';
      return advance(r);
    case 'joker': {
      if (!mine || !r.card) return;
      if (p.j < 1) return 'Keine Joker mehr.';
      const type = r.card.type; clearAsk(r); r.card = null;
      const e = draw(r, p, type); if (!e) p.j--; return e;
    }
    case 'partner': if (r.ask && r.ask.partner === p.id) answerAsk(r, p.id, !!b.yes); return;
    case 'vote': {
      const v = r.vote; if (!v || !v.ids.has(p.id)) return;
      if (b.yes) { v.yes.add(p.id); checkVote(r); }
      else { p.limit = Math.min(p.limit, v.level - 1) || 1; resolveVote(r, false); }
      return;
    }
  }
  if (!host) return 'Nur der Master darf das.';
  switch (a) {
    case 'settings':
      s.start = int(b.start ?? s.start, 1, TOT(r), 1);
      s.every = int(b.every ?? s.every, 0, 4, 2);
      s.gate = int(b.gate ?? s.gate, 2, TOT(r) + 1, 4);
      s.jokers = int(b.jokers ?? s.jokers, 0, 9, 3);
      s.autoX = b.autoX !== undefined ? !!b.autoX : s.autoX;
      if (!G) r.players.forEach(q => { q.j = s.jokers; });
      return;
    case 'plays': if (G) return 'Geht nur vor dem Start.'; p.plays = !!b.plays; return;
    case 'order': {
      const ids = Array.isArray(b.ids) ? b.ids.map(String) : [];
      if (ids.length !== r.order.length || !r.order.every(id => ids.includes(id))) return 'Reihenfolge ungültig.';
      r.order = ids; return;
    }
    case 'kick': { const q = byId(r, b.id); if (!q || q === p) return; removePlayer(r, q, `${q.name} wurde aus dem Raum entfernt.`); return; }
    case 'import': {
      if (G) return 'Geht nur vor dem Start.';
      r.importText = String(b.text || '').slice(0, 60000);
      const { extra, custom } = parseImport(r.importText);
      r.extra = extra; r.custom = custom;
      r.players.forEach(q => { if (q.limit > TOT(r)) { q.limit = TOT(r); } q.ready = q.ready && q.limit > 0; });
      s.start = Math.min(s.start, TOT(r)); s.gate = Math.min(s.gate, TOT(r) + 1);
      notice(r, `Eigene Karten übernommen: ${extra.length} Level, ${custom.length} Karten. Bitte Grenzen prüfen.`);
      return;
    }
    case 'start': {
      if (G) return;
      const pl = playing(r);
      if (pl.length < 2) return 'Ihr braucht mindestens zwei Mitspieler.';
      if (pl.some(q => !q.ready)) return 'Noch nicht alle sind bereit.';
      return startGame(r);
    }
    case 'level': if (!G) return; requestLevel(r, int(b.level, 1, TOT(r), r.level)); return;
    case 'skip': if (!G || r.vote) return; advance(r); notice(r, 'Zug übersprungen.'); return;
    case 'end': if (G) endGame(r, 'Der Master hat das Spiel beendet.'); return;
    case 'lobby':
      if (G) return;
      clearAsk(r); clearVote(r);
      r.phase = 'lobby'; r.end = null; r.card = null; r.players.forEach(q => { q.ready = false; });
      notice(r, 'Neue Runde – alle bitte Grenze prüfen und bereit melden.');
      return;
  }
  return 'Unbekannte Aktion.';
}

// ---------- HTTP ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const SEC = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'"
};
function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SEC });
  res.end(JSON.stringify(obj));
}
function body(req) {
  return new Promise((ok, no) => {
    let d = '';
    req.on('data', c => { d += c; if (d.length > 80000) { no(new Error('zu groß')); req.destroy(); } });
    req.on('end', () => { try { ok(JSON.parse(d || '{}')); } catch (e) { no(e); } });
    req.on('error', no);
  });
}
const auth = (code, token) => {
  const r = rooms.get(String(code || '').toUpperCase());
  const p = r && r.players.find(q => q.token === token);
  return p ? { r, p } : null;
};

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  try {
    if (u.pathname === '/api/events' && req.method === 'GET') {
      const a = auth(u.searchParams.get('code'), u.searchParams.get('token'));
      if (!a) return json(res, 404, { err: 'Raum nicht gefunden.' });
      const { r, p } = a;
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no', ...SEC });
      res.write('retry: 2000\n\n');
      const cl = { res, pid: p.id };
      r.clients.add(cl); p.conns++;
      const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) {} }, 20000);
      push(r);
      req.on('close', () => {
        clearInterval(hb); r.clients.delete(cl);
        const q = byId(r, p.id); if (q) q.conns = Math.max(0, q.conns - 1);
        if (rooms.has(r.code)) push(r);
      });
      return;
    }
    if (req.method === 'POST' && u.pathname.startsWith('/api/')) {
      const b = await body(req);
      const name = clip(b.name, 20);
      if (u.pathname === '/api/create') {
        if (!name) return json(res, 400, { err: 'Bitte gib deinen Namen ein.' });
        if (rooms.size >= MAX_ROOMS) return json(res, 503, { err: 'Gerade zu viele Räume offen.' });
        const r = newRoom(), p = addPlayer(r, name); r.hostId = p.id;
        return json(res, 200, { code: r.code, token: p.token });
      }
      if (u.pathname === '/api/join') {
        const r = rooms.get(String(b.code || '').toUpperCase().trim());
        if (!r) return json(res, 404, { err: 'Diesen Raum gibt es nicht.' });
        if (!name) return json(res, 400, { err: 'Bitte gib deinen Namen ein.' });
        if (r.phase !== 'lobby') return json(res, 409, { err: 'Das Spiel läuft schon.' });
        if (r.players.length >= MAX_PLAYERS) return json(res, 409, { err: 'Der Raum ist voll.' });
        if (r.players.some(q => q.name.toLowerCase() === name.toLowerCase())) return json(res, 409, { err: 'Den Namen gibt es im Raum schon.' });
        const p = addPlayer(r, name); notice(r, `${name} ist beigetreten.`); push(r);
        return json(res, 200, { code: r.code, token: p.token });
      }
      if (u.pathname === '/api/act') {
        const a = auth(b.code, b.token);
        if (!a) return json(res, 404, { err: 'Raum nicht gefunden.' });
        const err = act(a.r, a.p, b);
        if (rooms.has(a.r.code)) push(a.r);
        return json(res, 200, err ? { err } : { ok: true });
      }
      return json(res, 404, { err: 'Unbekannt.' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { err: 'Nicht erlaubt.' });
    let f = u.pathname === '/' ? '/index.html' : decodeURIComponent(u.pathname);
    const fp = path.normalize(path.join(PUB, f));
    if (!fp.startsWith(PUB + path.sep) || !TYPES[path.extname(fp)]) return json(res, 404, { err: 'Nicht gefunden.' });
    const ext = path.extname(fp);
    const send = data => {
      res.writeHead(200, { 'Content-Type': TYPES[ext], 'Cache-Control': ext === '.png' ? 'public, max-age=86400' : 'no-cache', ...SEC });
      res.end(req.method === 'HEAD' ? undefined : data);
    };
    fs.readFile(fp, (e, data) => {
      if (!e) return send(data);
      // Bilder koennen auch als Base64-Text daneben liegen (z. B. icon-192.png.b64)
      fs.readFile(fp + '.b64', 'utf8', (e2, b64) => e2 ? json(res, 404, { err: 'Nicht gefunden.' }) : send(Buffer.from(b64.trim(), 'base64')));
    });
  } catch (e) {
    json(res, 400, { err: 'Ungültige Anfrage.' });
  }
});

// Aufraeumen: leere Raeume nach 30 Min., alle nach 12 Std.
setInterval(() => {
  const now = Date.now();
  for (const r of rooms.values()) {
    const idle = r.clients.size === 0 && now - r.touched > 30 * 60e3;
    if (idle || now - r.created > 12 * 3600e3) closeRoom(r, 'Raum abgelaufen.');
  }
}, 5 * 60e3).unref();

if (require.main === module) server.listen(PORT, HOST, () => console.log(`WoP server listening on http://${HOST}:${PORT}`));
module.exports = { server, rooms };
