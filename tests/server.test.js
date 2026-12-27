'use strict';

/*
 * Integration test for the family-chess WebSocket server.
 * Spawns server/server.js on PORT=10123 with GRACE_MS=300 and drives it
 * with real WebSocket clients. Run: node tests/server.test.js
 * (requires `npm install` in server/ first)
 */

const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require(path.join(__dirname, '..', 'server', 'node_modules', 'ws'));
// Daily leaderboard pure helpers; no DB in tests, ever.
delete process.env.DATABASE_URL;
const daily = require(path.join(__dirname, '..', 'server', 'server.js'));

const PORT = 10123;
const URL = `ws://127.0.0.1:${PORT}`;

let passed = 0;
let failed = 0;
const failures = [];

function assert(cond, label) {
  if (cond) {
    passed++;
    console.log(`  ok - ${label}`);
  } else {
    failed++;
    failures.push(label);
    console.log(`  FAIL - ${label}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Computer wins never count (Jaylen, 2026-12-26).
const db = require(path.join(__dirname, '..', 'server', 'db.js'));
assert(db.isRecordableGame({ mode: 'duel', whiteName: 'Jaylen', blackName: 'AC' }) === true,
  'family game is recordable');
assert(db.isRecordableGame({ mode: 'computer', whiteName: 'Jaylen', blackName: 'Computer' }) === false,
  'computer-mode game never records');
assert(db.isRecordableGame({ mode: 'duel', whiteName: 'Computer', blackName: 'Jaylen' }) === false,
  'game vs Computer never records');

class Client {
  constructor(name) {
    this.name = name;
    this.ws = null;
    this.states = [];
    this.errors = [];
    this.joined = null;
    this.playerId = null;
    this.token = null;
    this.code = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(URL);
      const to = setTimeout(() => reject(new Error(`${this.name}: connect timeout`)), 5000);
      this.ws.on('open', () => { clearTimeout(to); resolve(); });
      this.ws.on('error', (err) => { clearTimeout(to); reject(err); });
      this.ws.on('message', (data) => {
        let msg;
        try { msg = JSON.parse(data.toString()); } catch (_) { return; }
        if (msg.type === 'joined') {
          this.joined = msg;
          this.playerId = msg.playerId;
          this.token = msg.token;
          this.code = msg.code;
          if (msg.state) this.states.push(msg.state);
        } else if (msg.type === 'state') {
          this.states.push(msg.state);
        } else if (msg.type === 'error') {
          this.errors.push(msg.message);
        }
      });
    });
  }

  send(obj) { this.ws.send(JSON.stringify(obj)); }

  get state() { return this.states[this.states.length - 1] || null; }

  // Wait until the latest received state satisfies predicate.
  async waitFor(predicate, label, timeout = 6000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const s = this.state;
      if (s && predicate(s)) return s;
      await sleep(25);
    }
    throw new Error(`${this.name}: timed out waiting for ${label}; last state: ${JSON.stringify(this.state)}`);
  }

  async waitForError(substr, label, timeout = 4000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (this.errors.some((e) => e.includes(substr))) return;
      await sleep(25);
    }
    throw new Error(`${this.name}: timed out waiting for error "${substr}" (${label}); errors: ${JSON.stringify(this.errors)}`);
  }

  close() {
    if (this.ws) {
      try { this.ws.close(); } catch (_) { /* ignore */ }
      this.ws = null;
    }
  }
}

async function makeClient(name) {
  const c = new Client(name);
  await c.connect();
  return c;
}

async function createRoom(client, mode, options) {
  client.send({ type: 'create', mode, name: client.name, options });
  await client.waitFor((s) => s.code && s.mode === mode, 'room created');
  if (!client.code) throw new Error(`${client.name}: no room code after create`);
  return client.code;
}

async function joinRoom(client, code, intent) {
  client.send({ type: 'join', code, name: client.name, intent: intent || 'join' });
  await client.waitFor((s) => s.code === code && s.players.some((p) => p.id === client.playerId), 'joined room');
}

async function fetchRooms() {
  const res = await fetch(`http://127.0.0.1:${PORT}/api/rooms`);
  const data = await res.json();
  return data.rooms || [];
}

function activeGame(state) {
  return state.games.find((g) => g.status === 'active') || null;
}

// ------------------------------------------------------------------ tests

async function testDuel() {
  console.log('\n1. duel');
  const alice = await makeClient('Alice');
  const bob = await makeClient('Bob');
  try {
    const code = await createRoom(alice, 'duel', { timerSec: 600, color: 'white', chess960: false, handicap: 'none' });
    assert(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}$/.test(code), `room code format (${code})`);
    assert(alice.state.phase === 'lobby', 'duel starts in lobby');

    await joinRoom(bob, code);
    const s = await alice.waitFor((st) => st.phase === 'playing' && activeGame(st), 'duel game active');
    const game = activeGame(s);
    assert(game.whiteId === alice.playerId && game.blackId === bob.playerId, 'host is white, guest is black');
    assert(game.turn === 'w', 'white to move first');
    assert(game.clocksMs.w === 600000 && game.clocksMs.b === 600000, 'clocks start at 600s');
    assert(game.clockRunning === 'w', 'white clock running');

    // White plays e2e4 (12 -> 28).
    alice.send({ type: 'move', gameId: game.id, from: 12, to: 28 });
    let st = await bob.waitFor((x) => {
      const g = activeGame(x);
      return g && g.moves.length === 1 && g.turn === 'b';
    }, 'e4 played');
    assert(activeGame(st).moves[0] === 'e4', `SAN recorded (got ${activeGame(st).moves[0]})`);
    assert(activeGame(st).lastMove.from === 12 && activeGame(st).lastMove.to === 28, 'lastMove recorded');
    assert(activeGame(st).clockRunning === 'b', 'black clock running after e4');

    // Illegal: white tries to move again (not her turn).
    const errCountBefore = alice.errors.length;
    alice.send({ type: 'move', gameId: game.id, from: 11, to: 27 }); // d2d4
    await alice.waitForError('not your turn', 'white moving twice rejected');
    assert(alice.errors.length > errCountBefore, 'error received for moving twice');
    assert(activeGame(alice.state).moves.length === 1, 'state unchanged after illegal move');

    // Illegal: black tries e2e4 (not his piece / illegal).
    bob.send({ type: 'move', gameId: game.id, from: 12, to: 28 });
    await bob.waitForError('illegal move', 'black e2e4 rejected');
    assert(activeGame(bob.state).moves.length === 1, 'state unchanged after black illegal move');

    // Black plays e7e5 (52 -> 36).
    bob.send({ type: 'move', gameId: game.id, from: 52, to: 36 });
    st = await alice.waitFor((x) => {
      const g = activeGame(x);
      return g && g.moves.length === 2 && g.turn === 'w';
    }, 'e5 played');
    assert(activeGame(st).moves[1] === 'e5', `black SAN recorded (got ${activeGame(st).moves[1]})`);

    // Draw offer + decline.
    alice.send({ type: 'drawOffer', gameId: game.id });
    st = await bob.waitFor((x) => activeGame(x) && activeGame(x).drawOfferBy === alice.playerId, 'draw offer visible');
    assert(!!st, 'draw offer broadcast');
    bob.send({ type: 'drawDecline', gameId: game.id });
    await alice.waitFor((x) => activeGame(x) && activeGame(x).drawOfferBy === null, 'draw declined');
    assert(activeGame(alice.state).status === 'active', 'game continues after draw decline');

    // White resigns -> black wins.
    alice.send({ type: 'resign', gameId: game.id });
    st = await bob.waitFor((x) => x.phase === 'finished', 'duel finished');
    const finished = st.games[st.games.length - 1];
    assert(finished.status === 'finished' && finished.result === '0-1', 'resign gives 0-1');
    assert(finished.winnerId === bob.playerId, 'black is winner after white resigns');
    assert(finished.reason === 'resignation', 'reason is resignation');

    // Rematch: both must vote; colors swap.
    alice.send({ type: 'rematch' });
    await bob.waitFor((x) => x.rematchVotes.includes(alice.playerId), 'rematch vote visible');
    assert(bob.state.phase === 'finished', 'one rematch vote does not restart');
    bob.send({ type: 'rematch' });
    st = await alice.waitFor((x) => x.phase === 'playing' && activeGame(x), 'rematch game active');
    const rematch = activeGame(st);
    assert(rematch.whiteId === bob.playerId && rematch.blackId === alice.playerId, 'rematch swaps colors');
    assert(rematch.moves.length === 0 && rematch.turn === 'w', 'rematch board reset');
    assert(rematch.id !== game.id, 'rematch is a new game');
  } finally {
    alice.close(); bob.close();
  }
}

async function testKoth() {
  console.log('\n2. king of the hill');
  const a = await makeClient('KothA');
  const b = await makeClient('KothB');
  const c = await makeClient('KothC');
  try {
    const code = await createRoom(a, 'koth', { timerSec: 300, color: 'white', chess960: false, handicap: 'none' });
    await joinRoom(b, code);
    let st = await a.waitFor((x) => activeGame(x), 'koth first game');
    let game = activeGame(st);
    assert(game.whiteId === a.playerId && game.blackId === b.playerId, 'first two in queue play, first is white');

    await joinRoom(c, code);
    st = await c.waitFor((x) => activeGame(x) && x.queue.length === 3, 'third player spectates');
    assert(activeGame(st).whiteId === a.playerId, 'spectator sees the active game');
    assert(st.queue[2] === c.playerId, 'third player waits in queue');

    // White (a) resigns -> b stays on, next game b vs c, a to back of queue.
    a.send({ type: 'resign', gameId: game.id });
    st = await c.waitFor((x) => {
      const g = activeGame(x);
      return g && g.id !== game.id
        && [g.whiteId, g.blackId].includes(b.playerId)
        && [g.whiteId, g.blackId].includes(c.playerId);
    }, 'winner vs third player');
    game = activeGame(st);
    assert(st.queue[0] === b.playerId, 'winner stays at front of queue');
    assert(st.queue[st.queue.length - 1] === a.playerId, 'loser goes to back of queue');
    assert(st.championId === b.playerId, 'winner is champion');
    const bPlayer = st.players.find((p) => p.id === b.playerId);
    assert(bPlayer.streak === 1, `winner streak is 1 (got ${bPlayer.streak})`);
    // Winner alternates color: b was black, so b is white in the defense.
    assert(game.whiteId === b.playerId && game.blackId === c.playerId, 'winner alternates color for next game');
  } finally {
    a.close(); b.close(); c.close();
  }
}

async function testTournament() {
  console.log('\n3. tournament');
  const clients = [];
  try {
    for (const n of ['T1', 'T2', 'T3', 'T4']) clients.push(await makeClient(n));
    const [host, p2, p3, p4] = clients;
    const code = await createRoom(host, 'tournament', { timerSec: 0, color: 'white', chess960: false, handicap: 'none' });
    await joinRoom(p2, code);
    await joinRoom(p3, code);
    await joinRoom(p4, code);
    await host.waitFor((x) => x.players.length === 4 && x.phase === 'lobby', '4 in lobby');

    host.send({ type: 'start' });
    let st = await host.waitFor((x) => x.phase === 'playing'
      && x.games.filter((g) => g.status === 'active').length === 2, 'two semis active');
    const semis = st.games.filter((g) => g.status === 'active');
    assert(semis.length === 2, 'two semifinal games');
    // Seeds by join order: 0v3 and 1v2.
    const semi1 = semis.find((g) => [g.whiteId, g.blackId].includes(host.playerId));
    const semi2 = semis.find((g) => [g.whiteId, g.blackId].includes(p2.playerId));
    assert(semi1 && [semi1.whiteId, semi1.blackId].includes(p4.playerId), 'semi1 is seed0 vs seed3');
    assert(semi2 && [semi2.whiteId, semi2.blackId].includes(p3.playerId), 'semi2 is seed1 vs seed2');
    assert(semi1.clocksMs.w === null && semi1.clockRunning === null, 'no-timer game has null clocks');

    // White resigns in both semis.
    const byId = new Map(clients.map((cl) => [cl.playerId, cl]));
    byId.get(semi1.whiteId).send({ type: 'resign', gameId: semi1.id });
    byId.get(semi2.whiteId).send({ type: 'resign', gameId: semi2.id });

    st = await host.waitFor((x) => x.games.some((g) => g.label.startsWith('Final') && g.status === 'active'), 'final appears');
    const final = st.games.find((g) => g.label.startsWith('Final') && g.status === 'active');
    assert(!!final, 'final game created');
    assert(final.whiteId === semi1.blackId && final.blackId === semi2.blackId, 'semi winners meet in final');

    byId.get(final.whiteId).send({ type: 'resign', gameId: final.id });
    st = await host.waitFor((x) => x.phase === 'finished' && x.championId, 'tournament finished');
    assert(st.championId === final.blackId, 'final winner is champion');
    assert(st.phase === 'finished', 'phase finished');
  } finally {
    clients.forEach((c) => c.close());
  }
}

async function testRoundRobin() {
  console.log('\n4. round robin');
  const clients = [];
  try {
    for (const n of ['R1', 'R2', 'R3', 'R4']) clients.push(await makeClient(n));
    const [host, p2, p3, p4] = clients;
    const code = await createRoom(host, 'roundrobin', { timerSec: 0, color: 'white', chess960: false, handicap: 'none' });
    await joinRoom(p2, code);
    await joinRoom(p3, code);
    await joinRoom(p4, code);
    await host.waitFor((x) => x.players.length === 4, '4 in lobby');

    host.send({ type: 'start' });
    const byId = new Map(clients.map((cl) => [cl.playerId, cl]));

    // 4 players => 3 rounds, 2 games per round, 6 games total.
    // White resigns every game; rounds should auto-advance.
    const resigned = new Set();
    const deadline = Date.now() + 15000;
    const roundsSeen = new Set();
    while (Date.now() < deadline) {
      const st = host.state;
      if (st) {
        for (const g of st.games) if (g.round) roundsSeen.add(g.round);
        if (st.phase === 'finished') break;
        for (const g of st.games.filter((x) => x.status === 'active')) {
          if (!resigned.has(g.id)) {
            resigned.add(g.id);
            byId.get(g.whiteId).send({ type: 'resign', gameId: g.id });
          }
        }
      }
      await sleep(50);
    }

    const st = await host.waitFor((x) => x.phase === 'finished', 'round robin finished', 5000);
    assert(roundsSeen.has(1) && roundsSeen.has(2) && roundsSeen.has(3),
      `all 3 rounds played (saw ${[...roundsSeen].join(',')})`);
    const finishedGames = st.games.filter((g) => g.status === 'finished');
    assert(finishedGames.length === 6, `6 games finished (got ${finishedGames.length})`);
    const pointsSum = st.players.reduce((sum, p) => sum + p.points, 0);
    assert(pointsSum === finishedGames.length,
      `standings points sum (${pointsSum}) equals number of games (${finishedGames.length})`);
    assert(!!st.championId, 'champion set');
    const champ = st.players.find((p) => p.id === st.championId);
    const maxPoints = Math.max(...st.players.map((p) => p.points));
    assert(champ && champ.points === maxPoints, 'champion has the most points');
  } finally {
    clients.forEach((c) => c.close());
  }
}

async function testReconnect() {
  console.log('\n5. reconnect');
  const alice = await makeClient('ReAlice');
  let bob = await makeClient('ReBob');
  try {
    const code = await createRoom(alice, 'duel', { timerSec: 600, color: 'white', chess960: false, handicap: 'none' });
    await joinRoom(bob, code);
    let st = await alice.waitFor((x) => activeGame(x), 'game active');
    const game = activeGame(st);
    const bobId = bob.playerId;
    const bobToken = bob.token;
    assert(!!bobToken, 'guest received a token');

    alice.send({ type: 'move', gameId: game.id, from: 12, to: 28 }); // e4
    await alice.waitFor((x) => activeGame(x) && activeGame(x).moves.length === 1, 'e4 played');

    // Guest disconnects; host sees connected:false.
    bob.close();
    st = await alice.waitFor((x) => {
      const p = x.players.find((pl) => pl.id === bobId);
      return p && p.connected === false;
    }, 'guest marked disconnected');
    assert(!!st, 'disconnect broadcast to opponent');

    // Guest rejoins with token on a fresh socket.
    bob = await makeClient('ReBob');
    bob.send({ type: 'rejoin', code, token: bobToken });
    st = await bob.waitFor((x) => x.players.some((p) => p.id === bobId && p.connected), 'seat restored');
    assert(bob.playerId === bobId, 'same playerId after rejoin');
    assert(activeGame(st).moves.length === 1, 'game state preserved across reconnect');

    // It is black's turn; rejoined guest can move e7e5.
    bob.send({ type: 'move', gameId: game.id, from: 52, to: 36 });
    st = await alice.waitFor((x) => activeGame(x) && activeGame(x).moves.length === 2, 'rejoined guest moves');
    assert(activeGame(st).moves[1] === 'e5', 'move after reconnect recorded');
  } finally {
    alice.close(); bob.close();
  }
}

async function testClaimForfeit() {
  console.log('\n6. claim forfeit (GRACE_MS=300)');
  const alice = await makeClient('ClaimAlice');
  const bob = await makeClient('ClaimBob');
  try {
    const code = await createRoom(alice, 'duel', { timerSec: 600, color: 'white', chess960: false, handicap: 'none' });
    await joinRoom(bob, code);
    const st = await alice.waitFor((x) => activeGame(x), 'game active');
    const game = activeGame(st);

    bob.close();
    await alice.waitFor((x) => {
      const p = x.players.find((pl) => pl.id === bob.playerId);
      return p && p.connected === false;
    }, 'guest disconnected');

    // Too early: grace period has not elapsed yet.
    alice.send({ type: 'claimForfeit', gameId: game.id });
    await alice.waitForError('not been disconnected long enough', 'early claim rejected');
    assert(activeGame(alice.state) !== null, 'game still active after early claim');

    await sleep(450);
    alice.send({ type: 'claimForfeit', gameId: game.id });
    const done = await alice.waitFor((x) => x.phase === 'finished', 'forfeit claimed');
    const finished = done.games[done.games.length - 1];
    assert(finished.winnerId === alice.playerId, 'claimer wins by forfeit');
  } finally {
    alice.close(); bob.close();
  }
}

async function testExtras() {
  console.log('\n7. extras: handicap, chess960, sanitize, malformed, 3p tournament');
  const host = await makeClient('  <b>Host</b> "x"  ');
  const guest = await makeClient('Guest');
  try {
    // Handicap: hostLess with timerSec 600 => host 300s, guest 600s.
    const code = await createRoom(host, 'duel', { timerSec: 600, color: 'white', chess960: true, handicap: 'hostLess' });
    const hostPlayer = host.state.players.find((p) => p.id === host.playerId);
    assert(!/[<>&"']/.test(hostPlayer.name), `name sanitized (got "${hostPlayer.name}")`);
    await joinRoom(guest, code);
    const st = await host.waitFor((x) => activeGame(x), 'handicap game active');
    const game = activeGame(st);
    assert(game.whiteId === host.playerId, 'host is white');
    assert(game.clocksMs.w === 300000 && game.clocksMs.b === 600000,
      `handicap clocks host 300s vs guest 600s (got ${game.clocksMs.w}/${game.clocksMs.b})`);
    assert(game.chess960 === true, 'chess960 flag set on game');

    // Malformed JSON and unknown types must not crash the server.
    host.ws.send('this is not json{{{');
    host.send({ type: 'nonsense' });
    await host.waitForError('malformed JSON', 'malformed JSON error');
    await host.waitForError('unknown message type', 'unknown type error');
    host.send({ type: 'drawOffer', gameId: game.id });
    await guest.waitFor((x) => activeGame(x) && activeGame(x).drawOfferBy === host.playerId,
      'server still responsive after malformed input');
    assert(true, 'server survives malformed input');
  } finally {
    host.close(); guest.close();
  }

  // 3-player tournament: player0 bye to final, semi draw replays swapped.
  const clients = [];
  try {
    for (const n of ['B1', 'B2', 'B3']) clients.push(await makeClient(n));
    const [h, p2, p3] = clients;
    const code = await createRoom(h, 'tournament', { timerSec: 0, color: 'white', chess960: false, handicap: 'none' });
    await joinRoom(p2, code);
    await joinRoom(p3, code);
    h.send({ type: 'start' });
    let st = await h.waitFor((x) => x.games.filter((g) => g.status === 'active').length === 1, 'one semi with bye');
    const semi = activeGame(st);
    assert([semi.whiteId, semi.blackId].includes(p2.playerId)
      && [semi.whiteId, semi.blackId].includes(p3.playerId), 'semi is player1 vs player2, player0 has bye');

    const byId = new Map(clients.map((cl) => [cl.playerId, cl]));
    byId.get(semi.whiteId).send({ type: 'drawOffer', gameId: semi.id });
    await byId.get(semi.blackId).waitFor(
      (x) => activeGame(x) && activeGame(x).drawOfferBy === semi.whiteId, 'semi draw offer');
    byId.get(semi.blackId).send({ type: 'drawAccept', gameId: semi.id });
    st = await h.waitFor((x) => {
      const g = activeGame(x);
      return g && g.id !== semi.id && g.label.includes('replay');
    }, 'draw replay created');
    const replay = activeGame(st);
    assert(replay.whiteId === semi.blackId && replay.blackId === semi.whiteId, 'replay swaps colors');

    byId.get(replay.whiteId).send({ type: 'resign', gameId: replay.id });
    st = await h.waitFor((x) => x.games.some((g) => g.label.startsWith('Final') && g.status === 'active'), 'final after replay');
    const final = st.games.find((g) => g.label.startsWith('Final') && g.status === 'active');
    assert([final.whiteId, final.blackId].includes(h.playerId), 'bye player is in the final');
    byId.get(final.blackId).send({ type: 'resign', gameId: final.id });
    st = await h.waitFor((x) => x.phase === 'finished' && x.championId, '3p tournament finished');
    assert(st.championId === final.whiteId, '3p tournament champion set');
  } finally {
    clients.forEach((c) => c.close());
  }
}

// ------------------------------------------------------------------ runner

async function waitForServer(child, timeout = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (child.exitCode !== null) throw new Error(`server exited early with code ${child.exitCode}`);
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/`);
      if (res.ok && (await res.text()) === 'ok') return;
    } catch (_) { /* not up yet */ }
    await sleep(100);
  }
  throw new Error('server did not come up in time');
}

async function testDuelSpectator() {
  console.log('\n8. duel spectator (watch-only)');
  const alice = await makeClient('Alice');
  const bob = await makeClient('Bob');
  const grandpa = await makeClient('Grandpa');
  try {
    const code = await createRoom(alice, 'duel', { timerSec: 600, color: 'white', chess960: false, handicap: 'none' });
    await joinRoom(bob, code);
    await alice.waitFor((st) => st.phase === 'playing' && activeGame(st), 'duel active');

    // Rooms lobby: Join into a full duel refuses the seat (no accidental
    // seating); Watch is the explicit way in and never takes a seat.
    grandpa.send({ type: 'join', code, name: grandpa.name, intent: 'join' });
    await grandpa.waitForError('full', 'join into full duel refused');
    assert(true, 'explicit Join into a full room is refused, not seated');
    await joinRoom(grandpa, code, 'watch');
    const gs = grandpa.state;
    const me = gs.players.find((p) => p.id === grandpa.playerId);
    assert(me && me.spectator === true, 'watcher is marked spectator');
    assert(gs.players.filter((p) => !p.spectator).length === 2, 'still exactly two seated players');
    const game = activeGame(gs);
    assert(game && game.whiteId === alice.playerId && game.blackId === bob.playerId,
      'spectator sees the live game');

    // Watcher cannot move, resign, or vote rematch.
    grandpa.send({ type: 'move', gameId: game.id, from: 12, to: 28 });
    await grandpa.waitForError('not in this game', 'spectator move rejected');
    assert(true, 'spectator move rejected');
    grandpa.send({ type: 'resign', gameId: game.id });
    await sleep(150);
    assert(activeGame(alice.state) !== null, 'spectator resign does not end the game');

    // Watcher sees moves live.
    alice.send({ type: 'move', gameId: game.id, from: 12, to: 28 }); // e4
    await grandpa.waitFor((st) => activeGame(st) && activeGame(st).moves.length === 1,
      'spectator receives move broadcast');
    assert(true, 'spectator sees moves live');

    // Game ends; watcher stays for the rematch but cannot vote.
    bob.send({ type: 'resign', gameId: game.id });
    await grandpa.waitFor((st) => st.phase === 'finished', 'spectator sees finish');
    grandpa.send({ type: 'rematch' });
    await grandpa.waitForError('watchers cannot', 'spectator rematch vote rejected');
    assert(true, 'spectator rematch vote rejected');
    alice.send({ type: 'rematch' });
    bob.send({ type: 'rematch' });
    await grandpa.waitFor((st) => st.phase === 'playing' && activeGame(st), 'rematch starts');
    assert(true, 'spectator carried into the rematch');
  } finally {
    alice.close(); bob.close(); grandpa.close();
  }
}



async function testTimeRequest() {
  console.log('\n9. +2 minutes time request');
  const alice = await makeClient('Alice');
  const bob = await makeClient('Bob');
  const grandpa = await makeClient('Grandpa');
  try {
    const code = await createRoom(alice, 'duel', { timerSec: 300, color: 'white', chess960: false, handicap: 'none' });
    await joinRoom(bob, code);
    await alice.waitFor((st) => st.phase === 'playing' && activeGame(st), 'duel active');
    await joinRoom(grandpa, code, 'watch'); // spectator
    const game = activeGame(alice.state);
    assert(game.timeRequestBy === null, 'no time request at start');
    assert(game.clocksMs.w === 300000 && game.clocksMs.b === 300000, 'clocks start at 300s');

    // Spectator cannot ask for time.
    grandpa.send({ type: 'timeRequest', gameId: game.id });
    await grandpa.waitForError('not in this game', 'spectator time request rejected');
    assert(true, 'spectator time request rejected');

    // Alice asks; Bob sees it pending.
    alice.send({ type: 'timeRequest', gameId: game.id });
    let st = await bob.waitFor((x) => activeGame(x) && activeGame(x).timeRequestBy === alice.playerId,
      'time request visible to opponent');
    assert(!!st, 'time request broadcast');

    // Duplicate + counter-request + self-accept all rejected while pending.
    alice.send({ type: 'timeRequest', gameId: game.id });
    await alice.waitForError('already asked', 'duplicate time request rejected');
    assert(true, 'duplicate time request rejected');
    bob.send({ type: 'timeRequest', gameId: game.id });
    await bob.waitForError('answer their time request first', 'counter-request rejected');
    assert(true, 'counter-request while pending rejected');
    alice.send({ type: 'timeAccept', gameId: game.id });
    await alice.waitForError('no time request to accept', 'self-accept rejected');
    assert(true, 'requester cannot accept own request');

    // Request stays pending across a move.
    alice.send({ type: 'move', gameId: game.id, from: 12, to: 28 }); // e4
    st = await bob.waitFor((x) => activeGame(x) && activeGame(x).moves.length === 1,
      'e4 played with request pending');
    assert(activeGame(st).timeRequestBy === alice.playerId, 'request survives a move');

    // Bob accepts: exactly +120s to BOTH clocks (Jaylen, 2026-12-26).
    const beforeW = activeGame(bob.state).clocksMs.w;
    const beforeB = activeGame(bob.state).clocksMs.b;
    bob.send({ type: 'timeAccept', gameId: game.id });
    st = await alice.waitFor((x) => activeGame(x) && activeGame(x).timeRequestBy === null &&
      activeGame(x).timeNotice && activeGame(x).timeNotice.kind === 'accepted', 'time accepted');
    assert(activeGame(st).clocksMs.w === beforeW + 120000,
      `accept adds exactly 120s to requester (${beforeW} -> ${activeGame(st).clocksMs.w})`);
    assert(activeGame(st).clocksMs.b === beforeB + 120000,
      'accept adds exactly 120s to opponent too (both clocks)');
    assert(activeGame(st).timeNotice.requesterId === alice.playerId, 'notice names the requester');

    // Bob asks while his own clock is running; Alice accepts.
    bob.send({ type: 'timeRequest', gameId: game.id });
    await alice.waitFor((x) => activeGame(x) && activeGame(x).timeRequestBy === bob.playerId,
      'bob request visible');
    const runBeforeB = activeGame(alice.state).clocksMs.b;
    const runBeforeW = activeGame(alice.state).clocksMs.w;
    alice.send({ type: 'timeAccept', gameId: game.id });
    st = await bob.waitFor((x) => activeGame(x) && activeGame(x).timeRequestBy === null &&
      activeGame(x).timeNotice && activeGame(x).timeNotice.seq === 2, 'running-clock accept');
    assert(activeGame(st).clocksMs.b === runBeforeB + 120000,
      'accept while clock running adds exactly 120s to stored clock');
    assert(activeGame(st).clocksMs.w === runBeforeW + 120000,
      'running-clock accept adds 120s to the other clock too');

    // Decline: no time added.
    bob.send({ type: 'move', gameId: game.id, from: 52, to: 36 }); // e5
    await alice.waitFor((x) => activeGame(x) && activeGame(x).moves.length === 2, 'e5 played');
    alice.send({ type: 'timeRequest', gameId: game.id });
    await bob.waitFor((x) => activeGame(x) && activeGame(x).timeRequestBy === alice.playerId,
      'second alice request visible');
    const decBeforeW = activeGame(bob.state).clocksMs.w;
    const decBeforeB = activeGame(bob.state).clocksMs.b;
    bob.send({ type: 'timeDecline', gameId: game.id });
    st = await alice.waitFor((x) => activeGame(x) && activeGame(x).timeRequestBy === null &&
      activeGame(x).timeNotice && activeGame(x).timeNotice.kind === 'declined', 'time declined');
    assert(activeGame(st).clocksMs.w === decBeforeW && activeGame(st).clocksMs.b === decBeforeB,
      'decline adds no time');

    // Cancel by the requester.
    alice.send({ type: 'timeRequest', gameId: game.id });
    await bob.waitFor((x) => activeGame(x) && activeGame(x).timeRequestBy === alice.playerId,
      'third alice request visible');
    alice.send({ type: 'timeCancel', gameId: game.id });
    st = await bob.waitFor((x) => activeGame(x) && activeGame(x).timeRequestBy === null &&
      activeGame(x).timeNotice && activeGame(x).timeNotice.kind === 'cancelled', 'time cancelled');
    assert(!!st, 'requester can cancel');

    // Finishing the game clears a pending request; rematch resets it.
    bob.send({ type: 'timeRequest', gameId: game.id });
    await alice.waitFor((x) => activeGame(x) && activeGame(x).timeRequestBy === bob.playerId,
      'bob request before resign visible');
    alice.send({ type: 'resign', gameId: game.id });
    st = await bob.waitFor((x) => x.phase === 'finished', 'game finished with request pending');
    assert(st.games[st.games.length - 1].timeRequestBy === null,
      'pending request cleared on finish');
    alice.send({ type: 'rematch' });
    bob.send({ type: 'rematch' });
    st = await alice.waitFor((x) => x.phase === 'playing' && activeGame(x) &&
      activeGame(x).id !== game.id, 'rematch game active');
    assert(activeGame(st).timeRequestBy === null && activeGame(st).timeNotice === null,
      'rematch starts with no time request or notice');
  } finally {
    alice.close(); bob.close(); grandpa.close();
  }

  // No-clock game: server rejects.
  const carol = await makeClient('Carol');
  const dave = await makeClient('Dave');
  try {
    const code = await createRoom(carol, 'duel', { timerSec: 0, color: 'white', chess960: false, handicap: 'none' });
    await joinRoom(dave, code);
    await carol.waitFor((st) => st.phase === 'playing' && activeGame(st), 'no-clock duel active');
    const game = activeGame(carol.state);
    carol.send({ type: 'timeRequest', gameId: game.id });
    await carol.waitForError('no clock', 'no-clock time request rejected');
    assert(true, 'no-clock time request rejected');
    assert(activeGame(carol.state).timeRequestBy === null, 'no pending request in no-clock game');
  } finally {
    carol.close(); dave.close();
  }
}

async function testRoomsLobby() {
  console.log('\n10. rooms lobby (list, join vs watch)');
  const host = await makeClient('Jaylen');
  const guest = await makeClient('Dad');
  const watcher = await makeClient('Grandpa');
  const late = await makeClient('Uncle');
  try {
    const code = await createRoom(host, 'tournament', { timerSec: 600, color: 'white', chess960: false, handicap: 'none' });
    assert(host.state.name === "Jaylen's Tournament", `room auto-named from host+mode (got ${host.state.name})`);

    // Watcher in the lobby does not take a tournament seat.
    await joinRoom(watcher, code, 'watch');
    let rooms = await fetchRooms();
    let room = rooms.find((r) => r.id === code);
    assert(!!room, 'created room appears in GET /api/rooms');
    assert(room.mode === 'tournament' && room.modeLabel === 'Tournament', 'listing shows game mode');
    assert(room.hostName === 'Jaylen', 'listing shows host');
    assert(room.seatedCount === 1 && room.seatedMax === 4, `listing seated 1/4 (got ${room.seatedCount}/${room.seatedMax})`);
    assert(room.watcherCount === 1 && room.watchers[0].name === 'Grandpa', 'listing shows watcher separately');
    assert(room.players.length === 1 && room.players[0].name === 'Jaylen', 'listing names seated players only');
    assert(room.canJoin === true && room.canWatch === true, 'lobby room can be joined and watched');
    assert(/Waiting/.test(room.status), `listing status waiting (got ${room.status})`);
    assert(room.timerSec === 600, 'listing shows timer');

    // No playing yourself: same name (any capitalization) cannot take
    // a second seat, but may still watch.
    const twin = await makeClient('jaylen');
    try {
      twin.send({ type: 'join', code, name: twin.name, intent: 'join' });
      await twin.waitForError('already seated', 'same-name join refused');
      assert(true, 'same-name join refused (no playing yourself)');
      await joinRoom(twin, code, 'watch');
      assert(twin.state.players.find((pl) => pl.id === twin.playerId).spectator === true,
        'same-name watcher may still watch');
    } finally {
      twin.close();
    }

    await joinRoom(guest, code, 'join');
    rooms = await fetchRooms();
    room = rooms.find((r) => r.id === code);
    assert(room.seatedCount === 2 && room.players.some((pl) => pl.name === 'Dad'),
      'listing updates live when someone joins (2 seated, Dad named)');

    // Fill the tournament (watcher must not count toward the 4 seats).
    const p3 = await makeClient('P3');
    const p4 = await makeClient('P4');
    try {
      await joinRoom(p3, code, 'join');
      await joinRoom(p4, code, 'join');
      rooms = await fetchRooms();
      room = rooms.find((r) => r.id === code);
      assert(room.seatedCount === 4 && room.canJoin === false && room.canWatch === true,
        'full room: canJoin false, canWatch true');
      late.send({ type: 'join', code, name: late.name, intent: 'join' });
      await late.waitForError('full', 'join into full tournament refused');
      assert(true, 'join into full tournament refused');
      await joinRoom(late, code, 'watch');
      assert(late.state.players.find((pl) => pl.id === late.playerId).spectator === true,
        'late watcher spectates the full room');

      // Host can start with 4 seated + 2 watchers; watchers are not seeded.
      host.send({ type: 'start' });
      const st = await host.waitFor((x) => x.phase === 'playing'
        && x.games.filter((g) => g.status === 'active').length === 2, 'tournament starts with watchers present');
      const seeded = new Set();
      st.games.forEach((g) => { seeded.add(g.whiteId); seeded.add(g.blackId); });
      assert(!seeded.has(watcher.playerId) && !seeded.has(late.playerId),
        'watchers are not seeded into tournament games');
      rooms = await fetchRooms();
      room = rooms.find((r) => r.id === code);
      assert(room && room.canJoin === false && room.canWatch === true && /Playing/.test(room.status),
        'started room lists as playing, watch-only');
      late.send({ type: 'join', code, name: 'Sneaky', intent: 'join' });
      await late.waitForError('already started', 'join after start refused');
      assert(true, 'join after tournament start refused');
    } finally {
      p3.close(); p4.close();
    }
  } finally {
    host.close(); guest.close(); watcher.close(); late.close();
  }

  // KOTH: watch does not enter the queue; join does.
  const a = await makeClient('HillHost');
  const b = await makeClient('HillGuest');
  const w = await makeClient('HillWatcher');
  try {
    const code = await createRoom(a, 'koth', { timerSec: 300, color: 'white', chess960: false, handicap: 'none' });
    await joinRoom(w, code, 'watch');
    assert(!w.state.queue.includes(w.playerId), 'koth watcher is not in the queue');
    await joinRoom(b, code, 'join');
    const st = await b.waitFor((x) => activeGame(x), 'koth game starts');
    assert(st.queue.length === 2 && !st.queue.includes(w.playerId),
      'koth queue holds only the two seated players');
    const rooms = await fetchRooms();
    const room = rooms.find((r) => r.id === code);
    assert(room && room.seatedCount === 2 && room.watcherCount === 1 && room.canJoin === true,
      'koth listing: 2 seated, 1 watching, join (queue) still open');
  } finally {
    a.close(); b.close(); w.close();
  }
}

// Daily Puzzle leaderboard: validation, ranking, podium totals, and
// graceful degradation when no database is configured. The first-try
// rule itself is the DB primary key + ON CONFLICT DO NOTHING (db.js);
// here we verify the payload shaping that reports recorded/rank and
// that device ids never leak into API output.
async function testDailyLeaderboard() {
  console.log('\n11. daily puzzle leaderboard');
  const today = '2026-12-26';
  const good = {
    deviceId: 'dev-test-1234', name: ' Grandpa<script> ',
    date: today, timeMs: 45200, attempts: 2, hintUsed: true,
  };
  const checked = daily.validateDailyResult(good, today);
  assert(checked.ok && checked.value.name === 'Grandpascript',
    'daily result validates + name sanitized');
  assert(daily.validateDailyResult({ ...good, date: '2026-12-25' }, today).ok,
    'yesterday accepted (timezone window)');
  assert(daily.validateDailyResult({ ...good, date: '2026-12-27' }, today).ok,
    'tomorrow accepted (timezone window)');
  assert(!daily.validateDailyResult({ ...good, date: '2026-12-20' }, today).ok,
    'old date rejected');
  assert(!daily.validateDailyResult({ ...good, date: '2026-02-30' }, today).ok,
    'impossible date rejected');
  assert(!daily.validateDailyResult({ ...good, timeMs: 500 }, today).ok,
    'too-fast time rejected');
  assert(!daily.validateDailyResult({ ...good, timeMs: 3600001 }, today).ok,
    'too-slow time rejected');
  assert(!daily.validateDailyResult({ ...good, timeMs: 45.2 }, today).ok,
    'non-integer time rejected');
  assert(!daily.validateDailyResult({ ...good, attempts: 0 }, today).ok,
    'zero attempts rejected');
  assert(!daily.validateDailyResult({ ...good, attempts: 101 }, today).ok,
    'too many attempts rejected');
  assert(!daily.validateDailyResult({ ...good, deviceId: 'x' }, today).ok,
    'bad device id rejected');
  assert(daily.validateDailyResult({ ...good, hintUsed: 'yes' }, today).value.hintUsed === false,
    'hintUsed only true when boolean true');
  assert(daily.isRealDateKey('2026-12-26') && !daily.isRealDateKey('26-12-2026'),
    'date key format checked');
  assert(/^\d{4}-\d{2}-\d{2}$/.test(daily.easternDateKey(new Date())),
    'eastern date key format');

  const rows = [
    { device_id: 'dev-bbb', name: 'Lee', time_ms: 60000, attempts: 1, hint_used: false, solved_at: '2026-12-26T15:00:00Z' },
    { device_id: 'dev-aaa', name: 'Jaylen', time_ms: 45200, attempts: 2, hint_used: true, solved_at: '2026-12-26T16:00:00Z' },
    { device_id: 'dev-ccc', name: 'AC', time_ms: 45200, attempts: 1, hint_used: false, solved_at: '2026-12-26T14:00:00Z' },
  ];
  const board = daily.rankDailyBoard(rows, 'dev-aaa');
  assert(board.map((r) => r.name).join(',') === 'AC,Jaylen,Lee',
    'board ranked fastest first, ties by earlier solve');
  assert(board[1].rank === 2 && board[1].you === true && board[0].you === false,
    'your row flagged with rank');
  assert(!JSON.stringify(board).includes('dev-'),
    'board output contains no device ids');

  const totals = daily.shapeDailyTotals([
    { device_id: 'dev-aaa', name: 'Jaylen', firsts: 2, seconds: 1, thirds: 0, solves: 5, best_time_ms: 30000 },
    { device_id: 'dev-bbb', name: 'Lee', firsts: 2, seconds: 3, thirds: 1, solves: 7, best_time_ms: 28000 },
    { device_id: 'dev-ccc', name: 'AC', firsts: 5, seconds: 0, thirds: 0, solves: 5, best_time_ms: 41000 },
  ], 'dev-bbb');
  assert(totals.map((r) => r.name).join(',') === 'AC,Lee,Jaylen',
    'totals sorted by 1sts, then 2nds, then 3rds');
  assert(totals[1].you === true && totals[1].firsts === 2 && totals[1].solves === 7,
    'totals carry podium counts + you flag');
  assert(!JSON.stringify(totals).includes('dev-'),
    'totals output contains no device ids');

  const payload = daily.dailyBoardPayload(today,
    { boardRows: rows, totalsRows: [] }, 'dev-aaa', false);
  assert(payload.ok && payload.recorded === false && payload.yourRank === 2,
    'repeat submission payload: recorded false, first rank kept');

  // HTTP layer with no DATABASE_URL: degrade, never crash or fake data.
  const boardRes = await fetch(
    `http://127.0.0.1:${PORT}/api/daily-leaderboard?date=${daily.easternDateKey()}&device=dev-test-1234`);
  const boardData = await boardRes.json();
  assert(boardRes.status === 200 && boardData.ok === false && boardData.central === false,
    'leaderboard GET degrades without DB');
  const badDateRes = await fetch(
    `http://127.0.0.1:${PORT}/api/daily-leaderboard?date=nope`);
  assert(badDateRes.status === 400, 'leaderboard GET rejects bad date');
  const postRes = await fetch(`http://127.0.0.1:${PORT}/api/daily-result`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...good, date: daily.easternDateKey() }),
  });
  const postData = await postRes.json();
  assert(postRes.status === 200 && postData.ok === false && postData.central === false,
    'daily result POST degrades without DB');
  const badPostRes = await fetch(`http://127.0.0.1:${PORT}/api/daily-result`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...good, timeMs: 10 }),
  });
  assert(badPostRes.status === 400, 'daily result POST validates before DB check');
}


async function main() {
  const serverPath = path.join(__dirname, '..', 'server', 'server.js');
  const child = spawn(process.execPath, [serverPath], {
    env: { ...process.env, PORT: String(PORT), GRACE_MS: '300', DATABASE_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => process.stdout.write(`[server] ${d}`));
  child.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));

  try {
    await waitForServer(child);
    console.log('health check GET / -> ok');

    const tests = [testDuel, testKoth, testTournament, testRoundRobin, testReconnect, testClaimForfeit, testExtras, testDuelSpectator, testTimeRequest, testRoomsLobby, testDailyLeaderboard];
    for (const t of tests) {
      try {
        await t();
      } catch (err) {
        failed++;
        failures.push(`${t.name}: ${err.message}`);
        console.log(`  FAIL - ${t.name} threw: ${err.message}`);
      }
      await sleep(100);
    }
  } finally {
    child.kill('SIGKILL');
  }

  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  if (failures.length) {
    console.log('Failures:');
    for (const f of failures) console.log(`  - ${f}`);
  }
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error('test runner error:', err);
  process.exit(1);
});
