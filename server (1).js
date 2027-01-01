// Hill Rush 1v1 sunucusu
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { WebSocketServer } = require('ws');
const GAME = path.join(__dirname, 'index.html');
const GRACE = +process.env.GRACE || 10000;   // kopan oyuncuyu bekleme süresi
const COUNT = 3500;                          // geri sayım
const MAXMS = 30;                            // saniyede en fazla metre (hile freni)
const players = new Map();                   // id -> {id,key,name,ws,room,timer}
const rooms = new Map();                     // kod -> oda

const server = http.createServer((q, r) => {
  const u = q.url.split('?')[0];
  if ((u === '/' || u === '/index.html') && fs.existsSync(GAME)) {
    r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return fs.createReadStream(GAME).pipe(r);
  }
  r.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  r.end('Hill Rush sunucusu çalışıyor. Açık oda: ' + rooms.size);
});
const wss = new WebSocketServer({ server, maxPayload: 8192 });

const send = (p, m) => { if (p && p.ws && p.ws.readyState === 1) p.ws.send(JSON.stringify(m)); };
const all = (room, m) => room.list.forEach(id => send(players.get(id), m));
const info = room => ({ t: 'room', code: room.code, host: room.list[0], opt: room.opt, state: room.state,
  players: room.list.map(id => ({ id, name: players.get(id).name, ready: !!room.ready[id], on: !!players.get(id).ws })) });
const push = room => all(room, info(room));

function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c; do { c = Array.from({ length: 5 }, () => A[crypto.randomInt(A.length)]).join(''); } while (rooms.has(c));
  return c;
}
function finish(room, winner, why) {
  if (room.state !== 'race') return;
  room.state = 'lobby'; room.ready = {};
  all(room, { t: 'result', winner, why, prog: room.prog });
  push(room);
}
function leave(p) {
  const room = rooms.get(p.room); p.room = null; clearTimeout(p.timer);
  if (!room) return;
  const other = room.list.find(id => id !== p.id);
  if (other && room.state === 'race') finish(room, other, 'left');
  room.list = room.list.filter(id => id !== p.id);
  delete room.ready[p.id];
  send(p, { t: 'left' });
  if (room.list.length) push(room); else rooms.delete(room.code);
}
// ikisi de yanarsa: uzağa giden kazanır
function judge(room) {
  const [a, b] = room.list, A = room.prog[a] || 0, B = room.prog[b] || 0;
  if (room.out[a] && room.out[b]) finish(room, A === B ? null : A > B ? a : b, 'out');
  else if (room.out[a] && B > A) finish(room, b, 'out');
  else if (room.out[b] && A > B) finish(room, a, 'out');
}
function enter(p, room) {
  if (p.room === room.code) return push(room);
  leave(p);
  if (!rooms.has(room.code)) rooms.set(room.code, room);
  room.list.push(p.id); p.room = room.code; push(room);
}

const handlers = {
  create(p) { leave(p); enter(p, { code: newCode(), list: [], ready: {}, state: 'lobby', opt: { map: 1, dist: 500, equal: true, car: 0 } }); },
  join(p, m) {
    const room = rooms.get(String(m.code || '').toUpperCase().trim());
    if (!room) return send(p, { t: 'err', msg: 'Böyle bir oda yok' });
    if (room.code !== p.room && room.list.length >= 2) return send(p, { t: 'err', msg: 'Oda dolu' });
    enter(p, room);
  },
  leave,
  opt(p, m) {
    const room = rooms.get(p.room);
    if (!room || room.list[0] !== p.id || room.state !== 'lobby') return;
    const o = room.opt;
    if ([1, 2, 9, 10, 11].includes(m.map)) o.map = m.map;
    if ([300, 500, 1000, 2000].includes(m.dist)) o.dist = m.dist;
    if (typeof m.equal === 'boolean') o.equal = m.equal;
    if (Number.isInteger(m.car) && m.car >= 0 && m.car < 100) o.car = m.car;
    room.ready = {}; push(room);
  },
  ready(p) {
    const room = rooms.get(p.room);
    if (!room || room.state !== 'lobby') return;
    room.ready[p.id] = !room.ready[p.id];
    if (room.list.length === 2 && room.list.every(id => room.ready[id] && players.get(id).ws)) {
      Object.assign(room, { state: 'race', prog: {}, out: {}, startAt: Date.now() + COUNT });
      push(room);
      all(room, { t: 'start', in: COUNT, seed: crypto.randomInt(997), opt: room.opt });
    } else push(room);
  },
  prog(p, m) {
    const room = rooms.get(p.room);
    if (!room || room.state !== 'race' || room.out[p.id]) return;
    const sec = (Date.now() - room.startAt) / 1000, d = Number(m.d);
    if (sec < 0 || !(d >= 0) || d > sec * MAXMS + 20) return;
    room.prog[p.id] = Math.max(room.prog[p.id] || 0, Math.min(d, room.opt.dist));
    room.list.filter(id => id !== p.id).forEach(id => send(players.get(id), { t: 'prog', d: room.prog[p.id] }));
    if (room.prog[p.id] >= room.opt.dist) return finish(room, p.id, 'finish');
    judge(room);
  },
  out(p) {
    const room = rooms.get(p.room);
    if (!room || room.state !== 'race') return;
    room.out[p.id] = true;
    room.list.filter(id => id !== p.id).forEach(id => send(players.get(id), { t: 'rivalout' }));
    judge(room);
  },
  who(p, m) {
    const list = (Array.isArray(m.ids) ? m.ids : []).slice(0, 50).map(id => {
      const f = players.get(String(id)); return { id, on: !!(f && f.ws), name: f && f.name };
    });
    send(p, { t: 'who', list });
  },
  friend(p, m) {   // arkadaşlık isteği / kabulü
    const f = players.get(String(m.to || '').toUpperCase());
    if (!f || !f.ws || f === p) return send(p, { t: 'err', msg: 'Oyuncu bulunamadı veya çevrimdışı' });
    send(f, { t: m.accept ? 'friendok' : 'friendreq', id: p.id, name: p.name });
    if (!m.accept) send(p, { t: 'info', msg: 'İstek gönderildi' });
  },
  invite(p, m) {
    const f = players.get(String(m.to || ''));
    if (!f || !f.ws) return send(p, { t: 'err', msg: 'Arkadaşın çevrimdışı' });
    if (p.room) send(f, { t: 'invite', id: p.id, name: p.name, code: p.room });
  },
};

wss.on('connection', ws => {
  let me = null;
  ws.alive = true; ws.on('pong', () => (ws.alive = true));
  ws.on('error', () => {});
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.t !== 'string') return;
    if (m.t === 'hello') {
      const id = String(m.id || ''), key = String(m.key || '');
      if (!/^[A-Z0-9]{6}$/.test(id) || key.length < 10) return ws.close();
      let p = players.get(id);
      if (p && p.key !== key) return ws.close(4001);
      if (!p) players.set(id, (p = { id, key, room: null }));
      if (p.ws && p.ws !== ws) p.ws.close(4000);
      clearTimeout(p.timer);
      p.ws = ws; p.name = String(m.name || 'Oyuncu').slice(0, 20); me = p;
      send(p, { t: 'ok' });
      const room = rooms.get(p.room);
      if (room) push(room); else { p.room = null; send(p, { t: 'left' }); }
      return;
    }
    if (me && me.ws === ws && Object.hasOwn(handlers, m.t)) handlers[m.t](me, m);
  });
  ws.on('close', () => {
    if (!me || me.ws !== ws) return;
    me.ws = null;
    const room = rooms.get(me.room);
    if (room) push(room);
    me.timer = setTimeout(() => leave(me), GRACE);
  });
});
setInterval(() => wss.clients.forEach(w => { if (!w.alive) return w.terminate(); w.alive = false; w.ping(); }), 15000);
server.listen(process.env.PORT || 3000, () => console.log('Hill Rush sunucusu hazır'));
