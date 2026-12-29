const timing = require('./campaign-timing');
/*
 * RoomManager (ONLINE_PLAN.md §4) — all realtime room state lives in RAM. Owns the room
 * lifecycle lobby → playing → ended, the 4 seats, room codes, and the lobby protocol
 * (create/join/lobby_set/lobby_config/start/leave). Intent → engine routing (§5.4) and the
 * step animation pump land in later steps; `start` here just builds the game and broadcasts it.
 *
 * A room:
 *   { code, hostConnId, status, mapId, targetLaps, config,
 *     seats:[ {slot, kind:'open'|'human'|'ai', name, color, accent, avatar, ready,
 *              connId, userId, aiLevel, playerId} ],
 *     game, seed, actionLog, conns:Map<connId,ws>, createdAt, lastActivity }
 */
const protocol = require('./protocol');
const Appearance = require('../shared/appearance');
const gameloop = require('./gameloop');
const M = require('../shared/maps.js');
const { validateMap } = require('./maps-loader');
const { performance } = require('node:perf_hooks');
const createAiObserver = require('./ai-observer');
const Replay = require('../shared/replay');
const Profiles=require('../shared/bot-profiles');
const rulesVersion = require('../scripts/rules-version')();

var MAX_SEATS = 4;
// Room-code alphabet: base32 without look-alikes (no 0/O/1/I) — easy to read out loud.
var CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
var CODE_LEN = 5;
var AVATAR_MAX = 200000;                                  // fits a 64px JPEG data-URL
function isImgAvatar(a) { return typeof a === 'string' && a.indexOf('data:') === 0; }

function RoomManager(deps) {
  this.D = deps.D;
  this.E = deps.E;
  this.AI = deps.AI;               // drives AI seats and disconnected humans (§7)
  this.erisEnabled=deps.erisEnabled===undefined?process.env.GG_ERIS_ENABLED!=='false':deps.erisEnabled;
  this.hardEnabled = deps.hardEnabled === undefined ? process.env.GG_HARD_ENABLED !== 'false' : deps.hardEnabled;
  this.aiObserver = deps.aiObserver || createAiObserver({ log: deps.aiLog });
  this.db = deps.db || null;       // §8/§9 persistence (may be null in unit tests)
  this.campaignService = deps.campaign || null;
  this.rooms = {};                 // code -> room
  // Server-paced walk speed (§6): ms between auto-advanced tiles. Tests can lower it.
  this.stepDelay = deps.stepDelay || Number(process.env.GG_STEP_MS) || 300;
  // Pace of server-driven AI actions (§7). Tests can lower it.
  this.aiDelay = deps.aiDelay || Number(process.env.GG_AI_MS) || 500;
  // Grace period a PLAYING room survives with zero connections, so a lone player can reload and
  // rejoin (§7). After it lapses with nobody back, the room is reaped.
  this.reapMs = deps.reapMs || Number(process.env.GG_REAP_MS) || 120000;
  // C1 (persist rooms): how often the live-room snapshot is pushed to the db (debounced — a game
  // in progress snapshots at most this often), and how long a room restored after a restart waits
  // for its players to reconnect before being reaped.
  this.persistMs = deps.persistMs || Number(process.env.GG_ROOM_PERSIST_MS) || 3000;
  this.restoreGraceMs = deps.restoreGraceMs || Number(process.env.GG_RESTORE_GRACE_MS) || 600000;
  this._persistTimer = null;
}

var AI_MAX_ACTIONS = 40;           // safety cap per AI turn (mirrors the client)

function genToken() {
  var s = '';
  for (var i = 0; i < 3; i++) s += Math.floor(Math.random() * 0x100000000).toString(16);
  return s;
}

// ---- helpers ---------------------------------------------------------------

RoomManager.prototype.genCode = function () {
  for (var tries = 0; tries < 10000; tries++) {
    var c = '';
    for (var i = 0; i < CODE_LEN; i++) c += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    if (!this.rooms[c]) return c;
  }
  throw new Error('could not allocate a unique room code');
};

RoomManager.prototype.newSeed = function () {
  // 31-bit positive int; engine seedRng coerces to uint32 anyway.
  return (Math.floor(Math.random() * 0x7fffffff)) >>> 0;
};

RoomManager.prototype.paletteSeat = function (slot) {
  var base = this.D.PLAYERS[slot] || this.D.PLAYERS[0];
  return { color: base.color, accent: base.accent, avatar: base.avatar, name: base.name };
};

RoomManager.prototype.makeSeats = function () {
  var seats = [];
  for (var i = 0; i < MAX_SEATS; i++) {
    var pal = this.paletteSeat(i);
    seats.push({ slot: i, kind: 'open', name: pal.name, color: pal.color, accent: pal.accent,
      avatar: pal.avatar, ready: false, connId: null, userId: null, aiLevel: this.D.DEFAULT_AI_LEVEL, playerId: null });
  }
  return seats;
};

RoomManager.prototype.activeSeats = function (room) {
  return room.seats.filter(function (s) { return s.kind === 'human' || s.kind === 'ai'; });
};

// Sanitized seat for the wire (drop internal-only fields, expose a connected flag).
function seatWire(s) {
  return { slot: s.slot, kind: s.kind, name: s.name, color: s.color, accent: s.accent,
    avatar: s.avatar, ready: s.ready, connected: s.connId !== null, aiLevel: s.aiLevel,
    profileId:s.profileId||null,profileVersion:s.profileVersion||null,userId: s.userId, playerId: s.playerId };
}

function changeLobbySetup(room, label) {
  room.setupRevision = (room.setupRevision || 0) + 1;
  room.setupChange = label;
  for (const seat of room.seats) if (seat.kind === 'human') seat.ready = false;
}

RoomManager.prototype.roomView = function (room) {
  var hostSlot = null;
  var map = room.game?.map || this.D.MAPS[room.mapId];
  room.seats.forEach(function (s) { if (s.connId !== null && s.connId === room.hostConnId) hostSlot = s.slot; });
  return {
    code: room.code, status: room.status, aiLevels: this.availableAiLevels(),botProfiles:this.profileChoices(room),
    aiLevelVersion: this.D.AI_LEVEL_VERSION, mapId: room.mapId,
    mapName: map?.name || room.mapId,
    hostId: room.hostConnId, hostSlot: hostSlot, targetLaps: room.targetLaps, config: room.config,
    aiTakeover: room.aiTakeover !== false,
    allowSpectators: room.allowSpectators !== false,
    spectators: room.spectators ? room.spectators.size : 0,
    ...(room.status === 'lobby' && !room.campaign ? {
      setupRevision: room.setupRevision || 0, setupChange: room.setupChange,
      mapStats: map ? { tiles: map.tiles.length, checkpoints: map.checkpoints.length,
        forks: map.tiles.filter(tile => tile.out.length > 1).length,
        pathTiles: map.tiles.filter(tile => tile.kind !== 'start' && tile.kind !== 'checkpoint').length } : undefined
    } : {}),
    seats: room.seats.map(seatWire)
  };
};

RoomManager.prototype.availableAiLevels = function () {
  return this.hardEnabled ? this.D.AI_LEVELS : this.D.AI_LEVELS.filter(function (level) { return level !== 'hard'; });
};

RoomManager.prototype.aiReport = function () {
  return Object.assign({ event: 'gg.ai.summary', aiLevelVersion: this.D.AI_LEVEL_VERSION, hardEnabled: this.hardEnabled }, this.aiObserver.snapshot());
};

// Send the room snapshot to one connection, tagged with which slot is theirs and that seat's
// private resume token (so the client can rejoin this exact seat after a disconnect — §7).
RoomManager.prototype.sendRoom = function (ws, room) {
  if (room.campaign?.starting) return;
  var youSlot = null, youToken = null;
  room.seats.forEach(function (s) { if (s.connId === ws.connId) { youSlot = s.slot; youToken = s.resumeToken; } });
  var v = this.roomView(room);
  v.youSlot = youSlot;
  v.youToken = youToken;
  protocol.send(ws, 'room', v);
};

RoomManager.prototype.broadcastRoom = function (room) {
  var self = this;
  timing.span('broadcast.room', function () {
    room.conns.forEach(function (ws) { self.sendRoom(ws, room); });
    if (room.spectators) room.spectators.forEach(function (ws) { self.sendRoom(ws, room); });
  });
};

RoomManager.prototype.broadcast = function (room, t, payload) {
  if (room.campaign?.starting) return;
  timing.span('broadcast.'+t, function () {
    room.conns.forEach(function (ws) { protocol.send(ws, t, payload); });
    if (room.spectators) room.spectators.forEach(function (ws) { protocol.send(ws, t, payload); });
  });
};

RoomManager.prototype.touch = function (room) {
  if(room.campaign&&room.game?.campaign){room.campaign.petrified=Object.fromEntries(room.game.players.filter(p=>p.kind==='human').map(p=>[p.id,!!p.petrified]));room.campaign.ownedUpkeepTicks={...room.game.campaign.ownedUpkeepTicks};}
  room.lastActivity = Date.now(); this.schedulePersist();
};

RoomManager.prototype.attach = function (ws, room, slot) {
  ws.roomCode = room.code;
  ws.slot = slot;
  room.conns.set(ws.connId, ws);
  if (room.reapTimer) { clearTimeout(room.reapTimer); room.reapTimer = null; }   // someone's back
};

// ---- dispatch --------------------------------------------------------------

RoomManager.prototype.handle = function (ws, msg) {
  if (this.handleCampaign(ws, msg)) return true;
  if (this.roomOf(ws)?.campaign && ['start','lobby_set','lobby_config','reorder','kick'].includes(msg.t)) {
    protocol.error(ws, 'campaign_fixed', 'Campaign settings and roster are fixed by the stage.'); return true;
  }
  switch (msg.t) {
    case 'create_room': return this.createRoom(ws, msg);
    case 'join_room': return this.joinRoom(ws, msg);
    case 'lobby_set': return this.lobbySet(ws, msg);
    case 'lobby_config': return this.lobbyConfig(ws, msg);
    case 'start': return this.start(ws, msg);
    case 'intent': return this.intent(ws, msg);
    case 'export_match': return this.exportMatch(ws);
    case 'spectate': return this.spectate(ws, msg);
    case 'unspectate': this.stopSpectating(ws); return true;
    case 'leave': return this.leave(ws);
    case 'kick': return this.kick(ws, msg);
    case 'reorder': return this.reorder(ws, msg);
    default: return false;      // not ours — let the caller reply not_implemented
  }
};

RoomManager.prototype.slotOfPlayer = function (room, playerId) {
  for (var i = 0; i < room.seats.length; i++) if (room.seats[i].playerId === playerId) return room.seats[i].slot;
  return null;
};

RoomManager.prototype.roomOf = function (ws) {
  return ws.roomCode ? this.rooms[ws.roomCode] : null;
};
RoomManager.prototype.seatOf = function (ws, room) {
  for (var i = 0; i < room.seats.length; i++) if (room.seats[i].connId === ws.connId) return room.seats[i];
  return null;
};

// ---- lobby actions ---------------------------------------------------------

RoomManager.prototype.createRoom = function (ws, msg) {
  if (this.roomOf(ws)) { protocol.error(ws, 'already_in_room', 'leave your current room first'); return true; }
  var mapId = (msg.mapId && this.D.MAP_LIST.some(function (entry) { return entry.id === msg.mapId; })) ? msg.mapId : (this.D.MAP_LIST[0] && this.D.MAP_LIST[0].id);
  if (!mapId) { protocol.error(ws, 'no_maps', 'server has no maps loaded'); return true; }

  if (ws.spectateCode) this.stopSpectating(ws);   // was watching another room -> stop first
  var room = {
    code: this.genCode(), hostConnId: ws.connId, status: 'lobby',
    mapId: mapId, targetLaps: this.D.CONFIG.defaultTargetLaps, config: {},
    aiTakeover: true,                    // §7: AI covers a disconnected human (host can turn off)
    allowSpectators: true,               // §15.2: anyone with the code may watch a game in progress
    seats: this.makeSeats(), game: null, seed: null, actionLog: [],
    conns: new Map(), spectators: new Map(), createdAt: Date.now(), lastActivity: Date.now()
  };
  this.applyConfig(room, msg.config);
  this.rooms[room.code] = room;

  var seat = room.seats[0];
  seat.kind = 'human'; seat.connId = ws.connId; seat.ready = false; seat.resumeToken = genToken();
  this.identify(seat, ws, msg);
  this.attach(ws, room, 0);

  this.sendRoom(ws, room);
  return true;
};

// Fill a human seat's name/avatar/userId from the message and any signed-in account on the ws.
RoomManager.prototype.identify = function (seat, ws, msg) {
  seat.userId = ws.userId || null;
  if (msg.name) seat.name = String(msg.name).slice(0, 24);
  else if (ws.userName) seat.name = String(ws.userName).slice(0, 24);
  // Avatar may be an emoji OR an uploaded image data-URL — keep the WHOLE value (don't truncate to
  // a few chars, which broke image avatars); the seat carries it for display (roomView is infrequent).
  if (msg.avatar) seat.avatar = String(msg.avatar).slice(0, AVATAR_MAX);
  else if (ws.userAvatar) seat.avatar = String(ws.userAvatar).slice(0, AVATAR_MAX);
};

RoomManager.prototype.joinRoom = function (ws, msg) {
  if (msg.resumeToken) return this.rejoin(ws, msg);   // reconnecting to an existing seat (§7)
  if (this.roomOf(ws)) { protocol.error(ws, 'already_in_room', 'leave your current room first'); return true; }
  if (ws.spectateCode) this.stopSpectating(ws);       // was watching -> take a seat instead
  var code = (msg.code || '').toUpperCase();
  var room = this.rooms[code];
  if (!room) { protocol.error(ws, 'no_such_room', 'no room with code ' + code); return true; }
  if (room.campaign && msg.ordinaryOnly === true) { protocol.error(ws, 'not_online_room', 'This code belongs to Campaign.'); return true; }
  if (room.campaign) return this.joinCampaign(ws, msg, room);
  if (msg.campaignOnly === true) { protocol.error(ws, 'not_campaign', 'That code belongs to an Online room.'); return true; }

  // Returning player: if a seat in this room already belongs to this ACCOUNT, reclaim it — a
  // "rejoin by code" that works in the lobby OR mid-game. This is what lets someone who left (or
  // whose old socket is still lingering as a ghost) get back into their own seat instead of
  // hitting "room full" / "game already started". Only logged-in users have a stable identity.
  if (ws.userId) {
    for (var j = 0; j < room.seats.length; j++) {
      if (room.seats[j].userId && room.seats[j].userId === ws.userId) return this.reclaimSeat(ws, room, room.seats[j], msg);
    }
  }
  if (room.status !== 'lobby') { protocol.error(ws, 'not_joinable', 'game already started'); return true; }

  var seat = null;
  for (var i = 0; i < room.seats.length; i++) if (room.seats[i].kind === 'open') { seat = room.seats[i]; break; }
  if (!seat) { protocol.error(ws, 'room_full', 'no open seats'); return true; }

  seat.kind = 'human'; seat.connId = ws.connId; seat.ready = false; seat.resumeToken = genToken();
  this.identify(seat, ws, msg);
  this.attach(ws, room, seat.slot);
  this.touch(room);

  this.broadcastRoom(room);
  return true;
};

// Take (back) over a seat that already belongs to this account — used by join-by-code when the
// caller owns a seat here. Evicts any stale socket parked on the seat, reattaches, restores the
// host if it had vanished, and (mid-game) re-syncs the client with the current state.
RoomManager.prototype.reclaimSeat = function (ws, room, seat, msg) {
  if (seat.connId !== null && seat.connId !== ws.connId) {   // drop a lingering/old connection
    var old = room.conns.get(seat.connId);
    if (old) { old.roomCode = null; old.slot = null; }
    room.conns.delete(seat.connId);
  }
  seat.kind = 'human';
  seat.connId = ws.connId;
  if (!seat.resumeToken) seat.resumeToken = genToken();
  this.identify(seat, ws, msg);                              // refresh name/avatar/userId
  this.attach(ws, room, seat.slot);
  if (room.hostConnId === null) room.hostConnId = ws.connId; // nobody hosting -> you host
  this.touch(room);
  this.broadcastRoom(room);
  if (room.status === 'playing' && room.game) protocol.send(ws, 'state', { game: room.game, seq: room.seq });
  this.drive(room);                                          // AI was covering your seat? it stops now
  return true;
};

// Reconnect to a specific seat by its resume token (works in lobby OR mid-game). Reattaches the
// new connection, restores the host if it had vanished, and re-syncs this client with the state.
RoomManager.prototype.rejoin = function (ws, msg) {
  if (this.roomOf(ws)) this.detach(ws, this.roomOf(ws));
  if (ws.spectateCode) this.stopSpectating(ws);
  var code = (msg.code || '').toUpperCase();
  var room = this.rooms[code];
  if (!room) { protocol.error(ws, 'cannot_resume', 'that room no longer exists'); return true; }
  if (room.campaign) return this.joinCampaign(ws, msg, room);
  var seat = null;
  for (var i = 0; i < room.seats.length; i++) if (room.seats[i].resumeToken && room.seats[i].resumeToken === msg.resumeToken) { seat = room.seats[i]; break; }
  if (!seat) { protocol.error(ws, 'cannot_resume', 'your seat is no longer available'); return true; }

  const previous = seat.connId;
  if (previous !== null && previous !== ws.connId) {
    const old = room.conns.get(previous);
    if (old) { old.roomCode = null; old.slot = null; }
    room.conns.delete(previous);
    if (room.hostConnId === previous) room.hostConnId = ws.connId;
  }
  seat.connId = ws.connId;
  this.attach(ws, room, seat.slot);
  if (room.hostConnId === null) room.hostConnId = ws.connId;   // nobody hosting -> you host
  this.touch(room);

  this.broadcastRoom(room);                                    // everyone: this seat reconnected
  if (room.game && room.status !== 'lobby') protocol.send(ws, 'state', { game: room.game, seq: room.seq });
  this.drive(room);                                            // if AI was covering this seat, it stops now
  return true;
};

// A player edits their own seat; the host may retype open<->ai seats and set aiLevel.
RoomManager.prototype.lobbySet = function (ws, msg) {
  var room = this.roomOf(ws);
  if (!room) { protocol.error(ws, 'not_in_room', 'join a room first'); return true; }
  if (room.status !== 'lobby') { protocol.error(ws, 'not_in_lobby', 'game already started'); return true; }
  var mine = this.seatOf(ws, room);
  var isHost = ws.connId === room.hostConnId;
  var s = msg.slot || {};

  // Host adding/removing an AI seat (or changing its level) — targets a seat by index.
  if (msg.seatKind !== undefined || msg.targetSlot !== undefined) {
    if (!isHost) { protocol.error(ws, 'not_host', 'only the host manages AI seats'); return true; }
    var t = Number.isInteger(msg.targetSlot) ? room.seats[msg.targetSlot] : null;
    if (!t) { protocol.error(ws, 'bad_seat', 'no such seat'); return true; }
    if (t.kind === 'human') { protocol.error(ws, 'seat_taken', 'that seat has a player'); return true; }
    var kind = msg.seatKind === undefined ? t.kind : msg.seatKind;
    if (kind !== 'ai' && kind !== 'open') { protocol.error(ws, 'bad_seat', 'choose an AI or open seat'); return true; }
    if (msg.aiLevelVersion !== undefined && (!Number.isInteger(msg.aiLevelVersion) || msg.aiLevelVersion < 0 || msg.aiLevelVersion > this.D.AI_LEVEL_VERSION)) {
      protocol.error(ws, 'bad_ai_version', 'Reload the page to update the AI levels.'); return true;
    }
    // Old apps echo the room's version without knowing its new labels. Require
    // the client's own declaration before interpreting "easy" as the new policy.
    if (msg.aiLevelVersion === 2 && msg.clientAiLevelVersion !== 2) {
      protocol.error(ws, 'bad_ai_version', 'Reload the page to update the AI levels.'); return true;
    }
    if (msg.slot !== undefined && (!msg.slot || typeof msg.slot !== 'object' || Array.isArray(msg.slot))) {
      protocol.error(ws, 'bad_ai_level', 'Choose an available AI level.'); return true;
    }
    var level = s.aiLevel;
    if (level !== undefined && !Object.prototype.hasOwnProperty.call(this.D.AI_LEVEL_LABELS, level)) {
      protocol.error(ws, 'bad_ai_level', 'Choose an available AI level.'); return true;
    }
    // Clients from before the rename used hard to refer to the Medium policy.
    if (level !== undefined) level = this.D.migrateAiLevel(level, msg.aiLevelVersion, null);
    if (level !== undefined && (kind !== 'ai' || !this.availableAiLevels().includes(level)&&!(s.profileId==='eris'&&level==='hard'&&this.erisEnabled))) {
      protocol.error(ws, 'bad_ai_level', 'Choose an available AI level.'); return true;
    }
    var requested=s.profileId!==undefined?Profiles.get(s.profileId):level!==undefined?Profiles.get('builtin-'+level):kind==='ai'?Profiles.get(t.profileId||'builtin-'+(t.aiLevel||this.D.DEFAULT_AI_LEVEL)):null;
    if(kind==='ai'&&(!requested||s.profileVersion!==undefined&&s.profileVersion!==requested.version||!Profiles.available(this.profileOptions()).includes(requested))){protocol.error(ws,'profile_unavailable','Choose an available bot profile.');return true;}
    if(kind==='ai'&&level!==undefined&&level!==requested.baseLevel){protocol.error(ws,'profile_mismatch','The bot profile and difficulty disagree.');return true;}
    if(kind==='ai'&&!Profiles.supports(requested,room.config?.gameMode||'race')){protocol.error(ws,'profile_mode','Eris is unavailable in Survival. Choose another bot.');return true;}
    if(requested?.unlockStageId&&ws._profileGrant!==requested.id){protocol.error(ws,'bot_locked','This host must unlock Eris first.');return true;}
    t.profileId=kind==='ai'?requested.id:null;t.profileVersion=kind==='ai'?requested.version:null;
    t.aiLevel = kind === 'ai' ? (level || (t.kind === 'ai' ? t.aiLevel : this.D.DEFAULT_AI_LEVEL)) : this.D.DEFAULT_AI_LEVEL;
    if(kind==='ai'&&requested?.id==='eris'){t.aiLevel=requested.baseLevel;t.name=requested.name;t.avatar='profile:eris';}else if(t.name==='Eris'){t.name=this.paletteSeat(t.slot).name;}
    if (kind === 'open' && t.kind === 'ai') t.avatar = this.paletteSeat(t.slot).avatar;
    t.kind = kind;
    Appearance.assignBotAvatars(room.seats);
    t.ready = kind === 'ai';
    changeLobbySetup(room, 'The host changed the roster');
    t.connId = null;
    this.touch(room); this.broadcastRoom(room);
    return true;
  }

  // Otherwise it's the caller editing their own seat.
  if (!mine) { protocol.error(ws, 'no_seat', 'you have no seat here'); return true; }
  if (typeof s.color === 'string') mine.color = s.color.slice(0, 16);
  if (typeof s.accent === 'string') mine.accent = s.accent.slice(0, 16);
  if (typeof s.avatar === 'string') mine.avatar = s.avatar.slice(0, AVATAR_MAX);
  if (typeof s.name === 'string') mine.name = s.name.slice(0, 24);
  if (typeof s.ready === 'boolean') {
    if (msg.setupRevision !== undefined && msg.setupRevision !== (room.setupRevision || 0)) {
      protocol.error(ws, 'stale_ready', 'The room changed. Review the current settings before readying.'); return true;
    }
    mine.ready = s.ready;
  }
  this.touch(room);
  this.broadcastRoom(room);
  return true;
};

RoomManager.prototype.applyConfig = function (room, config) {
  if (!config || typeof config !== 'object') return;
  if (typeof config.targetLaps === 'number' && config.targetLaps >= 1 && config.targetLaps <= 20) {
    room.targetLaps = Math.floor(config.targetLaps);
  }
  // Remaining overrides (Hạng mục 3 config) are passed straight into createGame; keep only the
  // ones that are plain JSON scalars/objects and never the reserved seed (server owns the seed).
  var over = {};
  for (var k in config) {
    if (!config.hasOwnProperty(k) || k === 'targetLaps' || k === 'seed') continue;
    var v = config[k];
    if (v === null || typeof v !== 'function') over[k] = v;
  }
  room.config = over;
};

RoomManager.prototype.lobbyConfig = function (ws, msg) {
  const room = this.roomOf(ws);
  const reply = (code, message) => {
    if (Number.isSafeInteger(msg.setupId)) protocol.send(ws, 'lobby_config_ack', { setupId: msg.setupId, code, message });
    else if (code) protocol.error(ws, code, message);
  };
  if (!room) { reply('not_in_room', 'Join a room first.'); return true; }
  if (ws.connId !== room.hostConnId || room.status !== 'lobby') { reply('not_host', 'Only the host can edit a waiting room.'); return true; }
  const selection = room.mapSelection = (room.mapSelection || 0) + 1;
  room.pendingMap = false;
  const complete = (mapId, uploaded) => {
    const before = JSON.stringify([room.mapId, room.targetLaps, room.config, room.aiTakeover, room.allowSpectators]);
    if (mapId) room.mapId = mapId;
    this.applyRestConfig(room, msg);
    const after = JSON.stringify([room.mapId, room.targetLaps, room.config, room.aiTakeover, room.allowSpectators]);
    if (before !== after || uploaded) changeLobbySetup(room, mapId ? 'The host changed the map' : 'The host updated match settings');
    this.touch(room); this.broadcastRoom(room);
    reply();
  };
  if (msg.mapJson) {
    const validation = validateMap(msg.mapJson, M);
    if (!validation.ok) { reply('bad_map', 'Could not use the uploaded map. ' + validation.error); return true; }
    const key = 'upload:' + room.code;
    validation.built.id = key;
    this.D.MAPS[key] = validation.built;
    complete(key, true);
  } else if (msg.mapId && msg.mapId !== room.mapId) {
    if (this.D.MAP_LIST.some(entry => entry.id === msg.mapId)) complete(msg.mapId);
    else {
      room.pendingMap = true;
      this.materializeMap(ws, msg.mapId, error => {
        if (room.mapSelection !== selection || this.rooms[room.code] !== room) return;
        room.pendingMap = false;
        if (room.status !== 'lobby' || room.hostConnId !== ws.connId) return;
        if (error) reply('bad_map', 'Could not change the map. ' + error + '.');
        else complete(msg.mapId);
      });
    }
  } else complete();
  return true;
};

// Apply the non-map lobby settings (kept separate so the async map path can reuse it).
RoomManager.prototype.applyRestConfig = function (room, msg) {
  if (typeof msg.aiTakeover === 'boolean') room.aiTakeover = msg.aiTakeover;
  if (typeof msg.allowSpectators === 'boolean') {
    room.allowSpectators = msg.allowSpectators;
    // Turning spectators off evicts anyone currently watching.
    if (!msg.allowSpectators && room.spectators) {
      var self = this;
      room.spectators.forEach(function (sws) { sws.spectateCode = null; sws.spectator = false; protocol.error(sws, 'spectate_disabled', 'the host turned off spectators'); });
      room.spectators.clear();
    }
  }
  this.applyConfig(room, msg.config);
};

// Fetch/validate/cache a custom map (custom:<recordId>) into D.MAPS under its client-facing key.
// Check ownership or public visibility on every room selection, including cached map IDs.
RoomManager.prototype.materializeMap = function (ws, mapId, cb) {
  if (String(mapId).indexOf('custom:') !== 0) return cb('unknown map ' + mapId);
  if (!this.db) return cb('custom maps need a database');
  var recId = String(mapId).slice('custom:'.length);
  var self = this;
  this.db.getMap(recId).then(function (rec) {
    if (!rec) return cb('that map no longer exists');
    if (!rec.isPublic && rec.ownerId !== ws.userId) return cb('you cannot use that map');
    var v = validateMap(rec.json, M);
    if (!v.ok) return cb('map is invalid: ' + v.error);
    v.built.id = mapId; v.built.name = rec.name || v.built.name;   // key it under the client-facing id
    self.D.MAPS[mapId] = v.built;                                    // RAM cache (not added to MAP_LIST)
    cb(null);
  }).catch(function () { cb('could not load that map'); });
};

// ---- spectators (§15.2): read-only viewers of a game in progress -----------

// Attach a read-only viewer to a PLAYING room. Spectators live in room.spectators (separate from
// the seated `conns`) so they never touch seat/host/turn logic; `intent` from them is refused
// (no seat). They receive the same room/state/step/ended broadcasts.
RoomManager.prototype.spectate = function (ws, msg) {
  if (this.roomOf(ws)) { protocol.error(ws, 'already_in_room', 'leave your seat before spectating'); return true; }
  if (ws.spectateCode) this.stopSpectating(ws);
  var code = (msg.code || '').toUpperCase();
  var room = this.rooms[code];
  if (!room) { protocol.error(ws, 'no_such_room', 'no room with code ' + code); return true; }
  if (room.status !== 'playing' || room.campaign?.starting) {
    protocol.send(ws, 'error', { code: 'not_watchable', msg: 'That game is not in progress.', phase: room.status });
    return true;
  }
  if (room.allowSpectators === false) { protocol.error(ws, 'spectate_disabled', 'the host has turned off spectators'); return true; }

  room.spectators.set(ws.connId, ws);
  ws.spectateCode = room.code; ws.spectator = true;
  this.touch(room);
  this.broadcastRoom(room);                                     // new viewer gets the room; players see the count
  protocol.send(ws, 'state', { game: room.game, seq: room.seq });
  return true;
};

// Detach a viewer (explicit unspectate or socket close). Safe to call when not spectating.
RoomManager.prototype.stopSpectating = function (ws) {
  var room = ws.spectateCode ? this.rooms[ws.spectateCode] : null;
  ws.spectateCode = null; ws.spectator = false;
  if (room && room.spectators && room.spectators.delete(ws.connId)) this.broadcastRoom(room);
};

RoomManager.prototype.start = function (ws, msg) {
  var room = this.roomOf(ws);
  if (!room) { protocol.error(ws, 'not_in_room', 'join a room first'); return true; }
  if (ws.connId !== room.hostConnId) { protocol.error(ws, 'not_host', 'only the host can start'); return true; }
  if (room.status !== 'lobby') { protocol.error(ws, 'already_started', 'game already started'); return true; }

  if (room.pendingMap) { protocol.error(ws, 'map_pending', 'Wait for the map to finish loading.'); return true; }
  if (msg.setupRevision !== undefined && msg.setupRevision !== (room.setupRevision || 0)) {
    protocol.error(ws, 'stale_ready', 'Room settings changed. Review them before starting.'); return true;
  }
  var active = this.activeSeats(room);
  if (active.length < 2) { protocol.error(ws, 'need_players', 'need at least 2 players'); return true; }
  var humansReady = active.every(function (s) { return s.kind === 'ai' || (s.ready && s.connId !== null); });
  if (!humansReady) { protocol.error(ws, 'not_ready', 'all human players must be ready'); return true; }

  // 2v2 needs exactly four players (two per team) and plays in fixed slot order — the 1+4 vs
  // 2+3 pairing IS the fairness mechanism, so a shuffle would break the teams.
  var mode = (room.config && room.config.gameMode) || 'race';
  if (mode === '2v2' && active.length !== 4) { protocol.error(ws, 'need_four', '2v2 needs exactly 4 players'); return true; }

  for(const seat of active.filter(s=>s.kind==='ai')){let profile;try{profile=Profiles.resolve(seat);}catch(e){protocol.error(ws,e.code,e.message);return true;}if(!Profiles.supports(profile,mode)||!Profiles.available(this.profileOptions()).includes(profile)){protocol.error(ws,'profile_mode','A bot is unavailable in this mode. Change its controller before starting.');return true;}}

  // Turn order: seats play in slot order unless randomOrder is on, in which case we shuffle a COPY
  // and assign playerId from the shuffled position — so seat.playerId still matches engine
  // player.id (index in playerConfigs) and every seat<->player lookup stays correct.
  Appearance.assignBotAvatars(room.seats);
  var order = active.slice();
  if (mode !== '2v2' && room.config && room.config.randomOrder && order.length > 1) {
    for (var k = order.length - 1; k > 0; k--) { var r = Math.floor(Math.random() * (k + 1)); var tmp = order[k]; order[k] = order[r]; order[r] = tmp; }
  }
  // Build engine playerConfigs from the (possibly shuffled) seats; remember slot<->playerId.
  // Keep the in-STATE avatar small (emoji): an image data-URL would bloat every broadcast frame.
  // The full image lives on the seat and the client hydrates it from roomView for display (§8).
  var D = this.D;
  var playerConfigs = order.map(function (s, i) {
    s.playerId = i;
    var stateAvatar = isImgAvatar(s.avatar) ? ((D.PLAYERS[s.slot] || D.PLAYERS[0]).avatar) : s.avatar;
    return { name: s.name, color: s.color, accent: s.accent, avatar: stateAvatar,
      kind: s.kind === 'ai' ? 'ai' : 'human', aiLevel: s.aiLevel,profileId:s.profileId||undefined,profileVersion:s.profileVersion||undefined };
  });
  room.seats.forEach(function (s) { if (s.kind === 'open') s.playerId = null; });

  room.seed = this.newSeed();
  var overrides = Object.assign({}, room.config, { seed: room.seed });
  room.game = this.E.runUpkeep(this.E.createGame(room.mapId, playerConfigs, room.targetLaps, overrides));
  room.replay = this.newReplay(room);
  room.status = 'playing';
  room.seq = 0;
  this.touch(room);

  this.broadcastRoom(room);                                   // status -> playing
  this.broadcast(room, 'state', { game: room.game, seq: 0 }); // initial full state (Buoc 4 increments seq)
  this.drive(room);                                           // if seat 0 is an AI, it starts now
  return true;
};

// The recording belongs to the live room, never to match-history rows or broadcast states.
RoomManager.prototype.newReplay = function (room) {
  var record = Replay.create(room.game, { runtime: 'online', aiLevelVersion: this.D.AI_LEVEL_VERSION,
    rulesAtStart: rulesVersion, catalog: Replay.catalog(this.D), hardEnabled: this.hardEnabled,
    seed: room.seed, seats: room.seats.filter(function (s) { return s.playerId != null; })
      .map(function (s) { return { slot: s.slot, playerId: s.playerId,profileId:s.profileId,profileVersion:s.profileVersion }; }) });
  if (room.campaign) {
    var plan = room.campaign.plan;
    record.metadata.campaign = require('./campaign-export').provenance(plan);
  }
  return record;
};
RoomManager.prototype.recordReplay = function (room, before, captured, info) {
  if (!room.replay) room.replay = this.newReplay(room);
  Replay.record(room.replay, before, captured.state, Object.assign({}, info, { logs: captured.logs, combat: captured.combat }));
};
RoomManager.prototype.exportMatch = function (ws) {
  var room = this.roomOf(ws);
  if (!room && ws.spectateCode) {
    var watched = this.rooms[ws.spectateCode];
    if (watched && watched.spectators && watched.spectators.get(ws.connId) === ws) room = watched;
  }
  if (!room || !room.game || room.game.winner === null && !(room.campaign && room.campaign.terminal)) {
    protocol.send(ws, 'match_export_error', { msg: 'The current match must finish before it can be downloaded.' });
    return true;
  }
  if (!room.replay) room.replay = this.newReplay(room);
  var extra = { rulesAtExport: rulesVersion };
  if (room.campaign) {
    // Rehydrate provenance for live rooms whose recorder predates this additive
    // v1 extension. The initial state/events stay intact and reconstruct exactly.
    extra.campaign = require('./campaign-export').provenance(room.campaign.plan);
    extra.campaignResult = require('./campaign-export').result(room.campaign);
  }
  protocol.send(ws, 'match_export', { data: Replay.exportMatch(room.replay, room.game, extra) });
  return true;
};

// A gameplay intent (§5.3): only during play, only from the current player's seat, and only
// if the engine actually changes state. On success: log it, bump seq, broadcast the new state;
// then let the server drive any resulting movement (§6) and announce a winner.
RoomManager.prototype.intent = function (ws, msg) {
  var room = this.roomOf(ws);
  if (!room) { protocol.error(ws, 'not_in_room', 'join a room first'); return true; }
  if (room.status !== 'playing') { protocol.error(ws, 'not_playing', 'no game in progress'); return true; }
  if (room.campaign && !this.campaignBossAvailable(room.campaign.plan)) { this.interruptCampaign(room, 'boss-unavailable'); return true; }
  if (room.campaign && (room.campaign.starting || room.campaign.terminal || this.E.skipsTurn(room.game) || !this.campaignConnected(room) || this.seatOf(ws,room)?.userId !== ws.userId)) {
    protocol.error(ws, 'campaign_paused', 'This Campaign is paused or its result is being saved.'); return true;
  }
  // While the server is auto-advancing a walk, the board is "in motion" — no new intents until
  // it settles (at a fork it pauses, so the fork choice below is still accepted).
  if (room.pumping) { protocol.error(ws, 'busy', 'the board is still moving'); return true; }
  var seat = this.seatOf(ws, room);
  if (!seat || seat.playerId === null) { protocol.error(ws, 'no_seat', 'you are not a player in this game'); return true; }
  if (seat.playerId !== room.game.current) { protocol.error(ws, 'not_your_turn', 'wait for your turn'); return true; }

  var before = room.game;
  var captured = timing.span('engine.intent', () => Replay.capture(this.E, function () { return gameloop.applyIntent(before, msg); }));
  var next = captured.state;
  if (next === room.game) { protocol.error(ws, 'rejected', 'that action is not allowed right now'); return true; }

  this.recordReplay(room, before, captured, { source: 'human', action: msg });
  room.game = next;
  room.seq += 1;
  room.actionLog.push({ slot: seat.slot, playerId: seat.playerId, action: gameloop.loggableIntent(msg), at: Date.now() });
  this.touch(room);
  this.broadcast(room, 'state', { game: next, seq: room.seq });

  if (!this.maybeEnd(room)) this.drive(room);   // pump a walk, or hand off to AI if next seat has none
  return true;
};

// Broadcast + end-check for the winner. Returns true if the game just ended.
RoomManager.prototype.maybeEnd = function (room) {
  if (room.campaign && room.game.winner !== null) { this.finishCampaign(room); return true; }
  if (room.game.winner !== null && room.status === 'playing') {
    room.status = 'ended';
    this.broadcast(room, 'ended', { winnerSlot: this.slotOfPlayer(room, room.game.winner) });
    this.recordMatch(room);
    return true;
  }
  return false;
};

// Persist a finished game to match_history (§9), but only if a registered player took part
// (guest-only games would just bloat the store and are never queried).
RoomManager.prototype.recordMatch = function (room) {
  if (!this.db) return;
  var g = room.game, self = this;
  var active = this.activeSeats(room);
  if (!active.some(function (s) { return s.userId; })) return;
  try {
    var players = active.map(function (s) {
      var pl = g.players[s.playerId] || {};
      return { slot: s.slot, userId: s.userId || null, name: s.name, kind: s.kind,
        aiLevel: s.kind === 'ai' ? pl.aiLevel : null,profileId:pl.profileId||null,profileVersion:pl.profileVersion||null,
        laps: pl.laps || 0, result: (this.E.areAllies(g,pl,g.players[g.winner]) ? 'win' : 'loss') };
    }, this);
    Promise.resolve(this.db.addMatch({
      roomCode: room.code, mapId: room.mapId, mapName:g.map.name,gameMode:g.gameMode,config: room.config, aiLevelVersion: this.D.AI_LEVEL_VERSION,
      players: players, winnerSlot: this.slotOfPlayer(room, g.winner),
      seed: room.seed, turns: g.turn,
      ...(room.campaign?{campaign:require('./campaign-export').history(room.campaign)}:{})
    })).catch(function (error) {
      console.error('Could not save match history:', error.code || error.name);
    });
  } catch (e) { /* history is best-effort, never breaks the game */ }
};

// Step-by-step movement is driven by the SERVER so every client sees the same walk at the same
// pace (§6). After commitMove (or a fork choice) leaves the game in phase 'move', pump one tile
// per STEP_DELAY, broadcasting {t:'step'} each time, until it reaches a fork (pause for the
// player's choice), the action phase, or a win. Guarded by room.pumping against re-entry.
RoomManager.prototype.pumpMovement = function (room) {
  if (this.shuttingDown || room.pumping || !room.game || room.game.phase !== 'move') return;
  room.pumping = true;
  var epoch=room.pumpEpoch=(room.pumpEpoch||0)+1;
  var self = this;
  var tick = function () {
    if(room.pumpEpoch!==epoch)return;
    // Bail if the room went away or the game ended/left the move phase between ticks.
    if (self.shuttingDown || self.rooms[room.code] !== room || room.status !== 'playing' || room.game.phase !== 'move') {
      room.pumping = false; return;
    }
    if (room.campaign && (!self.campaignConnected(room) || room.campaign.terminal)) { room.pumping = false; return; }
    if (room.campaign) return timing.run('move_step', undefined, advance);
    return advance();
  };
  var advance = function () {
    var before = room.game;
    var captured = Replay.capture(self.E, function () { return self.E.advanceMove(before, null); });
    var next = captured.state;
    self.recordReplay(room, before, captured, { source: 'automatic', action: { type: 'advanceMove' } });
    room.game = next;
    room.seq += 1;
    self.touch(room);
    self.broadcast(room, 'step', { game: next, seq: room.seq });
    if (next.winner !== null) { room.pumping = false; self.maybeEnd(room); return; }
    if (next.phase === 'move') { setTimeout(tick, self.stepDelay); return; }
    room.pumping = false;                 // reached a fork or the action phase
    self.drive(room);                     // an AI seat may need to keep going (choose fork / act)
  };
  setTimeout(tick, self.stepDelay);
};

// ---- server-driven seats (§7): AI seats and disconnected humans ------------

RoomManager.prototype.seatOfPlayer = function (room, playerId) {
  for (var i = 0; i < room.seats.length; i++) if (room.seats[i].playerId === playerId) return room.seats[i];
  return null;
};

// The current seat must be played by the server when it is an AI seat (always), or a human who
// is disconnected AND the host left AI-takeover on. A connected human always plays themselves;
// a disconnected human with takeover off simply pauses the game until they rejoin.
RoomManager.prototype.needsAI = function (room) {
  var seat = this.seatOfPlayer(room, room.game.current);
  if (!seat) return false;
  if (seat.kind === 'ai') return true;
  if (seat.connId === null) return room.aiTakeover !== false;
  return false;
};

// Central "what happens next" after any state change: walk a pending move, else let the AI act
// if the current seat has no live human, else wait for that human's intent.
RoomManager.prototype.drive = function (room) {
  if (this.shuttingDown) return;
  if (this.rooms[room.code] !== room || room.status !== 'playing' || room.game.winner !== null) return;
  if (room.campaign && (room.campaign.terminal || room.campaign.starting || !this.campaignConnected(room))) return;
  if(room.campaign&&room.game.campaign?.runType==='coop'){
    for(var skipped=0;skipped<room.game.players.length&&this.E.skipsTurn(room.game)&&room.game.winner===null;skipped++){
      this.campaignTransition(room,{type:'skipPetrifiedTurn',playerId:room.game.current},g=>this.E.endTurn(g));
      if(this.maybeEnd(room))return;
    }
  }
  if (room.conns.size === 0) return;    // nobody watching — pause AI/pump until someone (re)joins
  if (room.pumping) return;
  if (room.game.phase === 'move') { this.pumpMovement(room); return; }
  if (this.needsAI(room)) this.scheduleAi(room);
};

RoomManager.prototype.scheduleAi = function (room) {
  if (this.shuttingDown) return;
  if (room.aiTimer) return;              // one pending AI tick at a time
  var self = this;
  var step = function () {
    room.aiTimer = null;
    if (self.shuttingDown || self.rooms[room.code] !== room || room.status !== 'playing' || room.game.winner !== null) return;
    if (room.campaign && (room.campaign.terminal || !self.campaignConnected(room))) return;
    if (room.campaign && !self.campaignBossAvailable(room.campaign.plan)) {
      self.interruptCampaign(room, 'boss-unavailable'); return;
    }
    if (room.pumping) return;
    if (room.game.phase === 'move') { self.drive(room); return; }
    if (!self.needsAI(room)) return;     // a human reconnected and took the seat back

    // budget per turn so a wedged AI can never loop forever
    if (room.aiTurn !== room.game.turn) { room.aiTurn = room.game.turn; room.aiActs = 0; }
    var g = room.game, next, captured, chosen = { type: 'endTurn' }, attempted;
    var seat = self.seatOfPlayer(room, g.current);
    var level = seat.kind === 'human' ? self.D.DEFAULT_AI_LEVEL : g.players[g.current].aiLevel;
    var event = { mode: g.gameMode, level: level, profileId:g.players[g.current].profileId,profileVersion:g.players[g.current].profileVersion,ms: 0, decision: false };
    if(g.players[g.current].profileId==='eris'&&!self.erisEnabled){
      captured=Replay.capture(self.E,function(){return self.E.endTurn(g);});next=captured.state;
      event.fallback=true;event.reason='eris-disabled';
    }else if (room.aiActs >= AI_MAX_ACTIONS) {
      captured = Replay.capture(self.E, function () { return self.E.endTurn(g); }); next = captured.state;
      event.cap = true; event.fallback = true; event.reason = 'turn-cap';
    } else {
      room.aiActs += 1;
      var started = performance.now(); event.decision = true;
      try {
        var options = seat.kind === 'human' || (level === 'hard' && !self.hardEnabled && g.players[g.current].profileId!=='eris') ? { level: self.D.DEFAULT_AI_LEVEL } : undefined;
        if (level === 'hard' && !self.hardEnabled && g.players[g.current].profileId!=='eris') { event.fallback = true; event.reason = 'hard-disabled'; }
        var act = timing.span('ai.decide',()=>self.AI.decide(g, options));
        event.ms = performance.now() - started; event.action = act.type;
        chosen = act;
        captured = Replay.capture(self.E, function () { return self.AI.apply(g, act); }); next = captured.state;
        if (next === g && act.type !== 'endTurn') {
          attempted = act; chosen = { type: 'endTurn' };
          captured = Replay.capture(self.E, function () { return self.E.endTurn(g); }); next = captured.state; event.rejected = true; event.fallback = true; event.reason = 'engine-rejected';
        }
      } catch (error) {
        event.ms = performance.now() - started; event.errors = true; event.fallback = true;
        event.reason = 'policy-error'; event.error = error.name;
        attempted = chosen; chosen = { type: 'endTurn' };
        captured = Replay.capture(self.E, function () { return self.E.endTurn(g); }); next = captured.state;
      }
    }
    self.aiObserver.record(event);
    if (room.campaign && event.fallback) { self.interruptCampaign(room, event.reason); return; }
    self.recordReplay(room, g, captured, { source: seat.kind === 'human' ? 'takeover' : 'ai',
      action: chosen, attemptedAction: attempted, aiLevel: options ? options.level : level, reason: event.reason });
    room.game = next;
    room.seq += 1;
    room.actionLog.push({ slot: self.slotOfPlayer(room, g.current), ai: true, at: Date.now() });
    self.touch(room);
    self.broadcast(room, 'state', { game: next, seq: room.seq });
    if (self.maybeEnd(room)) return;
    self.drive(room);                    // continue: pump the walk / next AI action / wait for a human
  };
  room.aiTimer = setTimeout(function () {
    return room.campaign ? timing.run('ai_action', undefined, step) : step();
  }, this.aiDelay);
};

RoomManager.prototype.leave = function (ws) {
  var room = this.roomOf(ws);
  if (!room) return true;
  if (room.campaign) return this.leaveCampaign(ws, room);
  this.detach(ws, room);
  return true;
};

// Host removes a human player from the lobby (only before the game starts). The kicked player's
// seat is freed exactly as if they had left; their client is told 'kicked' so it returns to the
// menu. AI seats are removed with lobby_set (Remove), not this.
RoomManager.prototype.kick = function (ws, msg) {
  var room = this.roomOf(ws);
  if (!room) { protocol.error(ws, 'not_in_room', 'join a room first'); return true; }
  if (ws.connId !== room.hostConnId) { protocol.error(ws, 'not_host', 'only the host can remove players'); return true; }
  if (room.status !== 'lobby') { protocol.error(ws, 'not_in_lobby', 'you can only remove players before the game starts'); return true; }
  var t = room.seats[msg.targetSlot];
  if (!t) { protocol.error(ws, 'bad_seat', 'no such seat'); return true; }
  if (t.kind !== 'human') { protocol.error(ws, 'not_kickable', 'only human players can be removed'); return true; }
  if (t.connId === ws.connId) { protocol.error(ws, 'cannot_kick_self', 'you cannot remove yourself'); return true; }

  var targetWs = t.connId != null ? room.conns.get(t.connId) : null;
  if (targetWs) {
    protocol.error(targetWs, 'kicked', 'the host removed you from the room');
    this.detach(targetWs, room);      // frees the lobby seat, drops the conn, clears their room, broadcasts
  } else {                            // no live socket on the seat — just free it in place
    var pal = this.paletteSeat(t.slot);
    t.kind = 'open'; t.ready = false; t.userId = null; t.resumeToken = null; t.connId = null;
    t.name = pal.name; t.color = pal.color; t.accent = pal.accent; t.avatar = pal.avatar;
    changeLobbySetup(room, 'The host removed a player');
    this.touch(room); this.broadcastRoom(room);
  }
  return true;
};

// Host reorders the lobby by swapping the OCCUPANTS of two slots. Turn order (and 2v2 teams)
// follow slot order, so this lets the host arrange who plays when / who is on which team. The
// slot's PALETTE (colour/accent) stays with the slot — a player takes on the colour of wherever
// they land; occupied seats keep their name/avatar, including the bot character identity.
RoomManager.prototype.reorder = function (ws, msg, broadcast = true) {
  var room = this.roomOf(ws);
  if (!room) { protocol.error(ws, 'not_in_room', 'join a room first'); return true; }
  if (ws.connId !== room.hostConnId) { protocol.error(ws, 'not_host', 'only the host can reorder players'); return true; }
  if (room.status !== 'lobby') { protocol.error(ws, 'not_in_lobby', 'you can only reorder before the game starts'); return true; }
  var a = msg.fromSlot, b = msg.toSlot;
  if (typeof a !== 'number' || typeof b !== 'number' || a === b || !room.seats[a] || !room.seats[b]) {
    protocol.error(ws, 'bad_seat', 'no such seat'); return true;
  }
  var A = room.seats[a], B = room.seats[b];
  // Move the occupant identity between slots; colour/accent are NOT in this list, so they stay
  // pinned to the slot. playerId is null in the lobby, so it's a no-op to leave it be.
  var OCC = ['profileId','profileVersion','kind', 'ready', 'connId', 'userId', 'resumeToken', 'aiLevel', 'name', 'avatar'];
  OCC.forEach(function (k) { var tmp = A[k]; A[k] = B[k]; B[k] = tmp; });
  // Empty seats adopt the destination palette. Occupied bot portraits follow their
  // character, just as a human account avatar follows the person.
  var self = this;
  [A, B].forEach(function (seat) {
    if (seat.kind === 'open') { var pal = self.paletteSeat(seat.slot); seat.name = pal.name; seat.avatar = pal.avatar; }
    if (seat.connId != null) { var c = room.conns.get(seat.connId); if (c) c.slot = seat.slot; }   // keep ws.slot in sync
  });
  this.touch(room);
  if (broadcast) { changeLobbySetup(room, 'The host changed seat order'); this.broadcastRoom(room); }
  return true;
};

// ---- connection lifecycle --------------------------------------------------

// Called on ws close and on explicit leave. Lobby: free the seat. Playing: keep the seat but
// mark it disconnected so the player can rejoin by token; meanwhile the AI covers it (§7).
// Migrates host and cleans up empty rooms.
RoomManager.prototype.detach = function (ws, room, keepLobbySeat = false) {
  room = room || this.roomOf(ws);
  if (!room) return;
  if (room.campaign) return this.detachCampaign(ws, room);
  var seat = this.seatOf(ws, room);
  room.conns.delete(ws.connId);
  ws.roomCode = null; ws.slot = null;

  if (seat) {
    seat.connId = null;
    if (room.status === 'lobby') seat.ready = false;
    if (room.status === 'lobby' && !keepLobbySeat) {
      changeLobbySetup(room, 'A player left');
      var pal = this.paletteSeat(seat.slot);
      seat.kind = 'open'; seat.ready = false; seat.userId = null; seat.resumeToken = null;
      seat.name = pal.name; seat.color = pal.color; seat.accent = pal.accent; seat.avatar = pal.avatar;
    }
    // playing: seat stays (disconnected) — rejoin by token, AI covers the turns until then.
  }

  // Host migration: hand host to the earliest still-connected human.
  if (ws.connId === room.hostConnId) {
    var next = null;
    room.seats.forEach(function (s) { if (!next && s.kind === 'human' && s.connId !== null) next = s; });
    room.hostConnId = next ? next.connId : null;
  }

  if (room.conns.size === 0) {
    if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null; }
    // A playing room survives a grace period so a lone player can reload & rejoin; otherwise reap
    // now. Spectators alone never keep a game alive — with no players it is frozen anyway (§15.2).
    if (room.status === 'playing' || keepLobbySeat) { this.touch(room); this.broadcastRoom(room); this.scheduleReap(room); return; }
    this.destroyRoom(room);
    return;
  }
  this.touch(room);
  this.broadcastRoom(room);
  if (room.status === 'playing') this.drive(room);   // disconnected on your turn? AI takes over
};

RoomManager.prototype.scheduleReap = function (room, ms) {
  if (room.reapTimer) return;
  var self = this;
  room.reapTimer = setTimeout(function () {
    if (room.conns.size === 0) self.destroyRoom(room);
  }, ms || this.reapMs);
};

// Tear a room down: clear timers, evict any spectators (their room is gone), and drop it.
RoomManager.prototype.destroyRoom = function (room) {
  if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null; }
  if (room.reapTimer) { clearTimeout(room.reapTimer); room.reapTimer = null; }
  if (this.D.MAPS['upload:' + room.code]) delete this.D.MAPS['upload:' + room.code];   // drop this room's uploaded map
  if (room.spectators) {
    room.spectators.forEach(function (sws) { sws.spectateCode = null; sws.spectator = false; protocol.error(sws, 'room_closed', 'the room has closed'); });
    room.spectators.clear();
  }
  delete this.rooms[room.code];
  this.schedulePersist();                        // persist the removal so it doesn't come back on restart
};

RoomManager.prototype.onClose = function (ws) {
  if (this.shuttingDown) return;
  if (ws.spectateCode) { this.stopSpectating(ws); return; }   // viewers hold no seat
  var room = this.roomOf(ws);
  if (room) this.detach(ws, room, true);
};

// ---- C1: persist live rooms so an in-progress game survives a server restart/redeploy ---------
// Serialize a room to a plain, storable shape: drop live sockets/timers, null out the host (a
// per-socket id), and keep only what rebuilds it — seats (with resumeToken + userId so players
// rejoin), the game state, seed and action log. Account avatars are NOT stored (re-derived from
// the db on restore, to keep the frequently-written snapshot small); guest avatars are kept.
function serializeRoom(D, room) {
  var out = {
    code: room.code, status: room.status, mapId: room.mapId, aiLevelVersion: D.AI_LEVEL_VERSION,
    targetLaps: room.targetLaps, config: room.config || {},
    aiTakeover: room.aiTakeover !== false, allowSpectators: room.allowSpectators !== false,
    seats: room.seats.map(function (s) {
      var seat = { slot: s.slot, kind: s.kind, name: s.name, color: s.color, accent: s.accent,
        ready: !!s.ready, userId: s.userId || null, aiLevel: s.aiLevel,profileId:s.profileId||undefined,profileVersion:s.profileVersion||undefined,
        playerId: (s.playerId == null ? null : s.playerId), resumeToken: s.resumeToken || null };
      if (!s.userId) seat.avatar = s.avatar;   // guests: keep; accounts: re-derived on restore
      return seat;
    }),
    game: room.game || null, seed: (room.seed == null ? null : room.seed),
    replay: room.replay || null, actionLog: room.actionLog || [], seq: room.seq || 0,
    createdAt: room.createdAt, lastActivity: room.lastActivity
  };
  if (room.campaign) out.campaign = JSON.parse(JSON.stringify(room.campaign));
  // a custom/upload map lives only in RAM (D.MAPS) — carry its definition so a restored LOBBY
  // can still start on it (a PLAYING game already embeds its map inside the state).
  if (room.mapId && (room.mapId.indexOf('custom:') === 0 || room.mapId.indexOf('upload:') === 0) && D.MAPS[room.mapId]) out.mapDef = D.MAPS[room.mapId];
  return out;
}

// Debounced: snapshot every non-ended room at most once per persistMs.
RoomManager.prototype.schedulePersist = function () {
  if (this.shuttingDown) return;
  if (!this.db || !this.db.saveRooms || this._persistTimer) return;
  var self = this;
  this._persistTimer = setTimeout(function () {
    self._persistTimer = null;
    timing.run('snapshot_flush', undefined, () => self.persistNow()).catch(function (error) {
      console.error('Could not save live rooms:', error.code || error.name);
      self.schedulePersist();
    });
  }, this.persistMs);
  if (this._persistTimer.unref) this._persistTimer.unref();   // never keep the process alive just to snapshot
};
RoomManager.prototype.shutdown = function () {
  this.shuttingDown = true;
  if (this._persistTimer) { clearTimeout(this._persistTimer); this._persistTimer = null; }
  Object.values(this.rooms).forEach(function (room) {
    if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null; }
    if (room.reapTimer) { clearTimeout(room.reapTimer); room.reapTimer = null; }
    if (room.campaignRetryTimer) { clearTimeout(room.campaignRetryTimer); room.campaignRetryTimer = null; }
  });
  return this.persistNow();
};
RoomManager.prototype.persistCampaignStart = function (room) {
  if (!this.db?.saveRoom) return this.persistNow();
  const snapshot = timing.span('snapshot.collect', () => serializeRoom(this.D, room));
  timing.counter('snapshotRooms', 1);
  return timing.span('snapshot.save', () => this.db.saveRoom(snapshot));
};
RoomManager.prototype.persistNow = function () {
  if (!this.db || !this.db.saveRooms) return Promise.resolve();
  var self = this, arr = [];
  timing.span('snapshot.collect', function () {
    Object.keys(self.rooms).forEach(function (code) {
      var room = self.rooms[code];
      if (room && room.status !== 'ended') arr.push(serializeRoom(self.D, room));
    });
  });
  timing.counter('snapshotRooms', arr.length);
  return timing.span('snapshot.save', () => this.db.saveRooms(arr, { durable: !!this._campaignUsed }));
};

// Boot-time restore (index.js calls this after db.init). Rebuild rooms with no connections; seats
// become disconnected (players rejoin by token or by code), and each room waits restoreGraceMs for
// someone to return before being reaped. Returns a Promise of how many rooms were restored.
RoomManager.prototype.restore = function (arr) {
  if (!Array.isArray(arr) || !arr.length) return Promise.resolve(0);
  var self = this, chain = Promise.resolve(), n = 0;
  arr.forEach(function (data) {
    if (!data || !data.code || data.status === 'ended' || self.rooms[data.code]) return;
    chain = chain.then(function () { return self._restoreOne(data); }).then(function (ok) { if (ok) n += 1; });
  });
  return chain.then(function () { return n; });
};
RoomManager.prototype._restoreOne = function (data) {
  if (data.campaign) return this.restoreCampaign(data);
  var self = this;
  if (data.aiLevelVersion != null && (!Number.isInteger(data.aiLevelVersion) || data.aiLevelVersion < 0 || data.aiLevelVersion > this.D.AI_LEVEL_VERSION)) {
    return Promise.reject(new Error('Unsupported AI level version'));
  }
  function restoredLevel(level) {
    return self.D.migrateAiLevel(level, data.aiLevelVersion, self.D.DEFAULT_AI_LEVEL);
  }
  var game = this.D.migrateAiGame(data.game || null, data.aiLevelVersion);
  if (game && Array.isArray(game.players)) {
    game = Object.assign({}, this.E.normalizeFortressIds(game));Profiles.validateGame(game);
  }
  if (data.mapDef && data.mapId) this.D.MAPS[data.mapId] = data.mapDef;   // re-register a custom/upload map
  var room = {
    code: data.code, hostConnId: null, status: data.status,
    mapId: data.mapId, targetLaps: data.targetLaps, config: data.config || {},
    aiTakeover: data.aiTakeover !== false, allowSpectators: data.allowSpectators !== false,
    seats: (data.seats || []).map(function (s) {
      return { slot: s.slot, kind: s.kind, name: s.name, color: s.color, accent: s.accent,
        avatar: s.avatar || null, ready: !!s.ready, connId: null, userId: s.userId || null,
        profileId:s.profileId||undefined,profileVersion:s.profileVersion||undefined,aiLevel: s.kind === 'ai' ? restoredLevel(s.aiLevel) : s.aiLevel, playerId: (s.playerId == null ? null : s.playerId), resumeToken: s.resumeToken || null };
    }),
    game: game, seed: (data.seed == null ? null : data.seed),
    replay: data.replay || null, actionLog: data.actionLog || [], seq: data.seq || 0,
    conns: new Map(), spectators: new Map(),
    createdAt: data.createdAt || Date.now(), lastActivity: Date.now()
  };
  Appearance.assignBotAvatars(room.seats);
  if (room.game && Array.isArray(room.game.players)) {
    var botSeats = new Map(room.seats.filter(function (seat) { return seat.kind === 'ai'; }).map(function (seat) { return [seat.playerId, seat]; }));
    room.game.players = room.game.players.map(function (player) {
      var seat = botSeats.get(player.id);
      return seat ? Object.assign({}, player, { avatar: seat.avatar }) : player;
    });
  }
  this.rooms[room.code] = room;
  // re-derive the avatars we didn't persist (account seats), falling back to the palette default
  var jobs = room.seats.filter(function (s) { return s.userId && !s.avatar; }).map(function (s) {
    return self.db.findUserById(s.userId).then(function (u) {
      s.avatar = (u && u.avatar) ? u.avatar : self.paletteSeat(s.slot).avatar;
    }).catch(function () { s.avatar = self.paletteSeat(s.slot).avatar; });
  });
  this.scheduleReap(room, this.restoreGraceMs);   // nobody's connected yet — give them time to come back
  return Promise.all(jobs).then(function () { return true; });
};

require('./campaign-rooms').install(RoomManager);
require('./profile-rooms').install(RoomManager);
module.exports = RoomManager;
