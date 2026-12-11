import http from 'node:http';
import { randomInt, randomUUID } from 'node:crypto';

const rooms = new Map();
const PORT = Number(process.env.PORT || 3000);
const ROOM_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_BODY = 16 * 1024;

function send(res, status, data) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type'
  });
  res.end(JSON.stringify(data));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > MAX_BODY) reject(new Error('İstek çok büyük.'));
    });
    req.on('end', () => {
      try { resolve(JSON.parse(raw || '{}')); }
      catch { reject(new Error('Geçersiz JSON.')); }
    });
    req.on('error', reject);
  });
}
function removeExpiredRooms() {
  const now = Date.now();
  for (const [id, room] of rooms) if (now - room.updatedAt > ROOM_TTL_MS) rooms.delete(id);
}
function makeRoomCode() {
  for (let i = 0; i < 100; i++) {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    if (!rooms.has(code)) return code;
  }
  throw new Error('Şu anda yeni oda oluşturulamıyor.');
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  removeExpiredRooms();
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && url.pathname === '/health') {
      return send(res, 200, { ok: true, name: 'satranc-multiplayer-server' });
    }
    if (req.method === 'POST' && url.pathname === '/rooms') {
      const body = await readBody(req);
      const room = makeRoomCode();
      const token = randomUUID();
      rooms.set(room, {
        players: [{ token, color: 'white' }],
        fen: typeof body.fen === 'string' ? body.fen : null,
        moves: [], status: 'waiting', version: 0, updatedAt: Date.now()
      });
      return send(res, 201, { room, token, color: 'white', status: 'waiting' });
    }
    if (req.method === 'POST' && url.pathname === '/join') {
      const body = await readBody(req);
      const roomCode = String(body.room || '').trim();
      const room = rooms.get(roomCode);
      if (!/^\d{6}$/.test(roomCode) || !room) return send(res, 404, { error: 'Oda bulunamadı.' });
      if (room.players.length >= 2) return send(res, 409, { error: 'Oda dolu.' });
      const token = randomUUID();
      room.players.push({ token, color: 'black' });
      room.status = 'playing'; room.updatedAt = Date.now(); room.version++;
      return send(res, 200, { room: roomCode, token, color: 'black', state: publicState(room) });
    }
    const match = url.pathname.match(/^\/rooms\/(\d{6})\/(state|move|leave)$/);
    if (!match) return send(res, 404, { error: 'Adres bulunamadı.' });
    const [, code, action] = match;
    const room = rooms.get(code);
    if (!room) return send(res, 404, { error: 'Oda bulunamadı veya süresi doldu.' });
    const token = url.searchParams.get('token');
    const player = room.players.find(p => p.token === token);
    if (!player) return send(res, 403, { error: 'Oyuncu anahtarı geçersiz.' });

    if (req.method === 'GET' && action === 'state') {
      room.updatedAt = Date.now();
      return send(res, 200, publicState(room));
    }
    if (req.method === 'POST' && action === 'move') {
      const body = await readBody(req);
      if (room.status !== 'playing' || room.players.length !== 2) return send(res, 409, { error: 'İkinci oyuncu bekleniyor.' });
      if (!body.move || typeof body.move !== 'object' || typeof body.fen !== 'string') return send(res, 400, { error: 'Hamle ve FEN bilgisi gerekli.' });
      const expected = room.moves.length ? (room.moves.at(-1).color === 'white' ? 'black' : 'white') : 'white';
      if (player.color !== expected) return send(res, 409, { error: 'Şu anda sıra rakipte.' });
      room.moves.push({ move: body.move, fen: body.fen, color: player.color, at: Date.now() });
      room.fen = body.fen; room.version++; room.updatedAt = Date.now();
      return send(res, 200, { ok: true, version: room.version });
    }
    if (req.method === 'POST' && action === 'leave') {
      room.players = room.players.filter(p => p.token !== token);
      room.status = 'waiting'; room.updatedAt = Date.now();
      if (room.players.length === 0) rooms.delete(code);
      return send(res, 200, { ok: true });
    }
    return send(res, 405, { error: 'Bu istek yöntemi desteklenmiyor.' });
  } catch (error) {
    return send(res, 400, { error: error.message || 'İstek işlenemedi.' });
  }
});
function publicState(room) {
  return { fen: room.fen, moves: room.moves, status: room.status, players: room.players.length, version: room.version };
}
server.listen(PORT, '0.0.0.0', () => console.log(`Satranç sunucusu ${PORT} portunda çalışıyor.`));
