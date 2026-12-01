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
  // ---------- JSON-Import, viele Level, Export, Finale ----------
  const H = await post('/api/create', { name: 'Hana' });
  const I = await post('/api/join', { code: H.code, name: 'Ida' });
  const h = listen(H.code, H.token), i2 = listen(H.code, I.token);
  const act2 = (who, x) => post('/api/act', { code: H.code, token: who.token, ...x });
  const pack = { format: 'wop-karten', version: 1,
    levels: Array.from({ length: 15 }, (_, k) => ({ nr: 6 + k, name: 'Stufe ' + (6 + k), farbe: k % 2 ? '#ffe066' : '#123456' })),
    karten: [{ level: 6, typ: 'W', text: 'Frage sechs' }, { level: 20, typ: 'Pflicht', text: 'Aufgabe zwanzig' },
             { level: 1, typ: 'W', text: 'Was war dein peinlichster Moment in der Schule?' }, { level: 99, typ: 'W', text: 'gibt es nicht' }],
    finale: [{ level: 2, text: 'Eigenes Finale zwei' }, { level: 20, text: 'Finale ganz oben' }] };
  assert.ok((await act2(H, { a: 'import', text: '{kaputt' })).err, 'kaputtes JSON gemeldet');
  await act2(H, { a: 'import', text: JSON.stringify(pack) });
  s = await h.until(s => s.levels.length === 20);
  assert.strictEqual(s.levels[5].cards, 1); assert.strictEqual(s.levels[19].cards, 1);
  assert.strictEqual(s.levels[0].cards, 24, 'Standardkarte nicht doppelt');
  assert.strictEqual(s.levels[6].ci, '#2b0711', 'helle Farbe -> dunkle Schrift');
  console.log('ok  JSON-Import:', s.notice.text);
  const ex = await new Promise(ok => http.get(`${base}/api/export?code=${H.code}&token=${encodeURIComponent(H.token)}`, res => { let d = ''; res.on('data', c => d += c); res.on('end', () => ok({ status: res.statusCode, cd: res.headers['content-disposition'], j: JSON.parse(d) })); }));
  assert.strictEqual(ex.status, 200); assert.ok(/attachment/.test(ex.cd));
  assert.strictEqual(ex.j.levels.length, 15); assert.strictEqual(ex.j.karten.length, 2); assert.strictEqual(ex.j.finale.length, 2);
  const exI = await new Promise(ok => http.get(`${base}/api/export?code=${H.code}&token=${encodeURIComponent(I.token)}`, res => { res.resume(); ok(res.statusCode); }));
  assert.strictEqual(exI, 404, 'nur Master exportiert');
  console.log('ok  Export:', ex.j.levels.length, 'Level,', ex.j.karten.length, 'Karten,', ex.j.finale.length, 'Finale');
  // Rundlauf: Export wieder importieren ergibt dasselbe
  await act2(H, { a: 'import', text: JSON.stringify(ex.j) });
  s = await h.until(s => /Übernommen: 15 eigene Level, 2 Karten, 2 Finale/.test(s.notice.text));
  // Finale automatisch nach 1 Runde
  await act2(H, { a: 'settings', every: 0, finaleAfter: 1, gate: 21 });
  for (const [who, l] of [[H, 20], [I, 3]]) { await act2(who, { a: 'limit', limit: l }); await act2(who, { a: 'ready', ready: true }); }
  await act2(H, { a: 'start' });
  await h.until(s => s.phase === 'game');
  await act2(H, { a: 'level', level: 3 });
  await h.until(s => s.level === 3);
  for (const who of [H, I]) { await act2(who, { a: 'draw', type: 't' }); await act2(who === H ? I : H, { a: 'partner', yes: true }); await act2(who, { a: 'done' }); }
  s = await i2.until(s => s.phase === 'finale');
  assert.ok(s.fin.lv <= 3 && s.fin.lv === 3, 'Finale aus dem erreichten Level');
  console.log('ok  Finale nach 1 Runde:', s.fin.lv, s.fin.text);
  await act2(I, { a: 'limit', limit: 2 });
  s = await h.until(s => s.fin && s.fin.lv <= 2);
  console.log('ok  Stopp im Finale ->', s.fin.lv, s.fin.text);
  const before = s.fin.text;
  await act2(H, { a: 'refinale' });
  s = await h.until(s => s.fin.text !== before || /Neue Finale/.test(s.notice.text));
  assert.ok(s.fin.lv <= 2);
  await act2(H, { a: 'end' });
  s = await i2.until(s => s.phase === 'ended');
  assert.ok(/Finale geschafft/.test(s.end) && s.fin);
  await act2(H, { a: 'lobby' });
  s = await h.until(s => s.phase === 'lobby' && !s.fin);
  console.log('ok  Ende:', s.notice.text);

  // ---------- Finale-Level (Level 16 nach Level 15) ----------
  const X = await post('/api/create', { name: 'Xena' });
  const Y = await post('/api/join', { code: X.code, name: 'Yus' });
  const x = listen(X.code, X.token), y = listen(X.code, Y.token);
  const act3 = (who, o) => post('/api/act', { code: X.code, token: who.token, ...o });
  const lines = ['L|16|Grande Finale|finale'];   // absichtlich zuerst: wird trotzdem ans Ende sortiert
  for (let n = 6; n <= 15; n++) lines.push(`L|${n}|Stufe ${n}`, `${n}|W|Frage ${n}`);
  lines.push('16|P|Finale-Level-Aufgabe für alle', 'F|16|Zweite Finale-Level-Karte', 'F|15|Normales Finale auf 15');
  await act3(X, { a: 'import', text: lines.join('\n') });
  s = await x.until(s => s.levels.length === 16);
  assert.ok(s.levels[15].fin && s.levels[15].n === 'Grande Finale' && s.levels[15].cards === 2, 'Finale-Level ist Level 16');
  assert.ok(!s.levels[14].fin && s.levels[14].n === 'Stufe 15');
  console.log('ok  Finale-Level importiert:', s.levels[15].n, '·', s.levels[15].cards, 'Karten');
  await act3(X, { a: 'settings', every: 0, start: 16 });
  s = await x.until(s => s.settings.every === 0);
  assert.strictEqual(s.settings.start, 15, 'Start-Level nie das Finale-Level');
  await act3(X, { a: 'settings', start: 1 });
  for (const who of [X, Y]) { await act3(who, { a: 'limit', limit: 16 }); await act3(who, { a: 'ready', ready: true }); }
  await act3(X, { a: 'start' });
  await x.until(s => s.phase === 'game');
  await act3(X, { a: 'level', level: 16 });
  s = await x.until(s => /kommt erst nach Level 15/.test(s.notice.text));
  console.log('ok  Zu früh:', s.notice.text);
  await act3(X, { a: 'level', level: 15 });
  await x.until(s => s.vote && s.vote.level === 15);
  for (const who of [X, Y]) await act3(who, { a: 'vote', yes: true });
  await x.until(s => s.level === 15 && !s.vote);
  // Finale-Knopf auf Level 15 -> Abstimmung fürs Finale-Level, Nein -> normales Finale
  await act3(X, { a: 'finale' });
  await y.until(s => s.vote && s.vote.level === 16);
  await act3(X, { a: 'vote', yes: true }); await act3(Y, { a: 'vote', yes: false });
  s = await x.until(s => s.phase === 'finale');
  assert.strictEqual(s.fin.lv, 15, 'Nein -> normales Finale aus Level 15');
  assert.ok(!/Yus/.test(s.notice.text));
  console.log('ok  Nein zum Finale-Level:', s.notice.text, '->', s.fin.text);
  await act3(X, { a: 'end' }); await x.until(s => s.phase === 'ended');
  await act3(X, { a: 'lobby' }); await x.until(s => s.phase === 'lobby');
  // zweiter Durchlauf: alle Ja -> Finale-Level-Karte
  for (const who of [X, Y]) { await act3(who, { a: 'limit', limit: 16 }); await act3(who, { a: 'ready', ready: true }); }
  await act3(X, { a: 'settings', start: 15, finaleAfter: 1, gate: 4 });
  await act3(X, { a: 'start' });
  await x.until(s => s.vote && s.vote.level === 15);
  for (const who of [X, Y]) await act3(who, { a: 'vote', yes: true });
  await x.until(s => s.level === 15 && !s.vote);
  for (const who of [X, Y]) { await act3(who, { a: 'draw', type: 't' }); await act3(who === X ? Y : X, { a: 'partner', yes: true }); await act3(who, { a: 'done' }); }
  await y.until(s => s.vote && s.vote.level === 16);
  for (const who of [X, Y]) await act3(who, { a: 'vote', yes: true });
  s = await y.until(s => s.phase === 'finale');
  assert.strictEqual(s.fin.lv, 16); assert.ok(/Finale-Level/.test(s.fin.text) || /Zweite/.test(s.fin.text));
  console.log('ok  Finale-Level nach 1 Runde:', s.notice.text, '->', s.fin.text);
  // Stopp im Finale-Level -> normales Finale
  await act3(Y, { a: 'limit', limit: 15 });
  s = await x.until(s => s.fin.lv <= 15);
  console.log('ok  Stopp im Finale-Level ->', s.fin.lv, s.fin.text);

  console.log('\nAlle Tests bestanden.');
  process.exit(0);
})().catch(e => { console.error('FEHLER', e); process.exit(1); });
