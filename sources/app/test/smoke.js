'use strict';
// Durchlauf mit drei simulierten Spielern gegen den echten Server.
const http = require('http');
const assert = require('assert');
process.env.PORT = '0';
const { server } = require('../server');

let base;
const post = (p, d) => new Promise((ok, no) => {
  const b = JSON.stringify(d);
  const req = http.request(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b) } }, res => {
    let s = ''; res.on('data', c => s += c); res.on('end', () => ok({ status: res.statusCode, ...JSON.parse(s) }));
  });
  req.on('error', no); req.end(b);
});
function listen(code, token) {
  const c = { state: null, waiters: [] };
  http.get(`${base}/api/events?code=${code}&token=${encodeURIComponent(token)}`, res => {
    c.res = res; let buf = '';
    res.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        const line = chunk.split('\n').find(l => l.startsWith('data: '));
        if (line && !chunk.includes('event: gone')) { c.state = JSON.parse(line.slice(6)); c.waiters = c.waiters.filter(w => !w()); }
        if (chunk.includes('event: gone')) c.gone = true;
      }
    });
  });
  c.until = (fn, ms = 3000) => new Promise((ok, no) => {
    const t = setTimeout(() => no(new Error('Timeout: ' + fn.toString())), ms);
    const w = () => { if (c.state && fn(c.state)) { clearTimeout(t); ok(c.state); return true; } return false; };
    if (!w()) c.waiters.push(w);
  });
  return c;
}

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;

  const A = await post('/api/create', { name: 'Anna' });
  const code = A.code;
  const B = await post('/api/join', { code, name: 'Ben' });
  const C = await post('/api/join', { code, name: 'Cem' });
  assert.strictEqual((await post('/api/join', { code, name: 'ben' })).status, 409, 'doppelter Name');
  const a = listen(code, A.token), b = listen(code, B.token), c = listen(code, C.token);
  const act = (who, x) => post('/api/act', { code, token: who.token, ...x });

  await a.until(s => s.players.length === 3 && s.players.every(p => p.online));
  assert.ok((await act(B, { a: 'start' })).err, 'nur Master startet');
  await act(A, { a: 'import', text: 'L|6|Intensiv|#7b2cbf\n6|P|Partneraufgabe mit {p}\n6|W|Intensive Frage\nmüll' });
  await a.until(s => s.levels.length === 6 && s.levels[5].cards === 2);
  await act(A, { a: 'settings', every: 0 });
  for (const [who, l] of [[A, 6], [B, 6], [C, 5]]) { await act(who, { a: 'limit', limit: l }); await act(who, { a: 'ready', ready: true }); }
  await act(A, { a: 'start' });
  let s = await c.until(s => s.phase === 'game');
  assert.strictEqual(s.level, 1); assert.strictEqual(s.cap, 5);
  assert.strictEqual(c.state.me.limit, 5, 'eigene Grenze sichtbar');
  assert.ok(!JSON.stringify(c.state).includes('"limit":6'), 'fremde Grenzen nicht sichtbar');

  // Level 4 braucht Zustimmung aller
  await act(A, { a: 'level', level: 4 });
  await b.until(s => s.vote && s.vote.level === 4);
  for (const who of [A, B, C]) await act(who, { a: 'vote', yes: true });
  s = await a.until(s => s.level === 4 && !s.vote);
  console.log('ok  Level 4 nach Abstimmung:', s.notice.text);

  // Level 6 liegt über der niedrigsten Grenze
  await act(A, { a: 'level', level: 6 });
  s = await a.until(s => /nicht freigegeben/.test(s.notice.text));
  assert.strictEqual(s.level, 4);
  console.log('ok  Level 6 gesperrt:', s.notice.text);

  // Cem erhöht, stimmt dann aber mit Nein -> anonym abgelehnt
  await act(C, { a: 'limit', limit: 6 });
  await act(A, { a: 'level', level: 6 });
  await c.until(s => s.vote && s.vote.level === 6);
  await act(A, { a: 'vote', yes: true });
  await act(C, { a: 'vote', yes: false });
  s = await a.until(s => !s.vote && /nicht freigegeben/.test(s.notice.text));
  assert.ok(!s.notice.text.includes('Cem'), 'Nein bleibt anonym');
  await c.until(s => s.me.limit === 5 && !s.vote);
  console.log('ok  Nein bleibt anonym:', s.notice.text);

  // Cem doch dabei -> Level 6, Partneraufgabe
  await act(C, { a: 'limit', limit: 6 });
  await act(A, { a: 'level', level: 6 });
  await a.until(s => s.vote && s.vote.level === 6);
  for (const who of [A, B, C]) await act(who, { a: 'vote', yes: true });
  await a.until(s => s.level === 6);
  assert.ok((await act(B, { a: 'draw', type: 'd' })).err, 'nicht dran');
  await act(A, { a: 'draw', type: 'd' });
  s = await a.until(s => s.myCard && s.myCard.status === 'waiting');
  assert.ok(s.myCard.text.includes('jemand'));
  const asked = await Promise.race([b.until(s => !!s.ask).then(() => [B, b, C, c]), c.until(s => !!s.ask).then(() => [C, c, B, b])]);
  const [P1, p1, P2, p2] = asked;
  await act(P1, { a: 'partner', yes: false });
  await p2.until(s => !!s.ask);
  await p1.until(s => !s.ask);
  await act(P2, { a: 'partner', yes: true });
  s = await a.until(s => s.myCard && s.myCard.status === 'shown');
  assert.ok(s.myCard.text.includes(p2.state.me.name) && !JSON.stringify(a.state).includes('declined'));
  console.log('ok  Partner nach Ablehnung neu gefragt:', s.myCard.text);
  await act(A, { a: 'done' });
  s = await a.until(s => s.turnId === a.state.players[1].id && !s.card);

  // Stopp: Ben senkt Grenze -> sofort zurück
  await act(B, { a: 'limit', limit: 3 });
  s = await a.until(s => s.level === 3);
  assert.ok(!s.notice.text.includes('Ben'));
  console.log('ok  Stopp:', s.notice.text);

  // Neu verbinden behält Platz
  b.res.destroy();
  await a.until(s => !s.players.find(p => p.name === 'Ben').online);
  const b2 = listen(code, B.token);
  await b2.until(s => s.me.name === 'Ben' && s.phase === 'game');
  console.log('ok  Neu verbunden');

  // Verlassen: Ben geht, Spiel läuft weiter; Cem geht, Spiel endet
  await act(B, { a: 'leave' });
  s = await a.until(s => s.players.length === 2 && s.phase === 'game');
  console.log('ok  Verlassen:', s.notice.text);
  await act(C, { a: 'leave' });
  s = await a.until(s => s.phase === 'ended');
  console.log('ok  Ende:', s.end);

  // Neue Runde, dann Master schließt Raum
  await act(A, { a: 'lobby' });
  await a.until(s => s.phase === 'lobby');
  await act(A, { a: 'leave' });
  assert.strictEqual((await act(A, { a: 'ping' })).status, 404);
  console.log('ok  Raum geschlossen');
  console.log('\nAlle Tests bestanden.');
  process.exit(0);
})().catch(e => { console.error('FEHLER', e); process.exit(1); });
