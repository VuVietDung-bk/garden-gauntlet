// Local preview of seeded room states using the normal browser app and room protocol.
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { WebSocketServer } = require('ws');
const D = require('../../shared/data');
const E = require('../../shared/engine');
const AI = require('../../shared/ai');
const RoomManager = require('../../server/rooms');
const protocol = require('../../server/protocol');
const { serveStatic } = require('../../server/static');
const syncShared = require('../sync-shared');
const { scenes } = require('./scenarios');

const studyMode = process.argv.includes('--study');
const port = Number(process.env.GG_FIXTURE_PORT || (studyMode ? 31746 : 31745));
const host = process.env.GG_FIXTURE_HOST || '127.0.0.1';
const live = studyMode || process.argv.includes('--live');

function snapshot(scene) {
  const { game, code, mapDef } = scene;
  const seats = game.players.map((p, slot) => ({
    slot, playerId: p.id, kind: p.kind, aiLevel: p.aiLevel, name: p.name, color: p.color,
    accent: p.accent, avatar: p.avatar, ready: true, resumeToken: p.kind === 'human' ? randomUUID() : null
  }));
  // Preserve the last broadcast as viewable by the same clients at gameover.
  return { code, seats, status: 'playing', aiLevelVersion: D.AI_LEVEL_VERSION, mapId: game.mapId, game: structuredClone(game), mapDef,
    targetLaps: game.targetLaps, config: game.config, seed: game.config.seed, aiTakeover: scene.aiTakeover === true,
    allowSpectators: scene.allowSpectators !== false, createdAt: Date.now(), lastActivity: Date.now() };
}

function html(res, body) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  res.end(`<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Garden Gauntlet · B02</title><body>${body}</body></html>`);
}

function openScene(res, room, seat) {
  const user = { displayName: seat ? seat.name : 'Người xem fixture' };
  const session = seat ? { code: room.code, token: seat.resumeToken } : null;
  // The launch page seeds an ephemeral guest session, using the same resume key read by OnlineGame.
  const boot = JSON.stringify({ user, session }).replace(/</g, '\\u003c');
  html(res, `<script>
    const {user, session} = ${boot};
    localStorage.setItem('gg_auth', JSON.stringify({user}));
    localStorage.setItem('gg_seen_guide', '1');
    localStorage.setItem('gg_confirm', '1');
    if (session) localStorage.setItem('gg_session', JSON.stringify(session));
    else localStorage.removeItem('gg_session');
    location.replace('/');
  </script>`);
}

async function main() {
  if (studyMode && !['127.0.0.1', '::1'].includes(host)) throw new Error('Study rooms must listen on loopback');
  syncShared();
  const study = studyMode ? require('../ai-hard/study').createStudy() : null;
  if (study) study.scene.allowSpectators = false;
  const fixtures = study ? [study.scene] : scenes();
  if (!study && process.argv.includes('--u04')) fixtures.push(...require('./u04')(fixtures));
  if (!study && process.argv.includes('--u06')) fixtures.push(...require('./u06')(fixtures));
  if (!study && process.argv.includes('--u07')) fixtures.push(...require('./u07')(fixtures));
  const index = new Map(fixtures.map(scene => [scene.id, scene]));
  const rooms = new RoomManager({ D, E: study?.engine || E, AI: study?.ai || AI });
  if (study) study.attach(rooms);
  // Keep the seeded states available for repeated comparisons in a single preview session.
  rooms.scheduleReap = () => {};
  if (!live) {
    rooms.drive = room => { room.pumping = room.game.phase === 'move'; };
  }
  await rooms.restore(fixtures.map(snapshot));

  const server = http.createServer((req, res) => {
    const pathname = req.url.split('?')[0];
    if (study) {
      if (pathname === study.path) {
        const room = rooms.rooms[study.scene.code];
        return openScene(res, room, room.seats[0]);
      }
      return serveStatic(req, res);
    }
    if (pathname === '/_ui') {
      const list = fixtures.map(scene => {
        const room = rooms.rooms[scene.code];
        const links = room.seats.filter(s => s.kind === 'human').map(s => {
          const mark = s.playerId === scene.game.current ? ' (đang lượt)' : '';
          return `<a href="/_ui/${scene.id}/seat-${s.slot}">Ghế ${s.slot + 1}${mark}</a>`;
        });
        links.push(`<a href="/_ui/${scene.id}/spectator">Khán giả</a> · mã <code>${scene.code}</code>`);
        return `<li><strong>${scene.id}</strong> · ${links.join(' · ')}</li>`;
      }).join('');
      return html(res, `<h1>Garden Gauntlet · B02</h1><p>${live ? 'Bước đi và bot chạy tự động.' : 'Tạm dừng bước đi và bot để so ảnh.'}
        Mở từng ghế trong profile trình duyệt riêng. Khán giả chọn Watch a game rồi nhập mã phòng.</p><ul>${list}</ul>`);
    }
    if (pathname.startsWith('/_ui/')) {
      const [, , id, role] = pathname.split('/');
      const scene = index.get(id);
      const room = scene && rooms.rooms[scene.code];
      const seat = room && room.seats.find(s => s.kind === 'human' && role === 'seat-' + s.slot);
      if (!room || (!seat && role !== 'spectator')) {
        res.writeHead(404);
        return res.end('Unknown fixture or seat');
      }
      return openScene(res, room, seat);
    }
    serveStatic(req, res);
  });

  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 262144 });
  let conn = 0;
  wss.on('connection', (ws, req) => {
    if (study && req.headers.origin &&
        !['http://', 'https://'].some(scheme => req.headers.origin === scheme + req.headers.host)) {
      return ws.close(1008, 'Open the study link to join');
    }
    ws.connId = ++conn;
    ws.on('message', raw => {
      const msg = protocol.parse(raw.toString());
      if (!msg) return protocol.error(ws, 'bad_message', 'expected JSON with a t field');
      if (study) {
        const room = rooms.rooms[study.scene.code];
        const resume = msg.t === 'join_room' && msg.code === room.code && msg.resumeToken === room.seats[0].resumeToken;
        if (!resume && !['intent', 'leave'].includes(msg.t)) {
          return protocol.error(ws, 'not_allowed', 'Open the study link to join');
        }
      }
      const game = rooms.roomOf(ws)?.game;
      if (msg.t === 'intent' && game && game.winner !== null) {
        return protocol.error(ws, 'not_playing', 'the match has ended');
      }
      if (!rooms.handle(ws, msg)) protocol.error(ws, 'not_implemented', 'unsupported fixture message');
    });
    ws.on('close', () => rooms.onClose(ws));
    ws.on('error', () => {});
  });

  server.listen(port, host, () => {
    const address = host.includes(':') ? `[${host}]` : host;
    const url = `http://${address}:${server.address().port}`;
    if (study) console.log(`Study: ${url}${study.path}\nReplay: ${study.file}`);
    else console.log(`B02 fixture preview: ${url}/_ui`);
  });
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
