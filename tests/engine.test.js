'use strict';
/* Plain-Node tests, no dependencies:  node tests/engine.test.js */
const fs = require('fs');
const path = require('path');
const Chess = require('../server/chess.js');
const PUZZLES = require('../puzzles.js');

let passed = 0;
let failed = 0;
const failures = [];

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}
function assertEqual(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    throw new Error((msg || 'not equal') + ': expected ' + e + ', got ' + a);
  }
}
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('ok - ' + name);
  } catch (err) {
    failed++;
    failures.push(name + ': ' + err.message);
    console.log('FAIL - ' + name + ': ' + err.message);
  }
}
const sq = Chess.parseSquare;
function play(state, from, to, promotion) {
  const move = Chess.findMove(state, sq(from), sq(to), promotion);
  assert(move, 'expected legal move ' + from + '-' + to);
  return Chess.applyMove(state, move);
}
function sanOf(state, from, to, promotion) {
  const move = Chess.findMove(state, sq(from), sq(to), promotion);
  assert(move, 'expected legal move ' + from + '-' + to);
  return Chess.moveToSAN(state, move);
}

// ------------------------------------------------------------- basics --
test('squareName / parseSquare round-trip', () => {
  assertEqual(Chess.squareName(0), 'a1');
  assertEqual(Chess.squareName(7), 'h1');
  assertEqual(Chess.squareName(56), 'a8');
  assertEqual(Chess.squareName(63), 'h8');
  assertEqual(Chess.squareName(sq('e4')), 'e4');
  for (let s = 0; s < 64; s++) assertEqual(sq(Chess.squareName(s)), s);
});

test('start position: 20 legal moves, perft(2)=400, perft(3)=8902', () => {
  const s = Chess.initialState();
  assertEqual(Chess.legalMoves(s).length, 20);
  assertEqual(Chess.legalMoves(s, sq('e2')).length, 2);
  const t0 = Date.now();
  assertEqual(Chess.perft(s, 2), 400);
  assertEqual(Chess.perft(s, 3), 8902);
  console.log('   (perft 2+3 took ' + (Date.now() - t0) + 'ms)');
});

test('FEN round-trips (start, middlegame with ep, Shredder 960)', () => {
  const fens = [
    Chess.START_FEN,
    'rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3',
    'r3k2r/pp1bppbp/2np1np1/8/3NP3/2N1BP2/PPP3PP/R3K2R b KQkq - 4 9',
    '6k1/8/8/8/8/8/8/1R3KR1 w GB - 0 1'
  ];
  for (const fen of fens) {
    assertEqual(Chess.toFEN(Chess.parseFEN(fen)), fen, 'round-trip ' + fen);
  }
  assertEqual(Chess.toFEN(Chess.initialState()), Chess.START_FEN);
});

test('applyMove does not mutate input; e4 sets ep square and clocks', () => {
  const s = Chess.initialState();
  const before = Chess.toFEN(s);
  const s2 = play(s, 'e2', 'e4');
  assertEqual(Chess.toFEN(s), before, 'input mutated');
  assertEqual(s2.turn, 'b');
  assertEqual(s2.ep, sq('e3'));
  assertEqual(s2.halfmove, 0);
  assertEqual(s2.fullmove, 1);
  const s3 = play(s2, 'e7', 'e5');
  assertEqual(s3.fullmove, 2);
  assertEqual(s3.ep, sq('e6'));
  const s4 = play(s3, 'g1', 'f3');
  assertEqual(s4.ep, null);
  assertEqual(s4.halfmove, 1);
});

// ---------------------------------------------------------------- SAN --
test('SAN: e4, Nf3, exd5, O-O, O-O-O, Qxf7#, disambiguation', () => {
  const start = Chess.initialState();
  assertEqual(sanOf(start, 'e2', 'e4'), 'e4');
  assertEqual(sanOf(start, 'g1', 'f3'), 'Nf3');

  const pawnCap = Chess.parseFEN('4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1');
  assertEqual(sanOf(pawnCap, 'e4', 'd5'), 'exd5');

  const castlePos = Chess.parseFEN('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  assertEqual(sanOf(castlePos, 'e1', 'g1'), 'O-O');
  assertEqual(sanOf(castlePos, 'e1', 'c1'), 'O-O-O');

  const scholars = Chess.parseFEN(
    'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 1');
  assertEqual(sanOf(scholars, 'h5', 'f7'), 'Qxf7#');

  const knights = Chess.parseFEN('4k3/8/8/8/8/8/3N1N2/4K3 w - - 0 1');
  assertEqual(sanOf(knights, 'd2', 'e4'), 'Nde4');
  assertEqual(sanOf(knights, 'f2', 'e4'), 'Nfe4');
});

// ------------------------------------------------------------ castling --
test('castling: legal castle moves king and rook, clears rights', () => {
  const s = Chess.parseFEN('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  const afterK = play(s, 'e1', 'g1');
  assertEqual(afterK.board[sq('g1')], 'K');
  assertEqual(afterK.board[sq('f1')], 'R');
  assertEqual(afterK.board[sq('e1')], null);
  assertEqual(afterK.board[sq('h1')], null);
  assertEqual(afterK.castling.K, null);
  assertEqual(afterK.castling.Q, null);
  assertEqual(afterK.castling.k, sq('h8'));

  const afterQ = play(s, 'e1', 'c1');
  assertEqual(afterQ.board[sq('c1')], 'K');
  assertEqual(afterQ.board[sq('d1')], 'R');
  assertEqual(afterQ.board[sq('a1')], null);
});

test('castling illegal through check and while in check', () => {
  // Black rook on f8 covers f1, the square the king must cross.
  const through = Chess.parseFEN('4kr2/8/8/8/8/8/8/4K2R w K - 0 1');
  assert(!Chess.legalMoves(through).some(m => m.castle),
    'castling through check was allowed');
  // Black rook on e8 gives check down the e-file.
  const inCheck = Chess.parseFEN('k3r3/8/8/8/8/8/8/4K2R w K - 0 1');
  assert(Chess.isInCheck(inCheck, 'w'));
  assert(!Chess.legalMoves(inCheck).some(m => m.castle),
    'castling out of check was allowed');
  // Pieces between king and rook also block castling (start position).
  const start = Chess.initialState();
  assert(!Chess.legalMoves(start).some(m => m.castle));
});

test('castling rights lost when rook moves or is captured', () => {
  const s = Chess.parseFEN('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  const after = play(s, 'a1', 'a8'); // Rxa8: white Q and black q both die
  assertEqual(after.castling.Q, null);
  assertEqual(after.castling.q, null);
  assertEqual(after.castling.K, sq('h1'));
  assertEqual(after.castling.k, sq('h8'));
});

// ---------------------------------------------------------- en passant --
test('en passant capture works and removes the captured pawn', () => {
  let s = Chess.initialState();
  s = play(s, 'e2', 'e4');
  s = play(s, 'a7', 'a6');
  s = play(s, 'e4', 'e5');
  s = play(s, 'd7', 'd5');
  assertEqual(s.ep, sq('d6'));
  assertEqual(sanOf(s, 'e5', 'd6'), 'exd6');
  const after = play(s, 'e5', 'd6');
  assertEqual(after.board[sq('d6')], 'P');
  assertEqual(after.board[sq('d5')], null, 'captured pawn not removed');
  assertEqual(after.board[sq('e5')], null);
});

test('en passant pin: capture exposing the king is illegal', () => {
  // Ka5 + Pb5 vs pc5 + Rh5: bxc6 e.p. removes both pawns from rank 5 and
  // opens the rook's line to the king.
  const s = Chess.parseFEN('8/8/8/KPp4r/8/8/8/4k3 w - c6 0 1');
  const pawnMoves = Chess.legalMoves(s, sq('b5'));
  assert(!pawnMoves.some(m => m.ep), 'pinned en passant capture was allowed');
  assert(pawnMoves.some(m => m.to === sq('b6')), 'b6 should still be legal');
});

// ------------------------------------------------------------ promotion --
test('promotion: four choices for push and capture; apply promotes', () => {
  const s = Chess.parseFEN('1r2k3/P7/8/8/8/8/8/4K3 w - - 0 1');
  const moves = Chess.legalMoves(s, sq('a7'));
  assertEqual(moves.length, 8, 'a8=Q/R/B/N and axb8=Q/R/B/N');
  assertEqual(moves.filter(m => m.to === sq('a8')).map(m => m.promotion).sort(),
    ['b', 'n', 'q', 'r']);
  assertEqual(sanOf(s, 'a7', 'b8', 'q'), 'axb8=Q+');
  const after = play(s, 'a7', 'a8', 'n');
  assertEqual(after.board[sq('a8')], 'N');
  assertEqual(after.board[sq('a7')], null);
});

// ------------------------------------------------------- pins / status --
test('pinned piece cannot move', () => {
  const s = Chess.parseFEN('4k3/8/8/8/4r3/8/4N3/4K3 w - - 0 1');
  assertEqual(Chess.legalMoves(s, sq('e2')).length, 0);
});

test("checkmate detection: fool's mate", () => {
  let s = Chess.initialState();
  s = play(s, 'f2', 'f3');
  s = play(s, 'e7', 'e5');
  s = play(s, 'g2', 'g4');
  assertEqual(sanOf(s, 'd8', 'h4'), 'Qh4#');
  s = play(s, 'd8', 'h4');
  const status = Chess.gameStatus(s);
  assert(status.over && status.checkmate && status.check);
  assertEqual(status.result, '0-1');
  assertEqual(status.reason, 'checkmate');
});

test('stalemate detection', () => {
  const s = Chess.parseFEN('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
  const status = Chess.gameStatus(s);
  assert(status.over && status.stalemate && status.draw && !status.check);
  assertEqual(status.result, '1/2-1/2');
});

test('insufficient material draws', () => {
  const draws = [
    '4k3/8/8/8/8/8/8/4K3 w - - 0 1',          // K vs K
    '4k3/8/8/8/8/8/8/4KN2 w - - 0 1',         // K+N vs K
    '4k3/8/8/8/8/8/8/2B1K3 w - - 0 1',        // K+B vs K
    '4k3/8/8/8/5b2/8/8/2B1K3 w - - 0 1'       // K+B vs K+B, same-color bishops
  ];
  for (const fen of draws) {
    const st = Chess.gameStatus(Chess.parseFEN(fen));
    assert(st.over && st.draw && st.reason === 'insufficient material', fen);
  }
  // Opposite-color bishops and K+R are NOT automatic draws.
  const notDraws = [
    '4k3/8/8/8/4b3/8/8/2B1K3 w - - 0 1',
    '4k3/8/8/8/8/8/8/4K2R w - - 0 1'
  ];
  for (const fen of notDraws) {
    assert(!Chess.gameStatus(Chess.parseFEN(fen)).over, fen + ' wrongly drawn');
  }
});

test('fifty-move rule at halfmove >= 100', () => {
  const s = Chess.parseFEN('4k3/8/8/8/8/8/4P3/4K2R w - - 100 60');
  const st = Chess.gameStatus(s);
  assert(st.over && st.draw && st.reason === 'fifty-move rule');
});

// ------------------------------------------------------------- Chess960 --
test('validate960 accepts/rejects correctly', () => {
  assert(Chess.validate960(['R', 'N', 'B', 'Q', 'K', 'B', 'N', 'R']));
  assert(Chess.validate960(['B', 'R', 'N', 'Q', 'N', 'K', 'R', 'B']));
  assert(!Chess.validate960(['B', 'R', 'B', 'N', 'Q', 'K', 'N', 'R']),
    'same-color bishops accepted');
  assert(!Chess.validate960(['K', 'R', 'N', 'B', 'Q', 'B', 'N', 'R']),
    'king outside rooks accepted');
  assert(!Chess.validate960(['R', 'N', 'B', 'Q', 'K', 'B', 'N', 'Q']),
    'wrong piece counts accepted');
  assert(!Chess.validate960(['R', 'N', 'B', 'Q', 'K', 'B', 'N']));
});

test('500 random 960 back ranks are all valid and varied', () => {
  let seed = 123456789;
  const rng = () => { // deterministic LCG so the test never flakes
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const seen = new Set();
  for (let i = 0; i < 500; i++) {
    const backRank = Chess.random960BackRank(rng);
    assert(Chess.validate960(backRank), 'invalid: ' + backRank.join(''));
    seen.add(backRank.join(''));
    const s = Chess.initialState({ chess960: true, backRank });
    assert(s.chess960);
    assertEqual(Chess.legalMoves(s).length > 0, true);
  }
  assert(seen.size > 100, 'random ranks lack variety: ' + seen.size);
});

test('960 castle applied correctly (king/rook swap + queenside)', () => {
  // King f1, rooks b1 and g1 (Shredder-FEN rights "GB").
  const s = Chess.parseFEN('6k1/8/8/8/8/8/8/1R3KR1 w GB - 0 1');
  assert(s.chess960, 'Shredder-FEN should flag chess960');
  assertEqual(s.castling.K, sq('g1'));
  assertEqual(s.castling.Q, sq('b1'));

  const afterK = play(s, 'f1', 'g1'); // king steps onto its rook's square
  assertEqual(afterK.board[sq('g1')], 'K');
  assertEqual(afterK.board[sq('f1')], 'R');
  assertEqual(afterK.castling.K, null);
  assertEqual(afterK.castling.Q, null);

  const afterQ = play(s, 'f1', 'c1');
  assertEqual(afterQ.board[sq('c1')], 'K');
  assertEqual(afterQ.board[sq('d1')], 'R');
  assertEqual(afterQ.board[sq('b1')], null);
  assertEqual(afterQ.board[sq('f1')], null);

  // Same castle reached via a full 960 starting position: with back rank
  // BRNQ NKRB the king (f1) and kingside rook (g1) simply swap.
  const start960 = Chess.initialState({
    chess960: true,
    backRank: ['B', 'R', 'N', 'Q', 'N', 'K', 'R', 'B']
  });
  assertEqual(Chess.toFEN(start960),
    'brnqnkrb/pppppppp/8/8/8/8/PPPPPPPP/BRNQNKRB w GBgb - 0 1');
  const castled = Chess.legalMoves(start960).filter(m => m.castle === 'K');
  assertEqual(castled.length, 1, 'immediate 960 kingside castle should be legal');
  assertEqual(Chess.moveToSAN(start960, castled[0]), 'O-O');
  const after = Chess.applyMove(start960, castled[0]);
  assertEqual(after.board[sq('g1')], 'K');
  assertEqual(after.board[sq('f1')], 'R');
  // Queenside castle is blocked by the knights on c1/e1 path squares.
  assert(!Chess.legalMoves(start960).some(m => m.castle === 'Q'));
});

// -------------------------------------------------------------- puzzles --
function isLegalPuzzlePosition(state) {
  let whiteKings = 0, blackKings = 0;
  for (let s = 0; s < 64; s++) {
    const p = state.board[s];
    if (p === 'K') whiteKings++;
    if (p === 'k') blackKings++;
    if ((p === 'P' || p === 'p') && (s < 8 || s >= 56)) return false;
  }
  if (whiteKings !== 1 || blackKings !== 1) return false;
  // Side NOT to move must not be in check.
  const notToMove = state.turn === 'w' ? 'b' : 'w';
  return !Chess.isInCheck(state, notToMove);
}
function matingMoves(state) {
  return Chess.legalMoves(state).filter(m =>
    Chess.gameStatus(Chess.applyMove(state, m)).checkmate);
}

test('puzzles: at least 12, legal positions, mate claims verified', () => {
  assert(Array.isArray(PUZZLES) && PUZZLES.length >= 12,
    'need >=12 puzzles, got ' + PUZZLES.length);
  for (const puzzle of PUZZLES) {
    assert(puzzle.fen && puzzle.title && puzzle.hint, 'puzzle missing fields');
    assert(puzzle.mateIn === 1 || puzzle.mateIn === 2, 'bad mateIn');
    const state = Chess.parseFEN(puzzle.fen);
    assert(isLegalPuzzlePosition(state),
      puzzle.title + ': illegal position ' + puzzle.fen);
    assert(!Chess.gameStatus(state).over, puzzle.title + ': already over');

    const matesNow = matingMoves(state);
    if (puzzle.mateIn === 1) {
      assert(matesNow.length >= 1, puzzle.title + ': no mate in 1');
      console.log('   mate-in-1 "' + puzzle.title + '": ' +
        matesNow.map(m => Chess.moveToSAN(state, m)).join(', '));
    } else {
      assertEqual(matesNow.length, 0,
        puzzle.title + ': is actually mate in 1, mislabeled');
      // Exists a first move after which EVERY legal reply allows a mate.
      let solution = null;
      for (const first of Chess.legalMoves(state)) {
        const afterFirst = Chess.applyMove(state, first);
        const replies = Chess.legalMoves(afterFirst);
        if (replies.length === 0) continue; // stalemate/mate handled above
        const allMate = replies.every(reply =>
          matingMoves(Chess.applyMove(afterFirst, reply)).length >= 1);
        if (allMate) { solution = { first, replies: replies.length }; break; }
      }
      assert(solution, puzzle.title + ': no forced mate in 2');
      console.log('   mate-in-2 "' + puzzle.title + '": 1. ' +
        Chess.moveToSAN(state, solution.first) +
        ' (all ' + solution.replies + ' replies allow mate)');
    }
  }
});

// ---------------------------------------------------------------- misc --
test('root chess.js copy is identical to server/chess.js', () => {
  const rootCopy = fs.readFileSync(path.join(__dirname, '..', 'chess.js'));
  const serverCopy = fs.readFileSync(path.join(__dirname, '..', 'server', 'chess.js'));
  assert(rootCopy.equals(serverCopy), 'chess.js copies differ');
});

test('state is JSON-serializable and survives a round-trip', () => {
  const s = play(Chess.initialState(), 'e2', 'e4');
  const revived = JSON.parse(JSON.stringify(s));
  assertEqual(Chess.toFEN(revived), Chess.toFEN(s));
  assertEqual(Chess.legalMoves(revived).length, 20);
});

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
if (failed > 0) {
  console.log('Failures:\n - ' + failures.join('\n - '));
  process.exit(1);
}
