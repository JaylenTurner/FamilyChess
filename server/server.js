'use strict';

const http = require('http');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const chess = require('./chess.js');
const db = require('./db.js');

const PORT = process.env.PORT || 10000;
const GRACE_MS = (() => {
  const v = parseInt(process.env.GRACE_MS, 10);
  return Number.isFinite(v) && v >= 0 ? v : 120000;
})();
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MODES = ['duel', 'koth', 'tournament', 'roundrobin'];
// Seated players per mode (rooms lobby, 2026-12-24): watchers are separate
// and never take a seat, so a Watch tap can never put you in a game.
const MAX_PLAYERS = { duel: 2, koth: 8, tournament: 4, roundrobin: 6 };
const MAX_WATCHERS = 8;
const MODE_LABELS = {
  duel: 'Play a Friend',
  koth: 'King of the Hill',
  tournament: 'Tournament',
  roundrobin: 'Round Robin League',
};

/** @type {Map<string, object>} code -> room */
const rooms = new Map();

function now() { return Date.now(); }
function randId(prefix) { return prefix + crypto.randomBytes(8).toString('hex'); }

function sanitizeName(name) {
  if (typeof name !== 'string') return 'Player';
  // Strip <>&"' and control characters, trim, cap at 20 chars.
  const cleaned = name.replace(/[<>&"']/g, '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 20).trim();
  return cleaned || 'Player';
}

function genCode() {
  for (let attempt = 0; attempt < 200; attempt++) {
    let code = '';
    const bytes = crypto.randomBytes(4);
    for (let i = 0; i < 4; i++) code += CODE_CHARS[bytes[i] % CODE_CHARS.length];
    if (!rooms.has(code)) return code;
  }
  throw new Error('could not allocate room code');
}

function normalizeOptions(mode, raw) {
  const o = (raw && typeof raw === 'object') ? raw : {};
  const timerSec = [300, 600, 0].includes(o.timerSec) ? o.timerSec : 600;
  const color = ['white', 'black', 'random'].includes(o.color) ? o.color : 'white';
  const chess960 = !!o.chess960;
  let handicap = ['none', 'hostLess', 'guestLess'].includes(o.handicap) ? o.handicap : 'none';
  if (mode !== 'duel') handicap = 'none';
  return { timerSec, color, chess960, handicap };
}

// ---------------------------------------------------------------- rooms

function createRoom(mode, options) {
  const room = {
    code: genCode(), // internal id only — family sees rooms, not codes
    name: null,     // set from the host once they sit down
    mode,
    phase: 'lobby',
    hostId: null,
    options,
    players: new Map(), // id -> player
    playerOrder: [],    // ids in join order
    queue: [],          // koth
    games: [],
    championId: null,
    rematchVotes: new Set(),
    message: null,
    createdAt: now(),
    emptySince: null,
    // koth
    kothStayerColor: 'w', // color queue[0] plays in the next game
    // tournament
    tourney: null, // { slots: {semi1:{winnerId}, semi2:{winnerId}, final:{winnerId}}, finalCreated }
    // roundrobin
    rr: null, // { rounds: [[{whiteId,blackId}]], currentRound }
  };
  rooms.set(room.code, room);
  return room;
}

function sanitizeDeviceId(id) {
  return (typeof id === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(id)) ? id : null;
}

// ------------------------------------------------- Daily Puzzle board
// Pure helpers (unit-tested in tests/server.test.js). The Daily date
// rolls over on Eastern time, matching the morning puzzle job; the
// ±1 day acceptance window covers family in other time zones whose
// local "today" differs from Eastern's.

function easternDateKey(date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date || new Date());
  const by = {};
  for (const p of parts) by[p.type] = p.value;
  return `${by.year}-${by.month}-${by.day}`;
}

function isRealDateKey(key) {
  if (typeof key !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1
    && dt.getUTCDate() === d;
}

function dateKeyDiffDays(a, b) { // a - b, in whole days
  const pa = a.split('-').map(Number);
  const pb = b.split('-').map(Number);
  return Math.round(
    (Date.UTC(pa[0], pa[1] - 1, pa[2]) - Date.UTC(pb[0], pb[1] - 1, pb[2]))
    / 86400000);
}

// Validate a POST /api/daily-result body. Returns {ok, value} or
// {ok:false, error}. `todayKey` is injectable for tests.
function validateDailyResult(body, todayKey) {
  const msg = (body && typeof body === 'object') ? body : {};
  const deviceId = sanitizeDeviceId(msg.deviceId || '');
  if (!deviceId) return { ok: false, error: 'invalid deviceId' };
  const date = typeof msg.date === 'string' ? msg.date : '';
  if (!isRealDateKey(date)) return { ok: false, error: 'invalid date' };
  const today = todayKey || easternDateKey();
  if (Math.abs(dateKeyDiffDays(date, today)) > 1) {
    return { ok: false, error: 'date out of range' };
  }
  if (!Number.isInteger(msg.timeMs) || msg.timeMs < 1000 || msg.timeMs > 3600000) {
    return { ok: false, error: 'invalid timeMs' };
  }
  if (!Number.isInteger(msg.attempts) || msg.attempts < 1 || msg.attempts > 100) {
    return { ok: false, error: 'invalid attempts' };
  }
  return {
    ok: true,
    value: {
      deviceId,
      name: sanitizeName(msg.name || 'Player'),
      date,
      timeMs: msg.timeMs,
      attempts: msg.attempts,
      hintUsed: msg.hintUsed === true,
    },
  };
}

// Rank one day's rows fastest-first. Device ids are used only to flag
// the caller's row (`you`) and are never included in the output.
function rankDailyBoard(rows, deviceId) {
  // One row per NAME: same person on two browsers merges, fastest
  // time that day counts (Jaylen, 2026-12-26 — two ACs).
  const byName = new Map();
  for (const r of rows || []) {
    const key = String(r.name || '').trim().toLowerCase();
    const prev = byName.get(key);
    if (!prev || Number(r.time_ms) < Number(prev.time_ms)) {
      byName.set(key, { ...r, _you: !!(prev && prev._you)
        || (!!deviceId && r.device_id === deviceId) });
    } else if (deviceId && r.device_id === deviceId) {
      prev._you = true;
    }
  }
  return [...byName.values()]
    .sort((a, b) => (Number(a.time_ms) - Number(b.time_ms))
      || (new Date(a.solved_at) - new Date(b.solved_at)))
    .map((r, i) => ({
      rank: i + 1,
      name: r.name,
      timeMs: Number(r.time_ms),
      attempts: Number(r.attempts),
      hintUsed: !!r.hint_used,
      you: !!r._you,
    }));
}

// All-time podium totals: most 1st places, then 2nds, then 3rds.
function shapeDailyTotals(rows, deviceId) {
  return [...(rows || [])]
    .map((r) => ({
      name: r.name,
      firsts: Number(r.firsts) || 0,
      seconds: Number(r.seconds) || 0,
      thirds: Number(r.thirds) || 0,
      solves: Number(r.solves) || 0,
      bestTimeMs: r.best_time_ms == null ? null : Number(r.best_time_ms),
      you: !!r.is_you || (!!deviceId && r.device_id === deviceId),
      _deviceId: r.device_id,
    }))
    .sort((a, b) => (b.firsts - a.firsts) || (b.seconds - a.seconds)
      || (b.thirds - a.thirds) || (b.solves - a.solves)
      || ((a.bestTimeMs ?? Infinity) - (b.bestTimeMs ?? Infinity)))
    .map(({ _deviceId, ...rest }) => rest);
}

function dailyBoardPayload(date, data, deviceId, recorded) {
  const board = rankDailyBoard(data.boardRows, deviceId);
  const mine = board.find((r) => r.you);
  const payload = {
    ok: true,
    central: true,
    date,
    board,
    totals: shapeDailyTotals(data.totalsRows, deviceId),
    yourRank: mine ? mine.rank : null,
  };
  if (recorded !== undefined) payload.recorded = recorded;
  return payload;
}

function addPlayer(room, name, socket, spectator, deviceId) {
  const player = {
    id: randId('p_'),
    name: sanitizeName(name),
    token: crypto.randomBytes(24).toString('hex'),
    connected: true,
    spectator: !!spectator,
    deviceId: sanitizeDeviceId(deviceId),
    socket: socket || null,
    disconnectedAt: null,
    streak: 0,
    points: 0,
    wins: 0,
    losses: 0,
    draws: 0,
  };
  room.players.set(player.id, player);
  room.playerOrder.push(player.id);
  room.emptySince = null;
  if (!room.hostId) room.hostId = player.id;
  return player;
}

function bindSocket(socket, room, player) {
  // Detach from any previous seat this socket held.
  if (socket._roomCode && (socket._roomCode !== room.code || socket._playerId !== player.id)) {
    const oldRoom = rooms.get(socket._roomCode);
    const oldPlayer = oldRoom && oldRoom.players.get(socket._playerId);
    if (oldPlayer && oldPlayer.socket === socket) {
      oldPlayer.socket = null;
      oldPlayer.connected = false;
      oldPlayer.disconnectedAt = now();
      broadcast(oldRoom);
    }
  }
  socket._roomCode = room.code;
  socket._playerId = player.id;
  player.socket = socket;
  player.connected = true;
  player.disconnectedAt = null;
}

function playerName(room, id) {
  const p = room.players.get(id);
  return p ? p.name : 'Player';
}

function seatedPlayers(room) {
  return room.playerOrder
    .map((id) => room.players.get(id))
    .filter((p) => p && !p.spectator);
}

function watchers(room) {
  return room.playerOrder
    .map((id) => room.players.get(id))
    .filter((p) => p && p.spectator);
}

// Can a new person take a SEAT (join the game) right now?
function canJoinRoom(room) {
  if (seatedPlayers(room).length >= MAX_PLAYERS[room.mode]) return false;
  if ((room.mode === 'tournament' || room.mode === 'roundrobin') && room.phase !== 'lobby') return false;
  if (room.mode === 'duel' && room.phase === 'finished') return false;
  return true;
}

function canWatchRoom(room) {
  return watchers(room).length < MAX_WATCHERS;
}

function roomStatusText(room) {
  const seated = seatedPlayers(room).length;
  if (room.phase === 'finished') return 'Finished';
  if (room.phase === 'playing') {
    if (room.mode === 'koth') return 'Playing — winner stays on';
    return 'Playing now';
  }
  // lobby
  if (room.mode === 'duel') return seated < 2 ? 'Waiting for an opponent' : 'Starting…';
  if (room.mode === 'koth') return seated < 2 ? 'Waiting for a challenger' : 'Starting…';
  if (room.mode === 'tournament') return seated < 3 ? 'Waiting for players' : 'Ready — host can start';
  return seated < 3 ? 'Waiting for players' : 'Ready — host can start';
}

function roomName(room) {
  if (room.name) return room.name;
  const host = room.players.get(room.hostId);
  const label = MODE_LABELS[room.mode] || 'Chess';
  if (!host) return label;
  const possessive = /s$/i.test(host.name) ? `${host.name}'` : `${host.name}'s`;
  return `${possessive} ${label}`;
}

// Public summary for the home-screen rooms lobby (GET /api/rooms).
// No tokens, no device ids — just what family needs to pick a room.
function roomSummary(room) {
  const seated = seatedPlayers(room);
  const watching = watchers(room);
  const host = room.players.get(room.hostId);
  return {
    id: room.code,
    name: roomName(room),
    mode: room.mode,
    modeLabel: MODE_LABELS[room.mode] || room.mode,
    hostName: host ? host.name : null,
    phase: room.phase,
    status: roomStatusText(room),
    seatedCount: seated.length,
    seatedMax: MAX_PLAYERS[room.mode],
    watcherCount: watching.length,
    players: seated.map((p) => ({ name: p.name, connected: p.connected })),
    watchers: watching.map((p) => ({ name: p.name, connected: p.connected })),
    canJoin: canJoinRoom(room),
    canWatch: canWatchRoom(room),
    timerSec: room.options.timerSec,
    chess960: !!room.options.chess960,
    createdAt: room.createdAt,
  };
}

function listRooms() {
  return [...rooms.values()]
    .filter((room) => room.players.size > 0 && room.phase !== 'finished')
    .map(roomSummary)
    .sort((a, b) => {
      // Rooms you can still join first, then rooms to watch; newest first.
      if (a.canJoin !== b.canJoin) return a.canJoin ? -1 : 1;
      return b.createdAt - a.createdAt;
    });
}

// ---------------------------------------------------------------- games

function initialClocks(room, whiteId, blackId) {
  const { timerSec, handicap } = room.options;
  if (!timerSec) return { w: null, b: null };
  let whiteMs = timerSec * 1000;
  let blackMs = timerSec * 1000;
  if (room.mode === 'duel' && handicap !== 'none') {
    // Clock odds: the "less" side gets timerSec/2, the other gets timerSec.
    const lessId = handicap === 'hostLess' ? room.hostId
      : room.playerOrder.find((id) => id !== room.hostId);
    if (lessId === whiteId) whiteMs = (timerSec / 2) * 1000;
    else if (lessId === blackId) blackMs = (timerSec / 2) * 1000;
  }
  return { w: whiteMs, b: blackMs };
}

function createGame(room, { label, round = null, whiteId, blackId, slot = null }) {
  const chess960 = !!room.options.chess960;
  let state;
  if (chess960) {
    const backRank = typeof chess.random960BackRank === 'function'
      ? chess.random960BackRank() : undefined;
    state = chess.initialState({ chess960: true, backRank });
  } else {
    state = chess.initialState({ chess960: false });
  }
  const t = now();
  const game = {
    id: randId('g_'),
    label: label || 'Game',
    round,
    slot, // tournament internal: 'semi1' | 'semi2' | 'final'
    whiteId,
    blackId,
    state,
    moves: [],
    lastMove: null,
    clocksMs: initialClocks(room, whiteId, blackId),
    clockRunning: room.options.timerSec ? 'w' : null,
    clockUpdatedAt: t,
    status: 'active',
    result: null,
    reason: null,
    winnerId: null,
    drawOfferBy: null,
    timeRequestBy: null, // +2 minutes request pending (player id)
    timeNotice: null, // last time-request outcome {kind, requesterId, seq}
    chess960,
    startFen: chess.toFEN(state),
    check: false,
  };
  return game;
}

function snapshot(room) {
  const t = now();
  return {
    code: room.code,
    name: roomName(room),
    mode: room.mode,
    phase: room.phase,
    hostId: room.hostId,
    options: { ...room.options },
    players: room.playerOrder
      .map((id) => room.players.get(id))
      .filter(Boolean)
      .map((p) => ({
        id: p.id,
        name: p.name,
        connected: p.connected,
        spectator: !!p.spectator,
        deviceId: p.deviceId || null,
        streak: p.streak,
        points: p.points,
        wins: p.wins,
        losses: p.losses,
        draws: p.draws,
      })),
    queue: [...room.queue],
    games: room.games.map((g) => ({
      id: g.id,
      label: g.label,
      round: g.round,
      whiteId: g.whiteId,
      blackId: g.blackId,
      fen: chess.toFEN(g.state),
      turn: g.state.turn,
      moves: [...g.moves],
      lastMove: g.lastMove ? { ...g.lastMove } : null,
      clocksMs: { w: g.clocksMs.w, b: g.clocksMs.b },
      clockRunning: g.clockRunning,
      clockUpdatedAt: g.clockUpdatedAt,
      serverNow: t,
      status: g.status,
      result: g.result,
      reason: g.reason,
      winnerId: g.winnerId,
      drawOfferBy: g.drawOfferBy,
      timeRequestBy: g.timeRequestBy || null,
      timeNotice: g.timeNotice ? { ...g.timeNotice } : null,
      chess960: g.chess960,
      startFen: g.startFen || null,
      check: g.check,
    })),
    championId: room.championId,
    rematchVotes: [...room.rematchVotes],
    message: room.message,
  };
}

function send(socket, obj) {
  if (socket && socket.readyState === 1) {
    try { socket.send(JSON.stringify(obj)); } catch (_) { /* ignore */ }
  }
}

function sendError(socket, message) {
  send(socket, { type: 'error', message });
}

function broadcast(room) {
  const state = snapshot(room);
  for (const p of room.players.values()) {
    if (p.connected && p.socket) send(p.socket, { type: 'state', state });
  }
}

function activeGame(room) {
  return room.games.find((g) => g.status === 'active') || null;
}

// ------------------------------------------------- insufficient material

function pieceInfo(cell) {
  if (cell === null || cell === undefined || cell === 0 || cell === '' || cell === '.') return null;
  if (typeof cell === 'object') {
    const rawType = cell.type || cell.piece || cell.kind || cell.role || '';
    const type = String(rawType).toLowerCase().slice(-1);
    if (!'pnbrqk'.includes(type)) return null;
    let color = cell.color || cell.side || null;
    if (color) color = String(color).toLowerCase()[0];
    if (color !== 'w' && color !== 'b') {
      // Fall back to case of the type letter, e.g. {type:'P'} vs {type:'p'}.
      color = /^[A-Z]$/.test(String(rawType).slice(-1)) ? 'w' : 'b';
    }
    return { type, color };
  }
  if (typeof cell === 'string') {
    const letters = cell.replace(/[^a-zA-Z]/g, '');
    if (!letters) return null;
    const last = letters[letters.length - 1];
    const type = last.toLowerCase();
    if (!'pnbrqk'.includes(type)) return null;
    let color;
    if (letters.length >= 2 && /^[wb]$/i.test(letters[0])) color = letters[0].toLowerCase();
    else color = last === last.toUpperCase() ? 'w' : 'b';
    return { type, color };
  }
  return null;
}

// True if `color` ('w'|'b') has only a king, or king + one minor piece.
function insufficientMaterial(state, color) {
  if (!state || !Array.isArray(state.board)) return false;
  const others = [];
  for (const cell of state.board) {
    const p = pieceInfo(cell);
    if (p && p.color === color && p.type !== 'k') others.push(p.type);
  }
  if (others.length === 0) return true;
  if (others.length === 1 && (others[0] === 'n' || others[0] === 'b')) return true;
  return false;
}

// ------------------------------------------------------------ game ending

function freezeClock(game) {
  if (game.clockRunning && game.clocksMs[game.clockRunning] !== null) {
    const elapsed = now() - game.clockUpdatedAt;
    const side = game.clockRunning;
    game.clocksMs[side] = Math.max(0, game.clocksMs[side] - elapsed);
  }
  game.clockRunning = null;
  game.clockUpdatedAt = now();
}

function recordStats(room, game) {
  const white = room.players.get(game.whiteId);
  const black = room.players.get(game.blackId);
  if (game.result === '1/2-1/2') {
    if (white) white.draws++;
    if (black) black.draws++;
    if (room.mode === 'roundrobin') {
      if (white) white.points += 0.5;
      if (black) black.points += 0.5;
    }
  } else if (game.winnerId) {
    const winner = room.players.get(game.winnerId);
    const loser = room.players.get(game.winnerId === game.whiteId ? game.blackId : game.whiteId);
    if (winner) winner.wins++;
    if (loser) loser.losses++;
    if (room.mode === 'roundrobin' && winner) winner.points += 1;
  }
}

// Finish a game, update stats, then run mode progression. Caller broadcasts.
function finishGame(room, game, result, reason) {
  if (game.status === 'finished') return;
  freezeClock(game);
  game.status = 'finished';
  game.result = result;
  game.reason = reason || null;
  game.drawOfferBy = null;
  game.timeRequestBy = null;
  game.winnerId = result === '1-0' ? game.whiteId
    : result === '0-1' ? game.blackId : null;
  recordStats(room, game);
  progressMode(room, game);
  // Central record book (no-op unless DATABASE_URL is set).
  if (db.enabled()) {
    const white = room.players.get(game.whiteId);
    const black = room.players.get(game.blackId);
    const winner = game.winnerId ? room.players.get(game.winnerId) : null;
    db.recordGame({
      gameUid: room.code + ':' + game.id,
      roomCode: room.code,
      mode: room.mode,
      whiteDevice: white ? white.deviceId : null,
      blackDevice: black ? black.deviceId : null,
      whiteName: white ? white.name : 'White',
      blackName: black ? black.name : 'Black',
      winnerDevice: winner ? winner.deviceId : null,
      result,
      reason: game.reason,
      moves: game.moves,
      startFen: game.startFen || null,
    }).catch(() => { /* record book must never break a game */ });
  }
}

function flagFall(room, game) {
  // The side whose clock is running has run out of time.
  const flagged = game.clockRunning;
  if (!flagged) return;
  const opponent = flagged === 'w' ? 'b' : 'w';
  game.clocksMs[flagged] = 0;
  if (insufficientMaterial(game.state, opponent)) {
    finishGame(room, game, '1/2-1/2', 'timeout vs insufficient material');
  } else {
    finishGame(room, game, opponent === 'w' ? '1-0' : '0-1', 'timeout');
  }
}

function clockExpired(game) {
  if (game.status !== 'active' || !game.clockRunning) return false;
  const remaining = game.clocksMs[game.clockRunning];
  if (remaining === null || remaining === undefined) return false;
  return now() - game.clockUpdatedAt >= remaining;
}

// --------------------------------------------------------- mode progression

function progressMode(room, finishedGame) {
  if (room.mode === 'duel') {
    room.phase = 'finished';
    room.championId = finishedGame.winnerId;
    room.message = finishedGame.result === '1/2-1/2'
      ? 'Draw'
      : `${playerName(room, finishedGame.winnerId)} wins`;
  } else if (room.mode === 'koth') {
    progressKoth(room, finishedGame);
  } else if (room.mode === 'tournament') {
    progressTournament(room, finishedGame);
  } else if (room.mode === 'roundrobin') {
    progressRoundRobin(room);
  }
}

// ----- duel -----

function startDuelGame(room, whiteId, blackId) {
  room.games = [createGame(room, { label: 'Duel', whiteId, blackId })];
  room.phase = 'playing';
  room.championId = null;
  room.rematchVotes.clear();
  room.message = null;
}

function duelColors(room) {
  const host = room.hostId;
  const guest = room.playerOrder.find((id) => id !== host && !room.players.get(id).spectator);
  let hostWhite;
  if (room.options.color === 'white') hostWhite = true;
  else if (room.options.color === 'black') hostWhite = false;
  else hostWhite = crypto.randomBytes(1)[0] % 2 === 0;
  return hostWhite ? { whiteId: host, blackId: guest } : { whiteId: guest, blackId: host };
}

// ----- king of the hill -----

function maybeStartKothGame(room) {
  if (activeGame(room)) return;
  // Drop queue entries for players who no longer exist.
  room.queue = room.queue.filter((id) => room.players.has(id));
  if (room.queue.length < 2) {
    room.phase = room.queue.length === 1 && room.games.length ? room.phase : 'lobby';
    if (room.queue.length < 2 && !room.games.some((g) => g.status === 'active')) {
      // Keep phase 'playing' once a game has happened only if someone remains
      // waiting for a challenger; a lone first player is still in the lobby.
      room.phase = room.games.length ? 'playing' : 'lobby';
    }
    return;
  }
  const stayer = room.queue[0];
  const challenger = room.queue[1];
  const whiteId = room.kothStayerColor === 'w' ? stayer : challenger;
  const blackId = whiteId === stayer ? challenger : stayer;
  room.championId = stayer;
  room.games = [createGame(room, {
    label: `${playerName(room, whiteId)} vs ${playerName(room, blackId)}`,
    whiteId, blackId,
  })];
  room.phase = 'playing';
  room.message = null;
}

function progressKoth(room, game) {
  const stayerBefore = room.queue[0];
  let stayer;
  let toBack;
  if (game.winnerId) {
    stayer = game.winnerId;
    toBack = stayer === game.whiteId ? game.blackId : game.whiteId;
    const winner = room.players.get(stayer);
    const loser = room.players.get(toBack);
    if (winner) winner.streak = (winner.streak || 0) + 1;
    if (loser) loser.streak = 0;
    room.message = `${playerName(room, stayer)} wins and stays on`;
  } else {
    // Draw: the champion (front of queue / defender) stays; if this was the
    // first game the defender is queue[0] (white). Challenger goes to back.
    stayer = (stayerBefore === game.whiteId || stayerBefore === game.blackId)
      ? stayerBefore : game.whiteId;
    toBack = stayer === game.whiteId ? game.blackId : game.whiteId;
    room.message = 'Draw — champion stays on';
  }
  // The stayer alternates color for the next defense.
  const stayerColorThisGame = stayer === game.whiteId ? 'w' : 'b';
  room.kothStayerColor = stayerColorThisGame === 'w' ? 'b' : 'w';
  room.championId = stayer;

  const rest = room.queue.filter((id) => id !== stayer && id !== toBack && room.players.has(id));
  room.queue = [stayer, ...rest];
  if (room.players.has(toBack)) room.queue.push(toBack);

  maybeStartKothGame(room);
}

// ----- tournament -----

function startTournament(room) {
  const seeds = seatedPlayers(room).map((p) => p.id);
  room.tourney = {
    slots: {
      semi1: { winnerId: null },
      semi2: { winnerId: null },
      final: { winnerId: null },
    },
    finalCreated: false,
  };
  room.games = [];
  room.phase = 'playing';
  room.championId = null;
  room.message = null;

  if (seeds.length === 3) {
    // Player 0 gets a bye straight to the final; semi is 1 vs 2.
    room.tourney.slots.semi1.winnerId = seeds[0];
    room.games.push(createGame(room, {
      label: 'Semifinal', round: 1, slot: 'semi2',
      whiteId: seeds[1], blackId: seeds[2],
    }));
    room.message = `${playerName(room, seeds[0])} has a bye to the final`;
  } else {
    room.games.push(createGame(room, {
      label: 'Semifinal 1', round: 1, slot: 'semi1',
      whiteId: seeds[0], blackId: seeds[3],
    }));
    room.games.push(createGame(room, {
      label: 'Semifinal 2', round: 1, slot: 'semi2',
      whiteId: seeds[1], blackId: seeds[2],
    }));
  }
}

function progressTournament(room, game) {
  const t = room.tourney;
  if (!t || !game.slot) return;

  if (!game.winnerId) {
    // Draw: replay the same pairing with colors swapped.
    const label = game.label.endsWith(' replay') ? game.label : `${game.label} replay`;
    room.games.push(createGame(room, {
      label,
      round: game.round,
      slot: game.slot,
      whiteId: game.blackId,
      blackId: game.whiteId,
    }));
    room.message = 'Draw — replaying with colors swapped';
    return;
  }

  t.slots[game.slot].winnerId = game.winnerId;

  if (game.slot === 'final') {
    room.championId = game.winnerId;
    room.phase = 'finished';
    room.message = `${playerName(room, game.winnerId)} is the champion`;
    return;
  }

  const { semi1, semi2 } = t.slots;
  if (semi1.winnerId && semi2.winnerId && !t.finalCreated) {
    t.finalCreated = true;
    // A finalist who left before the final forfeits it.
    const present = [semi1.winnerId, semi2.winnerId].filter((id) => room.players.has(id));
    if (present.length < 2) {
      room.championId = present[0] || null;
      room.phase = 'finished';
      room.message = present[0]
        ? `${playerName(room, present[0])} is the champion (opponent left)`
        : 'Tournament over — both finalists left';
      return;
    }
    room.games.push(createGame(room, {
      label: 'Final', round: 2, slot: 'final',
      whiteId: semi1.winnerId, blackId: semi2.winnerId,
    }));
    room.message = 'Final: '
      + `${playerName(room, semi1.winnerId)} vs ${playerName(room, semi2.winnerId)}`;
  }
}

// ----- round robin -----

function circleRounds(playerIds) {
  const ids = [...playerIds];
  if (ids.length % 2 === 1) ids.push(null); // bye
  const n = ids.length;
  const rounds = [];
  let ring = [...ids];
  for (let r = 0; r < n - 1; r++) {
    const pairings = [];
    for (let i = 0; i < n / 2; i++) {
      const a = ring[i];
      const b = ring[n - 1 - i];
      if (a && b) {
        // Alternate colors a bit across rounds/pairs for balance.
        if ((r + i) % 2 === 0) pairings.push({ whiteId: a, blackId: b });
        else pairings.push({ whiteId: b, blackId: a });
      }
    }
    rounds.push(pairings);
    // Rotate all but the first element.
    ring = [ring[0], ring[n - 1], ...ring.slice(1, n - 1)];
  }
  return rounds;
}

function startRoundRobinRound(room) {
  const rr = room.rr;
  const pairings = rr.rounds[rr.currentRound];
  const created = [];
  for (const p of pairings) {
    const game = createGame(room, {
      label: `Round ${rr.currentRound + 1}: ${playerName(room, p.whiteId)} vs ${playerName(room, p.blackId)}`,
      round: rr.currentRound + 1,
      whiteId: p.whiteId,
      blackId: p.blackId,
    });
    room.games.push(game);
    created.push(game);
  }
  room.message = `Round ${rr.currentRound + 1} of ${rr.rounds.length}`;
  // Players who left earlier forfeit their remaining pairings.
  for (const game of created) {
    if (game.status !== 'active') continue;
    const whiteGone = !room.players.has(game.whiteId);
    const blackGone = !room.players.has(game.blackId);
    if (whiteGone && blackGone) finishGame(room, game, '1/2-1/2', 'both players left');
    else if (whiteGone) finishGame(room, game, '0-1', 'forfeit (left)');
    else if (blackGone) finishGame(room, game, '1-0', 'forfeit (left)');
  }
}

function startRoundRobin(room) {
  const ids = seatedPlayers(room).map((p) => p.id);
  room.rr = { rounds: circleRounds(ids), currentRound: 0 };
  room.games = [];
  room.phase = 'playing';
  room.championId = null;
  startRoundRobinRound(room);
}

function progressRoundRobin(room) {
  const rr = room.rr;
  if (!rr) return;
  const roundGames = room.games.filter((g) => g.round === rr.currentRound + 1);
  if (roundGames.some((g) => g.status === 'active')) return;

  if (rr.currentRound + 1 < rr.rounds.length) {
    rr.currentRound++;
    startRoundRobinRound(room);
    return;
  }

  // Finished: champion is the highest points total.
  const standings = seatedPlayers(room)
    .sort((a, b) => b.points - a.points);
  room.phase = 'finished';
  if (standings.length) {
    const top = standings[0];
    const tied = standings.filter((p) => p.points === top.points);
    room.championId = top.id;
    room.message = tied.length > 1
      ? `Tie at the top on ${top.points} points — ${top.name} takes it on tiebreak`
      : `${top.name} wins with ${top.points} points`;
  }
}

// ------------------------------------------------------------- leaving

function removePlayer(room, playerId) {
  const player = room.players.get(playerId);
  if (!player) return;

  // Forfeit any active game they are in.
  const game = room.games.find(
    (g) => g.status === 'active' && (g.whiteId === playerId || g.blackId === playerId)
  );

  room.players.delete(playerId);
  room.playerOrder = room.playerOrder.filter((id) => id !== playerId);
  room.queue = room.queue.filter((id) => id !== playerId);
  room.rematchVotes.delete(playerId);

  if (room.hostId === playerId) {
    room.hostId = room.playerOrder.find((id) => !room.players.get(id).spectator)
      || room.playerOrder[0] || null;
  }

  if (game) {
    const opponentId = game.whiteId === playerId ? game.blackId : game.whiteId;
    const result = opponentId === game.whiteId ? '1-0' : '0-1';
    // finishGame -> progressMode; the departed player is already removed, so
    // koth queue handling won't re-add them.
    finishGame(room, game, result, 'forfeit (left)');
  } else if (room.mode === 'koth') {
    maybeStartKothGame(room);
  }

  if (room.players.size === 0) {
    room.emptySince = now();
    if (room.mode === 'duel' && room.phase === 'finished') {
      rooms.delete(room.code);
    }
  }
}

// ------------------------------------------------------------ handlers

function handleCreate(socket, msg) {
  const mode = MODES.includes(msg.mode) ? msg.mode : null;
  if (!mode) return sendError(socket, 'invalid mode');
  const room = createRoom(mode, normalizeOptions(mode, msg.options));
  const player = addPlayer(room, msg.name, socket, false, msg.deviceId);
  room.hostId = player.id;
  room.name = roomName(room);
  if (mode === 'koth') room.queue.push(player.id);
  bindSocket(socket, room, player);
  send(socket, {
    type: 'joined', code: room.code, playerId: player.id,
    token: player.token, state: snapshot(room),
  });
  broadcast(room);
}

function handleJoin(socket, msg) {
  const code = typeof msg.code === 'string' ? msg.code.trim().toUpperCase() : '';
  const room = rooms.get(code);
  if (!room) return sendError(socket, 'That room is gone — pick another room.');

  // Rooms lobby (2026-12-24): Join and Watch are different buttons and the
  // server enforces the difference. Watch NEVER takes a seat. Join only
  // seats you if a seat is really open; a full/started room refuses the
  // seat instead of quietly seating (or spectating) you.
  const wantWatch = msg.intent === 'watch' || msg.watch === true || msg.spectator === true;

  if (wantWatch) {
    if (!canWatchRoom(room)) return sendError(socket, 'This room already has a full crowd watching.');
  } else if (!canJoinRoom(room)) {
    if ((room.mode === 'tournament' || room.mode === 'roundrobin') && room.phase !== 'lobby') {
      return sendError(socket, 'That game already started — you can watch it instead.');
    }
    return sendError(socket, 'That room is full — you can watch it instead.');
  }

  // No playing yourself (Jaylen, 2026-12-25 — "Lee is playing Lee"):
  // a seat is refused when someone with the same name (any capitalization)
  // or the same device is already seated. Watching is still allowed.
  if (!wantWatch) {
    const joinName = sanitizeName(msg.name).toLowerCase();
    const joinDevice = sanitizeDeviceId(msg.deviceId);
    const clash = seatedPlayers(room).find((p) =>
      p.name.toLowerCase() === joinName ||
      (joinDevice && p.deviceId && p.deviceId === joinDevice));
    if (clash) {
      return sendError(socket,
        `${clash.name} is already seated in this room — use a different name to play, or tap Watch.`);
    }
  }

  const player = addPlayer(room, msg.name, socket, wantWatch, msg.deviceId);
  bindSocket(socket, room, player);

  if (!wantWatch && room.mode === 'duel') {
    const seated = seatedPlayers(room).length;
    if (seated === 2) {
      const { whiteId, blackId } = duelColors(room);
      startDuelGame(room, whiteId, blackId);
    }
  } else if (!wantWatch && room.mode === 'koth') {
    room.queue.push(player.id);
    maybeStartKothGame(room);
  }

  send(socket, {
    type: 'joined', code: room.code, playerId: player.id,
    token: player.token, state: snapshot(room),
  });
  broadcast(room);
}

function handleRejoin(socket, msg) {
  const code = typeof msg.code === 'string' ? msg.code.trim().toUpperCase() : '';
  const room = rooms.get(code);
  if (!room) return sendError(socket, 'room not found');
  const player = [...room.players.values()].find((p) => p.token === msg.token);
  if (!player) return sendError(socket, 'invalid token');
  bindSocket(socket, room, player);
  send(socket, {
    type: 'joined', code: room.code, playerId: player.id,
    token: player.token, state: snapshot(room),
  });
  broadcast(room);
}

function handleStart(socket, room, player) {
  if (player.id !== room.hostId) return sendError(socket, 'only the host can start');
  if (room.phase !== 'lobby') return sendError(socket, 'already started');
  const count = seatedPlayers(room).length;
  if (room.mode === 'tournament') {
    if (count < 3 || count > 4) return sendError(socket, 'tournament needs 3 or 4 players');
    startTournament(room);
  } else if (room.mode === 'roundrobin') {
    if (count < 3 || count > 6) return sendError(socket, 'round robin needs 3 to 6 players');
    startRoundRobin(room);
  } else {
    return sendError(socket, 'this mode starts automatically');
  }
  broadcast(room);
}

function findPlayerGame(socket, room, player, gameId) {
  const game = room.games.find((g) => g.id === gameId);
  if (!game) { sendError(socket, 'game not found'); return null; }
  if (game.whiteId !== player.id && game.blackId !== player.id) {
    sendError(socket, 'you are not in this game');
    return null;
  }
  return game;
}

function handleMove(socket, room, player, msg) {
  const game = findPlayerGame(socket, room, player, msg.gameId);
  if (!game) return;
  if (game.status !== 'active') return sendError(socket, 'game is not active');

  const myColor = game.whiteId === player.id ? 'w' : 'b';
  if (game.state.turn !== myColor) return sendError(socket, 'not your turn');

  const { from, to, promotion } = msg;
  if (!Number.isInteger(from) || !Number.isInteger(to)
      || from < 0 || from > 63 || to < 0 || to > 63) {
    return sendError(socket, 'invalid squares');
  }

  // Flag check before the move is applied.
  if (clockExpired(game)) {
    flagFall(room, game);
    broadcast(room);
    return sendError(socket, 'time out');
  }

  let move = null;
  try {
    move = chess.findMove(game.state, from, to, promotion);
  } catch (_) { move = null; }
  if (!move) return sendError(socket, 'illegal move');

  let san;
  try { san = chess.moveToSAN(game.state, move); } catch (_) { san = `${from}-${to}`; }

  // Deduct elapsed time from the mover and switch the running clock.
  // Premove rule (copied from Chess.com): a premove costs at least
  // 0.1 seconds, and you need more than 0.1s left for it to count.
  const t = now();
  if (game.clockRunning && game.clocksMs[game.clockRunning] !== null) {
    let elapsed = t - game.clockUpdatedAt;
    if (msg.premove) {
      const remaining = game.clocksMs[game.clockRunning] - elapsed;
      if (remaining <= 100) {
        game.clocksMs[game.clockRunning] = Math.max(0, remaining);
        flagFall(room, game);
        broadcast(room);
        return sendError(socket, 'time out');
      }
      elapsed = Math.max(elapsed, 100);
    }
    game.clocksMs[game.clockRunning] = Math.max(
      0, game.clocksMs[game.clockRunning] - elapsed
    );
  }
  game.clockUpdatedAt = t;

  game.state = chess.applyMove(game.state, move);
  game.moves.push(san);
  game.lastMove = { from, to };
  game.drawOfferBy = null;

  const status = chess.gameStatus(game.state);
  game.check = !!status.check;

  if (status.over) {
    const result = status.result
      || (status.checkmate ? (game.state.turn === 'w' ? '0-1' : '1-0') : '1/2-1/2');
    finishGame(room, game, result, status.reason || (status.checkmate ? 'checkmate' : 'draw'));
  } else {
    game.clockRunning = room.options.timerSec ? game.state.turn : null;
  }
  broadcast(room);
}

function handleResign(socket, room, player, msg) {
  const game = findPlayerGame(socket, room, player, msg.gameId);
  if (!game) return;
  if (game.status !== 'active') return sendError(socket, 'game is not active');
  const winnerId = game.whiteId === player.id ? game.blackId : game.whiteId;
  finishGame(room, game, winnerId === game.whiteId ? '1-0' : '0-1', 'resignation');
  broadcast(room);
}

function handleDrawOffer(socket, room, player, msg) {
  const game = findPlayerGame(socket, room, player, msg.gameId);
  if (!game) return;
  if (game.status !== 'active') return sendError(socket, 'game is not active');
  if (game.drawOfferBy && game.drawOfferBy !== player.id) {
    // Offering back while an offer is pending counts as accepting it.
    finishGame(room, game, '1/2-1/2', 'draw agreement');
  } else {
    game.drawOfferBy = player.id;
  }
  broadcast(room);
}

function handleDrawAccept(socket, room, player, msg) {
  const game = findPlayerGame(socket, room, player, msg.gameId);
  if (!game) return;
  if (game.status !== 'active') return sendError(socket, 'game is not active');
  if (!game.drawOfferBy || game.drawOfferBy === player.id) {
    return sendError(socket, 'no draw offer to accept');
  }
  finishGame(room, game, '1/2-1/2', 'draw agreement');
  broadcast(room);
}

function handleDrawDecline(socket, room, player, msg) {
  const game = findPlayerGame(socket, room, player, msg.gameId);
  if (!game) return;
  if (game.drawOfferBy && game.drawOfferBy !== player.id) {
    game.drawOfferBy = null;
    broadcast(room);
  }
}


// "+2 minutes" (Jaylen, 2026-12-14): a seated player asks for two extra
// minutes on their own clock; the opponent accepts or declines. The
// request stays pending across moves (clock pressure is the point) and
// clears when answered, cancelled, or the game finishes.
const TIME_REQUEST_MS = 120000;

function setTimeNotice(game, kind, requesterId) {
  const seq = (game.timeNotice ? game.timeNotice.seq : 0) + 1;
  game.timeNotice = { kind, requesterId, seq };
}

// True (and game finished) if the running clock has already flagged, so
// a time request can never resurrect a game that is already over on time.
function flagIfExpired(room, game) {
  if (!clockExpired(game)) return false;
  flagFall(room, game);
  broadcast(room);
  return true;
}

function handleTimeRequest(socket, room, player, msg) {
  const game = findPlayerGame(socket, room, player, msg.gameId);
  if (!game) return;
  if (game.status !== 'active') return sendError(socket, 'game is not active');
  if (!room.options.timerSec || game.clocksMs.w === null || game.clocksMs.b === null) {
    return sendError(socket, 'this game has no clock');
  }
  if (game.timeRequestBy) {
    return sendError(socket, game.timeRequestBy === player.id
      ? 'you already asked for more time'
      : 'answer their time request first');
  }
  if (flagIfExpired(room, game)) return sendError(socket, 'time out');
  game.timeRequestBy = player.id;
  broadcast(room);
}

function handleTimeAccept(socket, room, player, msg) {
  const game = findPlayerGame(socket, room, player, msg.gameId);
  if (!game) return;
  if (game.status !== 'active') return sendError(socket, 'game is not active');
  if (!game.timeRequestBy || game.timeRequestBy === player.id) {
    return sendError(socket, 'no time request to accept');
  }
  if (flagIfExpired(room, game)) return sendError(socket, 'time out');
  const requesterId = game.timeRequestBy;
  const requesterColor = game.whiteId === requesterId ? 'w' : 'b';
  // Adding to the stored clock is correct even while it is running:
  // elapsed time is only deducted from clockUpdatedAt on the next move
  // (or freezeClock), so the requester gains exactly 2:00 of remaining
  // time and clockUpdatedAt must NOT move.
  game.clocksMs[requesterColor] += TIME_REQUEST_MS;
  game.timeRequestBy = null;
  setTimeNotice(game, 'accepted', requesterId);
  broadcast(room);
}

function handleTimeDecline(socket, room, player, msg) {
  const game = findPlayerGame(socket, room, player, msg.gameId);
  if (!game) return;
  if (game.status !== 'active') return sendError(socket, 'game is not active');
  if (!game.timeRequestBy || game.timeRequestBy === player.id) {
    return sendError(socket, 'no time request to decline');
  }
  if (flagIfExpired(room, game)) return sendError(socket, 'time out');
  const requesterId = game.timeRequestBy;
  game.timeRequestBy = null;
  setTimeNotice(game, 'declined', requesterId);
  broadcast(room);
}

function handleTimeCancel(socket, room, player, msg) {
  const game = findPlayerGame(socket, room, player, msg.gameId);
  if (!game) return;
  if (game.status !== 'active') return sendError(socket, 'game is not active');
  if (game.timeRequestBy !== player.id) {
    return sendError(socket, 'you have no time request to cancel');
  }
  game.timeRequestBy = null;
  setTimeNotice(game, 'cancelled', player.id);
  broadcast(room);
}

function handleRematch(socket, room, player) {
  if (room.mode !== 'duel') return sendError(socket, 'rematch is duel only');
  if (room.phase !== 'finished') return sendError(socket, 'game is not finished');
  if (player.spectator) return sendError(socket, 'watchers cannot vote for a rematch');
  const seated = [...room.players.values()].filter((p) => !p.spectator).length;
  if (seated !== 2) return sendError(socket, 'opponent has left');
  room.rematchVotes.add(player.id);
  if (room.rematchVotes.size >= 2) {
    const last = room.games[room.games.length - 1];
    // Swap colors from the previous game; fresh board (new 960 position).
    startDuelGame(room, last.blackId, last.whiteId);
  } else {
    room.message = `${player.name} wants a rematch`;
  }
  broadcast(room);
}

function handleClaimForfeit(socket, room, player, msg) {
  const game = findPlayerGame(socket, room, player, msg.gameId);
  if (!game) return;
  if (game.status !== 'active') return sendError(socket, 'game is not active');
  const opponentId = game.whiteId === player.id ? game.blackId : game.whiteId;
  const opponent = room.players.get(opponentId);
  if (!opponent || opponent.connected
      || !opponent.disconnectedAt
      || now() - opponent.disconnectedAt < GRACE_MS) {
    return sendError(socket, 'opponent has not been disconnected long enough');
  }
  finishGame(room, game, player.id === game.whiteId ? '1-0' : '0-1', 'forfeit (disconnect)');
  broadcast(room);
}

function handleLeave(socket, room, player) {
  socket._roomCode = null;
  socket._playerId = null;
  removePlayer(room, player.id);
  if (rooms.has(room.code)) broadcast(room);
}

// ------------------------------------------------------------ transport

function sendJson(res, status, obj) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(JSON.stringify(obj));
}

// Read a small JSON POST body (same 4 KB cap the claim route always had).
function readJsonBody(req, cb) {
  let body = '';
  req.on('data', (chunk) => { body += chunk; if (body.length > 4096) req.destroy(); });
  req.on('end', () => {
    try { cb(null, JSON.parse(body || '{}')); }
    catch (err) { cb(err); }
  });
  req.on('error', cb);
}

const httpServer = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'OPTIONS') return sendJson(res, 204, {});
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('ok');
  }
  try {
    if (req.method === 'GET' && url.pathname === '/api/rooms') {
      return sendJson(res, 200, { ok: true, rooms: listRooms() });
    }
    if (req.method === 'GET' && url.pathname === '/api/profile') {
      const deviceId = sanitizeDeviceId(url.searchParams.get('device') || '');
      const name = sanitizeName(url.searchParams.get('name') || 'Player');
      if (!db.enabled()) return sendJson(res, 200, { central: false });
      const profile = await db.profileFor(deviceId, name);
      if (!profile) return sendJson(res, 200, { central: false });
      return sendJson(res, 200, { central: true, ...profile });
    }
    if (req.method === 'GET' && url.pathname === '/api/game') {
      const id = parseInt(url.searchParams.get('id') || '', 10);
      if (!db.enabled() || !Number.isInteger(id) || id <= 0) {
        return sendJson(res, 404, { ok: false, error: 'game not found' });
      }
      const game = await db.gameById(id);
      if (!game) return sendJson(res, 404, { ok: false, error: 'game not found' });
      return sendJson(res, 200, { ok: true, game });
    }
    if (req.method === 'POST' && url.pathname === '/api/claim') {
      readJsonBody(req, async (err, msg) => {
        if (err) return sendJson(res, 400, { ok: false, error: 'bad request' });
        try {
          const deviceId = sanitizeDeviceId(msg.deviceId || '');
          const result = await db.claimProfile(msg.code, deviceId, sanitizeName(msg.name || 'Player'));
          sendJson(res, result.ok ? 200 : 400, result);
        } catch (_) {
          sendJson(res, 400, { ok: false, error: 'bad request' });
        }
      });
      return;
    }
    // Daily Puzzle leaderboard (2026-12-26). First try only: the DB
    // primary key (puzzle_date, device_id) + ON CONFLICT DO NOTHING
    // means a repeat submission can never overwrite a faster/slower
    // first result. Device ids never leave the server — rows carry a
    // `you` flag computed here instead.
    if (req.method === 'GET' && url.pathname === '/api/daily-leaderboard') {
      const date = url.searchParams.get('date') || easternDateKey();
      if (!isRealDateKey(date)) {
        return sendJson(res, 400, { ok: false, error: 'invalid date' });
      }
      const deviceId = sanitizeDeviceId(url.searchParams.get('device') || '');
      if (!db.enabled()) return sendJson(res, 200, { ok: false, central: false });
      const data = await db.dailyLeaderboard(date, deviceId);
      if (!data) return sendJson(res, 200, { ok: false, central: false });
      return sendJson(res, 200, dailyBoardPayload(date, data, deviceId));
    }
    if (req.method === 'POST' && url.pathname === '/api/daily-result') {
      readJsonBody(req, async (err, msg) => {
        if (err) return sendJson(res, 400, { ok: false, error: 'bad request' });
        const checked = validateDailyResult(msg);
        if (!checked.ok) return sendJson(res, 400, { ok: false, error: checked.error });
        if (!db.enabled()) return sendJson(res, 200, { ok: false, central: false });
        try {
          const data = await db.recordDailyResult(checked.value);
          if (!data) return sendJson(res, 200, { ok: false, central: false });
          return sendJson(res, 200,
            dailyBoardPayload(checked.value.date, data, checked.value.deviceId, data.recorded));
        } catch (e) {
          console.error('daily-result error:', e.message);
          return sendJson(res, 500, { ok: false, error: 'server error' });
        }
      });
      return;
    }
  } catch (err) {
    console.error('api error:', err.message);
    return sendJson(res, 500, { error: 'server error' });
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('not found');
});

const wss = new WebSocketServer({ server: httpServer, maxPayload: 64 * 1024 });

wss.on('connection', (socket) => {
  socket._roomCode = null;
  socket._playerId = null;
  socket._msgTimes = [];

  socket.on('message', (data) => {
    // Rate limit: ignore anything beyond 20 messages/second per socket.
    const t = now();
    socket._msgTimes = socket._msgTimes.filter((ts) => t - ts < 1000);
    if (socket._msgTimes.length >= 20) return;
    socket._msgTimes.push(t);

    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch (_) {
      return sendError(socket, 'malformed JSON');
    }
    if (!msg || typeof msg.type !== 'string') return sendError(socket, 'invalid message');

    try {
      switch (msg.type) {
        case 'create': return handleCreate(socket, msg);
        case 'join': return handleJoin(socket, msg);
        case 'rejoin': return handleRejoin(socket, msg);
        default: break;
      }

      const room = socket._roomCode ? rooms.get(socket._roomCode) : null;
      const player = room && socket._playerId ? room.players.get(socket._playerId) : null;
      if (!room || !player) return sendError(socket, 'not in a room');

      switch (msg.type) {
        case 'start': return handleStart(socket, room, player);
        case 'move': return handleMove(socket, room, player, msg);
        case 'resign': return handleResign(socket, room, player, msg);
        case 'drawOffer': return handleDrawOffer(socket, room, player, msg);
        case 'drawAccept': return handleDrawAccept(socket, room, player, msg);
        case 'drawDecline': return handleDrawDecline(socket, room, player, msg);
        case 'timeRequest': return handleTimeRequest(socket, room, player, msg);
        case 'timeAccept': return handleTimeAccept(socket, room, player, msg);
        case 'timeDecline': return handleTimeDecline(socket, room, player, msg);
        case 'timeCancel': return handleTimeCancel(socket, room, player, msg);
        case 'rematch': return handleRematch(socket, room, player);
        case 'claimForfeit': return handleClaimForfeit(socket, room, player, msg);
        case 'leave': return handleLeave(socket, room, player);
        default: return sendError(socket, 'unknown message type');
      }
    } catch (err) {
      // Never crash on a bad message.
      console.error('error handling message:', err);
      sendError(socket, 'server error');
    }
  });

  socket.on('close', () => {
    const room = socket._roomCode ? rooms.get(socket._roomCode) : null;
    const player = room && socket._playerId ? room.players.get(socket._playerId) : null;
    if (room && player && player.socket === socket) {
      player.socket = null;
      player.connected = false;
      player.disconnectedAt = now();
      if (room.players.size && [...room.players.values()].every((p) => !p.connected)) {
        if (!room.emptySince) room.emptySince = now();
      }
      broadcast(room);
    }
  });

  socket.on('error', () => { /* ignore socket errors */ });
});

// Periodic flag-fall checks + room cleanup.
const timer = setInterval(() => {
  const t = now();
  for (const room of [...rooms.values()]) {
    let changed = false;
    for (const game of [...room.games]) {
      if (clockExpired(game)) {
        flagFall(room, game);
        changed = true;
      }
    }
    if (changed) broadcast(room);

    const nobodyConnected = [...room.players.values()].every((p) => !p.connected);
    if ((room.players.size === 0 || nobodyConnected) && room.emptySince
        && t - room.emptySince > 10 * 60 * 1000) {
      rooms.delete(room.code);
    }
  }
}, 500);
if (timer.unref) timer.unref();

if (require.main === module) {
  httpServer.listen(PORT, () => {
    console.log(`family-chess server listening on port ${PORT}`);
  });
}

module.exports = {
  httpServer, rooms, sanitizeName, insufficientMaterial, roomSummary,
  listRooms, canJoinRoom, canWatchRoom,
  easternDateKey, isRealDateKey, validateDailyResult,
  rankDailyBoard, shapeDailyTotals, dailyBoardPayload,
};
