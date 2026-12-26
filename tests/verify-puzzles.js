'use strict';
/*
 * Puzzle verifier — run before adding puzzles (the morning puzzle job
 * runs this after adding its 3 daily puzzles):
 *   node tests/verify-puzzles.js
 * Exit code 0 = every puzzle valid. Also required by engine.test.js.
 * Entry format is documented at the top of puzzles.js.
 */
const Chess = require('../server/chess.js');

const TYPES = ['mate1', 'mate2', 'mate3', 'win-material'];
const PHASES = ['opening', 'middlegame', 'endgame'];
const VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

function matingMoves(state) {
  return Chess.legalMoves(state).filter(m =>
    Chess.gameStatus(Chess.applyMove(state, m)).checkmate);
}

// Moves that force mate within n White moves. Full search for n <= 2.
// For n = 3, candidates are pruned to checks, captures, and the
// solution's first move (extraFirstMove) — enough to prove the mate
// is forced against every defense without a huge search.
function correctMoves(state, n, extraFirstMove) {
  let candidates = Chess.legalMoves(state);
  if (n >= 3) {
    candidates = candidates.filter(move =>
      state.board[move.to] || move.ep ||
      Chess.isInCheck(Chess.applyMove(state, move), 'b') ||
      (extraFirstMove && move.from === extraFirstMove.from &&
        move.to === extraFirstMove.to &&
        String(move.promotion || '') === String(extraFirstMove.promotion || '')));
  }
  return candidates.filter(move => {
    if (Chess.gameStatus(Chess.applyMove(state, move)).checkmate) return true;
    if (n < 2) return false;
    const after = Chess.applyMove(state, move);
    const replies = Chess.legalMoves(after);
    if (!replies.length) return false; // stalemate is not mate
    return replies.every(reply =>
      correctMoves(Chess.applyMove(after, reply), n - 1).length > 0);
  });
}

function material(state) {
  let total = 0;
  for (const p of state.board) {
    if (p) total += (p === p.toUpperCase() ? 1 : -1) * VALUES[p.toLowerCase()];
  }
  return total;
}

function isLegalPosition(state) {
  let wk = 0, bk = 0;
  for (let s = 0; s < 64; s++) {
    const p = state.board[s];
    if (p === 'K') wk++;
    if (p === 'k') bk++;
    if ((p === 'P' || p === 'p') && (s < 8 || s >= 56)) return false;
  }
  if (wk !== 1 || bk !== 1) return false;
  // Side NOT to move must not be in check; game must not already be over.
  const notToMove = state.turn === 'w' ? 'b' : 'w';
  return !Chess.isInCheck(state, notToMove) && !Chess.gameStatus(state).over;
}

// Play a solution line; returns { state, sans } or { error }.
function playSolution(state, solution) {
  let cur = state;
  const sans = [];
  for (const step of solution) {
    const move = Chess.findMove(cur, Chess.parseSquare(step.from),
      Chess.parseSquare(step.to), step.promotion);
    if (!move) return { error: 'illegal solution move ' + step.from + '-' + step.to };
    sans.push(Chess.moveToSAN(cur, move));
    cur = Chess.applyMove(cur, move);
  }
  return { state: cur, sans };
}

function verifyPuzzles(puzzles) {
  const errors = [];
  const warnings = [];
  const seenFen = new Map();
  const seenDaily = new Map();
  const counts = { total: 0, byType: {}, byPhase: {} };

  if (!Array.isArray(puzzles) || !puzzles.length) {
    return { errors: ['puzzle list is empty'], warnings, counts };
  }

  puzzles.forEach((puzzle, i) => {
    const name = (puzzle && puzzle.title) || ('puzzle #' + (i + 1));
    const fail = msg => errors.push(name + ': ' + msg);
    counts.total++;
    if (!puzzle || typeof puzzle !== 'object') { fail('not an object'); return; }
    if (!puzzle.fen || !puzzle.title || !puzzle.hint) fail('missing fen/title/hint');
    if (TYPES.indexOf(puzzle.type) === -1) fail('bad type ' + puzzle.type);
    if (PHASES.indexOf(puzzle.phase) === -1) fail('bad phase ' + puzzle.phase);
    counts.byType[puzzle.type] = (counts.byType[puzzle.type] || 0) + 1;
    counts.byPhase[puzzle.phase] = (counts.byPhase[puzzle.phase] || 0) + 1;

    if (seenFen.has(puzzle.fen)) fail('duplicate FEN (also ' + seenFen.get(puzzle.fen) + ')');
    seenFen.set(puzzle.fen, name);

    if (puzzle.daily !== undefined) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(puzzle.daily) ||
          isNaN(Date.parse(puzzle.daily + 'T12:00:00'))) {
        fail('daily tag is not a YYYY-MM-DD date: ' + puzzle.daily);
      } else if (seenDaily.has(puzzle.daily)) {
        fail('daily ' + puzzle.daily + ' already used by ' + seenDaily.get(puzzle.daily));
      } else {
        seenDaily.set(puzzle.daily, name);
      }
    }

    let state;
    try { state = Chess.parseFEN(puzzle.fen); } catch (e) {
      fail('FEN does not parse: ' + e.message); return;
    }
    if (state.turn !== 'w') fail('White must be to move');
    if (!isLegalPosition(state)) fail('illegal position');

    const mateIn = puzzle.type === 'mate1' ? 1
      : puzzle.type === 'mate2' ? 2
      : puzzle.type === 'mate3' ? 3 : null;
    if (mateIn && puzzle.mateIn !== undefined && puzzle.mateIn !== mateIn) {
      fail('mateIn ' + puzzle.mateIn + ' disagrees with type ' + puzzle.type);
    }

    const needsSolution = puzzle.type === 'mate3' || puzzle.type === 'win-material';
    if (needsSolution && (!Array.isArray(puzzle.solution) || !puzzle.solution.length)) {
      fail(puzzle.type + ' needs a solution line');
      return;
    }
    if (Array.isArray(puzzle.solution)) {
      if (puzzle.solution.length % 2 === 0) {
        fail('solution must end on a White move (odd number of moves)');
      }
      puzzle.solution.forEach(step => {
        if (!step || !/^[a-h][1-8]$/.test(step.from || '') ||
            !/^[a-h][1-8]$/.test(step.to || '')) {
          fail('bad solution step ' + JSON.stringify(step));
        }
        if (step && step.promotion &&
            ['q', 'r', 'b', 'n'].indexOf(String(step.promotion).toLowerCase()) === -1) {
          fail('bad promotion ' + step.promotion);
        }
      });
    }

    if (puzzle.type === 'mate1') {
      if (!matingMoves(state).length) fail('no mate in 1 exists');
    } else if (puzzle.type === 'mate2') {
      if (matingMoves(state).length) fail('is actually mate in 1, mislabeled');
      else if (!correctMoves(state, 2).length) fail('no forced mate in 2');
    } else if (puzzle.type === 'mate3') {
      if (correctMoves(state, 2).length) fail('is actually mate in 2 or less, mislabeled');
      const played = playSolution(state, puzzle.solution);
      if (played.error) fail(played.error);
      else if (!Chess.gameStatus(played.state).checkmate) {
        fail('solution does not end in checkmate (' + played.sans.join(' ') + ')');
      }
      const first = puzzle.solution && puzzle.solution[0];
      const extra = first ? {
        from: Chess.parseSquare(first.from), to: Chess.parseSquare(first.to),
        promotion: first.promotion
      } : null;
      if (!correctMoves(state, 3, extra).length) {
        fail('mate in 3 is not forced (a defense delays it past 3)');
      }
    } else if (puzzle.type === 'win-material') {
      if (!puzzle.goal) fail('win-material needs goal text');
      if (!(puzzle.gain > 0)) fail('win-material needs a positive gain');
      const before = material(state);
      const played = playSolution(state, puzzle.solution);
      if (played.error) fail(played.error);
      else {
        const gained = material(played.state) - before;
        if (gained < puzzle.gain) {
          fail('solution gains ' + gained + ' material, claims ' + puzzle.gain);
        }
      }
    }

    // Optional solution on mate1/mate2 must at least be legal and mate.
    if (!needsSolution && Array.isArray(puzzle.solution) && puzzle.solution.length) {
      const played = playSolution(state, puzzle.solution);
      if (played.error) fail(played.error);
      else if (!Chess.gameStatus(played.state).checkmate) {
        warnings.push(name + ': optional solution does not end in mate');
      }
    }
  });

  return { errors, warnings, counts };
}

if (require.main === module) {
  const puzzles = require('../puzzles.js');
  const { errors, warnings, counts } = verifyPuzzles(puzzles);
  console.log('Puzzles: ' + counts.total +
    '  by type ' + JSON.stringify(counts.byType) +
    '  by phase ' + JSON.stringify(counts.byPhase));
  warnings.forEach(w => console.log('warn - ' + w));
  if (errors.length) {
    errors.forEach(e => console.log('FAIL - ' + e));
    console.log(errors.length + ' puzzle error(s)');
    process.exit(1);
  }
  console.log('All puzzles verified.');
}

module.exports = { verifyPuzzles, correctMoves, matingMoves, material };
