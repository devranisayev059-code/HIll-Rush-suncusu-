// Hill Rush online sunucusu: oda kur, katıl, yarış
const http = require('http');
const { WebSocketServer } = require('ws');

const rooms = new Map(); // kod -> { players:Set, map, seed }
const MAX = 4;

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Hill Rush sunucusu çalışıyor. Açık oda: ' + rooms.size);
});
const wss = new WebSocketServer({ server, maxPayload: 1024 });

const send = (ws, m) => ws.readyState === 1 && ws.send(JSON.stringify(m));
const cast = (room, m, except) => room.players.forEach(p => p !== except && send(p, m));
const list = room => [...room.players].map(p => ({ id: p.id, name: p.name, car: p.car }));
const num = v => (Number.isFinite(v) ? v : 0);

function newCode() {
  const A = 'ABCDEFGHJKLMNPRSTUVYZ23456789';
  let c;
  do c = Array.from({ length: 5 }, () => A[Math.random() * A.length | 0]).join('');
  while (rooms.has(c));
  return c;
}

function leave(ws) {
  const room = rooms.get(ws.code);
  if (!room) return;
  room.players.delete(ws);
  if (room.players.size) cast(room, { t: 'left', id: ws.id, players: list(room) });
  else rooms.delete(ws.code);
  ws.code = null;
}

let nextId = 1;
wss.on('connection', ws => {
  ws.id = nextId++;
  ws.alive = true;
  ws.count = 0;
  ws.on('pong', () => (ws.alive = true));
  ws.on('error', () => {});
  ws.on('close', () => leave(ws));
  ws.on('message', data => {
    if (++ws.count > 60) return; // saniyede en fazla 60 mesaj
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (!m || typeof m !== 'object') return;

    if (m.t === 'create' || m.t === 'join') {
      leave(ws);
      ws.name = String(m.name || 'Oyuncu').slice(0, 12);
      ws.car = num(m.car);
      let code = String(m.code || '').toUpperCase();
      if (m.t === 'create') {
        code = newCode();
        rooms.set(code, { players: new Set(), map: num(m.map) });
      }
      const room = rooms.get(code);
      if (!room) return send(ws, { t: 'error', msg: 'Oda bulunamadı' });
      if (room.players.size >= MAX) return send(ws, { t: 'error', msg: 'Oda dolu' });
      room.players.add(ws);
      ws.code = code;
      send(ws, { t: 'joined', code, id: ws.id, map: room.map, players: list(room) });
      cast(room, { t: 'players', players: list(room) }, ws);
      return;
    }

    const room = rooms.get(ws.code);
    if (!room) return;
    if (m.t === 'start' && ws === room.players.values().next().value) { // yalnızca oda sahibi
      cast(room, { t: 'start', map: room.map, seed: Math.random() * 1e9 | 0, countdown: 3 });
    } else if (m.t === 's') { // konum
      cast(room, { t: 's', id: ws.id, x: num(m.x), y: num(m.y), a: num(m.a) }, ws);
    } else if (m.t === 'finish') {
      cast(room, { t: 'finish', id: ws.id, time: num(m.time) });
    }
  });
});

setInterval(() => wss.clients.forEach(ws => (ws.count = 0)), 1000);
setInterval(() => wss.clients.forEach(ws => { // kopan bağlantıları temizle
  if (!ws.alive) return ws.terminate();
  ws.alive = false;
  ws.ping();
}), 30000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('Sunucu açık, port ' + PORT));
