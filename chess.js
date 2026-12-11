'use strict';
/*
 * Family Chess engine — vanilla JS, no dependencies.
 * UMD: window.ChessEngine in the browser, module.exports in Node.
 *
 * Squares: 0=a1, 7=h1, 56=a8, 63=h8.
 *   file = sq % 8 (0=a .. 7=h), rank = floor(sq / 8) (0=rank1 .. 7=rank8)
 *
 * State (JSON-serializable):
 *   { board:[64] of 'P','N','B','R','Q','K' (white, uppercase),
 *     lowercase for black, null for empty;
 *     turn:'w'|'b';
 *     castling:{K:rookSqOrNull, Q:..., k:..., q:...}  // rook square per
 *       right, which is what makes Chess960 castling work;
 *     ep:squareOrNull,        // en passant target square
 *     halfmove:int, fullmove:int, chess960:bool }
 *
 * Moves: {from,to,promotion,castle,ep,capture,piece,captured}
 *   promotion: 'q'|'r'|'b'|'n'|undefined
 *   castle:    'K'|'Q'|'k'|'q'|undefined  (to = king's final square:
 *              g-file kingside, c-file queenside, on the home rank)
 *   ep:        true for an en passant capture
 *   captured:  captured piece char, or null
 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.ChessEngine = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {

  var START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  var STANDARD_BACK_RANK = ['R', 'N', 'B', 'Q', 'K', 'B', 'N', 'R'];

  function fileOf(sq) { return sq % 8; }
  function rankOf(sq) { return Math.floor(sq / 8); }
  function makeSq(file, rank) { return rank * 8 + file; }
  function onBoard(file, rank) { return file >= 0 && file < 8 && rank >= 0 && rank < 8; }
  function colorOf(piece) { return piece === piece.toUpperCase() ? 'w' : 'b'; }
  function opposite(color) { return color === 'w' ? 'b' : 'w'; }

  function squareName(sq) {
    return 'abcdefgh'.charAt(fileOf(sq)) + String(rankOf(sq) + 1);
  }
  function parseSquare(name) {
    if (typeof name !== 'string' || !/^[a-h][1-8]$/.test(name)) {
      throw new Error('Invalid square: ' + name);
    }
    return makeSq(name.charCodeAt(0) - 97, name.charCodeAt(1) - 49);
  }

  // ---------------------------------------------------------------- FEN --

  function findKing(board, color) {
    var k = color === 'w' ? 'K' : 'k';
    for (var sq = 0; sq < 64; sq++) if (board[sq] === k) return sq;
    return null;
  }

  function parseFEN(fen, opts) {
    opts = opts || {};
    if (typeof fen !== 'string') throw new Error('FEN must be a string');
    var parts = fen.trim().split(/\s+/);
    if (parts.length < 2) throw new Error('Invalid FEN: ' + fen);

    var board = new Array(64).fill(null);
    var rows = parts[0].split('/');
    if (rows.length !== 8) throw new Error('Invalid FEN board: ' + parts[0]);
    for (var i = 0; i < 8; i++) {
      var rank = 7 - i; // FEN lists rank 8 first
      var file = 0;
      var row = rows[i];
      for (var j = 0; j < row.length; j++) {
        var ch = row.charAt(j);
        if (ch >= '1' && ch <= '8') {
          file += ch.charCodeAt(0) - 48;
        } else if ('PNBRQKpnbrqk'.indexOf(ch) !== -1) {
          if (file > 7) throw new Error('Invalid FEN row: ' + row);
          board[makeSq(file, rank)] = ch;
          file++;
        } else {
          throw new Error('Invalid FEN character: ' + ch);
        }
      }
      if (file !== 8) throw new Error('Invalid FEN row width: ' + row);
    }

    var turn = parts[1];
    if (turn !== 'w' && turn !== 'b') throw new Error('Invalid FEN turn: ' + turn);

    var castling = { K: null, Q: null, k: null, q: null };
    var castleField = parts[2] || '-';
    var sawShredder = false;
    if (castleField !== '-') {
      for (var c = 0; c < castleField.length; c++) {
        var letter = castleField.charAt(c);
        if (letter === 'K' || letter === 'Q' || letter === 'k' || letter === 'q') {
          var color = (letter === 'K' || letter === 'Q') ? 'w' : 'b';
          var kingside = (letter === 'K' || letter === 'k');
          castling[letter] = findCastlingRook(board, color, kingside);
        } else if (/^[A-Ha-h]$/.test(letter)) {
          // Shredder-FEN: file letter of the rook that may castle.
          sawShredder = true;
          var sColor = letter === letter.toUpperCase() ? 'w' : 'b';
          var sFile = letter.toLowerCase().charCodeAt(0) - 97;
          var sRank = sColor === 'w' ? 0 : 7;
          var rookSq = makeSq(sFile, sRank);
          var kingSq = findKing(board, sColor);
          if (kingSq === null) throw new Error('Shredder-FEN castling without a king');
          var side = sFile > fileOf(kingSq)
            ? (sColor === 'w' ? 'K' : 'k')
            : (sColor === 'w' ? 'Q' : 'q');
          castling[side] = rookSq;
        } else {
          throw new Error('Invalid FEN castling field: ' + castleField);
        }
      }
    }

    var ep = null;
    if (parts[3] && parts[3] !== '-') ep = parseSquare(parts[3]);
    var halfmove = parts[4] !== undefined ? parseInt(parts[4], 10) : 0;
    var fullmove = parts[5] !== undefined ? parseInt(parts[5], 10) : 1;
    if (isNaN(halfmove) || halfmove < 0) halfmove = 0;
    if (isNaN(fullmove) || fullmove < 1) fullmove = 1;

    var chess960;
    if (opts.chess960 !== undefined) {
      chess960 = !!opts.chess960;
    } else {
      chess960 = sawShredder || castlingLooks960(board, castling);
    }

    return {
      board: board,
      turn: turn,
      castling: castling,
      ep: ep,
      halfmove: halfmove,
      fullmove: fullmove,
      chess960: chess960
    };
  }

  // For standard KQkq letters: the castling rook is on the home rank, on the
  // correct side of the king. Prefer the corner rook (h/a file) when present,
  // otherwise the outermost rook on that side (X-FEN style positions).
  function findCastlingRook(board, color, kingside) {
    var rank = color === 'w' ? 0 : 7;
    var rook = color === 'w' ? 'R' : 'r';
    var kingSq = findKing(board, color);
    var kingFile = kingSq === null ? 4 : fileOf(kingSq);
    var corner = makeSq(kingside ? 7 : 0, rank);
    if (board[corner] === rook) return corner;
    var found = null;
    for (var f = 0; f < 8; f++) {
      var sq = makeSq(f, rank);
      if (board[sq] !== rook) continue;
      if (kingside && f > kingFile) found = sq;          // keep rightmost
      if (!kingside && f < kingFile && found === null) found = sq; // leftmost
    }
    return found;
  }

  function castlingLooks960(board, castling) {
    var checks = [['K', 7], ['Q', 0], ['k', 7], ['q', 0]];
    for (var i = 0; i < checks.length; i++) {
      var sq = castling[checks[i][0]];
      if (sq !== null && fileOf(sq) !== checks[i][1]) return true;
    }
    // King not on the e-file while castling rights remain also implies 960.
    var anyRight = castling.K !== null || castling.Q !== null ||
                   castling.k !== null || castling.q !== null;
    if (anyRight) {
      var wk = findKing(board, 'w');
      var bk = findKing(board, 'b');
      if ((wk !== null && fileOf(wk) !== 4 && castling.K !== null || castling.Q !== null) ||
          (bk !== null && fileOf(bk) !== 4 && (castling.k !== null || castling.q !== null))) {
        // Only flag it when the off-e-file king actually holds a right.
        if ((wk !== null && fileOf(wk) !== 4 && (castling.K !== null || castling.Q !== null)) ||
            (bk !== null && fileOf(bk) !== 4 && (castling.k !== null || castling.q !== null))) {
          return true;
        }
      }
    }
    return false;
  }

  function toFEN(state) {
    var rows = [];
    for (var rank = 7; rank >= 0; rank--) {
      var row = '';
      var empty = 0;
      for (var file = 0; file < 8; file++) {
        var piece = state.board[makeSq(file, rank)];
        if (!piece) {
          empty++;
        } else {
          if (empty) { row += String(empty); empty = 0; }
          row += piece;
        }
      }
      if (empty) row += String(empty);
      rows.push(row);
    }

    var castling = '';
    var order = ['K', 'Q', 'k', 'q'];
    for (var i = 0; i < order.length; i++) {
      var key = order[i];
      var rookSq = state.castling[key];
      if (rookSq === null || rookSq === undefined) continue;
      var kingside = key === 'K' || key === 'k';
      var cornerFile = kingside ? 7 : 0;
      if (fileOf(rookSq) === cornerFile) {
        castling += key;
      } else {
        // Shredder-FEN file letter.
        var letter = 'abcdefgh'.charAt(fileOf(rookSq));
        castling += (key === 'K' || key === 'Q') ? letter.toUpperCase() : letter;
      }
    }
    if (!castling) castling = '-';

    return rows.join('/') + ' ' + state.turn + ' ' + castling + ' ' +
      (state.ep === null || state.ep === undefined ? '-' : squareName(state.ep)) +
      ' ' + state.halfmove + ' ' + state.fullmove;
  }

  // ------------------------------------------------------- initial setup --

  function validate960(backRank) {
    if (!Array.isArray(backRank) || backRank.length !== 8) return false;
    var counts = { R: 0, N: 0, B: 0, Q: 0, K: 0 };
    var bishopFiles = [];
    var rookFiles = [];
    var kingFile = -1;
    for (var f = 0; f < 8; f++) {
      var p = String(backRank[f]).toUpperCase();
      if (!(p in counts)) return false;
      counts[p]++;
      if (p === 'B') bishopFiles.push(f);
      if (p === 'R') rookFiles.push(f);
      if (p === 'K') kingFile = f;
    }
    if (counts.R !== 2 || counts.N !== 2 || counts.B !== 2 ||
        counts.Q !== 1 || counts.K !== 1) return false;
    // Bishops on opposite colors: on one rank, color parity = file parity.
    if ((bishopFiles[0] % 2) === (bishopFiles[1] % 2)) return false;
    // King between the rooks.
    if (!(rookFiles[0] < kingFile && kingFile < rookFiles[1])) return false;
    return true;
  }

  function random960BackRank(rng) {
    rng = typeof rng === 'function' ? rng : Math.random;
    function pick(n) {
      var v = Math.floor(rng() * n);
      if (v < 0) v = 0;
      if (v >= n) v = n - 1;
      return v;
    }
    var squares = [null, null, null, null, null, null, null, null];
    // One bishop on a dark square (even file on rank 1), one on light.
    squares[[0, 2, 4, 6][pick(4)]] = 'B';
    squares[[1, 3, 5, 7][pick(4)]] = 'B';
    function emptyFiles() {
      var out = [];
      for (var f = 0; f < 8; f++) if (!squares[f]) out.push(f);
      return out;
    }
    var free = emptyFiles();
    squares[free[pick(free.length)]] = 'Q';
    for (var n = 0; n < 2; n++) {
      free = emptyFiles();
      squares[free[pick(free.length)]] = 'N';
    }
    // The last three squares, left to right, are R-K-R: this guarantees the
    // king sits between the rooks.
    free = emptyFiles();
    squares[free[0]] = 'R';
    squares[free[1]] = 'K';
    squares[free[2]] = 'R';
    return squares;
  }

  function initialState(opts) {
    opts = opts || {};
    var backRank = opts.backRank
      ? opts.backRank.map(function (p) { return String(p).toUpperCase(); })
      : STANDARD_BACK_RANK.slice();
    if (backRank.length !== 8) throw new Error('backRank must have 8 pieces');
    var isStandard = backRank.join('') === STANDARD_BACK_RANK.join('');
    var chess960 = opts.chess960 !== undefined ? !!opts.chess960 : !isStandard;
    if (chess960 && !validate960(backRank)) {
      throw new Error('Invalid Chess960 back rank: ' + backRank.join(''));
    }

    var board = new Array(64).fill(null);
    for (var f = 0; f < 8; f++) {
      board[makeSq(f, 0)] = backRank[f];
      board[makeSq(f, 1)] = 'P';
      board[makeSq(f, 6)] = 'p';
      board[makeSq(f, 7)] = backRank[f].toLowerCase();
    }
    var rookFiles = [];
    for (var i = 0; i < 8; i++) if (backRank[i] === 'R') rookFiles.push(i);
    var castling = { K: null, Q: null, k: null, q: null };
    if (rookFiles.length >= 2) {
      castling.Q = makeSq(rookFiles[0], 0);
      castling.K = makeSq(rookFiles[rookFiles.length - 1], 0);
      castling.q = makeSq(rookFiles[0], 7);
      castling.k = makeSq(rookFiles[rookFiles.length - 1], 7);
    }
    return {
      board: board,
      turn: 'w',
      castling: castling,
      ep: null,
      halfmove: 0,
      fullmove: 1,
      chess960: chess960
    };
  }

  // --------------------------------------------------------- attack test --

  var KNIGHT_OFFSETS = [[1,2],[2,1],[2,-1],[1,-2],[-1,-2],[-2,-1],[-2,1],[-1,2]];
  var KING_OFFSETS = [[1,0],[1,1],[0,1],[-1,1],[-1,0],[-1,-1],[0,-1],[1,-1]];
  var BISHOP_DIRS = [[1,1],[1,-1],[-1,1],[-1,-1]];
  var ROOK_DIRS = [[1,0],[-1,0],[0,1],[0,-1]];

  function isSquareAttacked(board, sq, byColor) {
    var f = fileOf(sq);
    var r = rankOf(sq);
    var i, nf, nr, piece;

    // Pawns: a white pawn attacks from one rank below the target.
    var pawn = byColor === 'w' ? 'P' : 'p';
    var pawnRank = byColor === 'w' ? r - 1 : r + 1;
    var pawnFiles = [f - 1, f + 1];
    for (i = 0; i < 2; i++) {
      if (onBoard(pawnFiles[i], pawnRank) &&
          board[makeSq(pawnFiles[i], pawnRank)] === pawn) return true;
    }
    // Knights.
    var knight = byColor === 'w' ? 'N' : 'n';
    for (i = 0; i < KNIGHT_OFFSETS.length; i++) {
      nf = f + KNIGHT_OFFSETS[i][0];
      nr = r + KNIGHT_OFFSETS[i][1];
      if (onBoard(nf, nr) && board[makeSq(nf, nr)] === knight) return true;
    }
    // King.
    var king = byColor === 'w' ? 'K' : 'k';
    for (i = 0; i < KING_OFFSETS.length; i++) {
      nf = f + KING_OFFSETS[i][0];
      nr = r + KING_OFFSETS[i][1];
      if (onBoard(nf, nr) && board[makeSq(nf, nr)] === king) return true;
    }
    // Sliders.
    var bishop = byColor === 'w' ? 'B' : 'b';
    var rook = byColor === 'w' ? 'R' : 'r';
    var queen = byColor === 'w' ? 'Q' : 'q';
    var dirSets = [
      { dirs: BISHOP_DIRS, pieces: [bishop, queen] },
      { dirs: ROOK_DIRS, pieces: [rook, queen] }
    ];
    for (var s = 0; s < dirSets.length; s++) {
      for (i = 0; i < dirSets[s].dirs.length; i++) {
        nf = f; nr = r;
        while (true) {
          nf += dirSets[s].dirs[i][0];
          nr += dirSets[s].dirs[i][1];
          if (!onBoard(nf, nr)) break;
          piece = board[makeSq(nf, nr)];
          if (piece) {
            if (piece === dirSets[s].pieces[0] || piece === dirSets[s].pieces[1]) {
              return true;
            }
            break;
          }
        }
      }
    }
    return false;
  }

  function isInCheck(state, color) {
    color = color || state.turn;
    var kingSq = findKing(state.board, color);
    if (kingSq === null) return false;
    return isSquareAttacked(state.board, kingSq, opposite(color));
  }

  // --------------------------------------------------------- move making --

  function makeMove(state, from, to, extra) {
    extra = extra || {};
    var captured = extra.captured !== undefined
      ? extra.captured
      : (state.board[to] || null);
    return {
      from: from,
      to: to,
      promotion: extra.promotion,
      castle: extra.castle,
      ep: !!extra.ep,
      capture: !!extra.ep || !!captured,
      piece: state.board[from],
      captured: captured || null
    };
  }

  function pseudoMoves(state, fromSq) {
    var board = state.board;
    var turn = state.turn;
    var moves = [];

    function addStepMoves(from, offsets) {
      var f = fileOf(from), r = rankOf(from);
      for (var i = 0; i < offsets.length; i++) {
        var nf = f + offsets[i][0], nr = r + offsets[i][1];
        if (!onBoard(nf, nr)) continue;
        var to = makeSq(nf, nr);
        var target = board[to];
        if (target && colorOf(target) === turn) continue;
        if (target && target.toUpperCase() === 'K') continue; // never capture a king
        moves.push(makeMove(state, from, to));
      }
    }
    function addSlideMoves(from, dirs) {
      var f = fileOf(from), r = rankOf(from);
      for (var i = 0; i < dirs.length; i++) {
        var nf = f, nr = r;
        while (true) {
          nf += dirs[i][0]; nr += dirs[i][1];
          if (!onBoard(nf, nr)) break;
          var to = makeSq(nf, nr);
          var target = board[to];
          if (!target) {
            moves.push(makeMove(state, from, to));
          } else {
            if (colorOf(target) !== turn && target.toUpperCase() !== 'K') {
              moves.push(makeMove(state, from, to));
            }
            break;
          }
        }
      }
    }
    function addPawnMove(from, to) {
      if (rankOf(to) === 0 || rankOf(to) === 7) {
        var promos = ['q', 'r', 'b', 'n'];
        for (var i = 0; i < promos.length; i++) {
          moves.push(makeMove(state, from, to, { promotion: promos[i] }));
        }
      } else {
        moves.push(makeMove(state, from, to));
      }
    }

    for (var from = 0; from < 64; from++) {
      if (fromSq !== undefined && fromSq !== null && from !== fromSq) continue;
      var piece = board[from];
      if (!piece || colorOf(piece) !== turn) continue;
      var type = piece.toUpperCase();
      var f = fileOf(from), r = rankOf(from);

      if (type === 'P') {
        var dir = turn === 'w' ? 1 : -1;
        var startRank = turn === 'w' ? 1 : 6;
        var oneRank = r + dir;
        if (onBoard(f, oneRank) && !board[makeSq(f, oneRank)]) {
          addPawnMove(from, makeSq(f, oneRank));
          var twoRank = r + 2 * dir;
          if (r === startRank && !board[makeSq(f, twoRank)]) {
            moves.push(makeMove(state, from, makeSq(f, twoRank)));
          }
        }
        var capFiles = [f - 1, f + 1];
        for (var ci = 0; ci < 2; ci++) {
          var cf = capFiles[ci];
          if (!onBoard(cf, oneRank)) continue;
          var toSq = makeSq(cf, oneRank);
          var target = board[toSq];
          if (target && colorOf(target) !== turn && target.toUpperCase() !== 'K') {
            addPawnMove(from, toSq);
          } else if (!target && state.ep === toSq) {
            // En passant: the captured pawn sits beside the mover.
            var capSq = makeSq(cf, r);
            var capPiece = board[capSq];
            if (capPiece && capPiece.toUpperCase() === 'P' &&
                colorOf(capPiece) !== turn) {
              moves.push(makeMove(state, from, toSq,
                { ep: true, captured: capPiece }));
            }
          }
        }
      } else if (type === 'N') {
        addStepMoves(from, KNIGHT_OFFSETS);
      } else if (type === 'B') {
        addSlideMoves(from, BISHOP_DIRS);
      } else if (type === 'R') {
        addSlideMoves(from, ROOK_DIRS);
      } else if (type === 'Q') {
        addSlideMoves(from, BISHOP_DIRS);
        addSlideMoves(from, ROOK_DIRS);
      } else if (type === 'K') {
        addStepMoves(from, KING_OFFSETS);
        addCastlingMoves(state, from, moves);
      }
    }
    return moves;
  }

  function addCastlingMoves(state, kingSq, moves) {
    var turn = state.turn;
    var homeRank = turn === 'w' ? 0 : 7;
    if (rankOf(kingSq) !== homeRank) return;
    var enemy = opposite(turn);
    var sides = turn === 'w'
      ? [{ key: 'K', kingFile: 6, rookFile: 5 }, { key: 'Q', kingFile: 2, rookFile: 3 }]
      : [{ key: 'k', kingFile: 6, rookFile: 5 }, { key: 'q', kingFile: 2, rookFile: 3 }];

    for (var i = 0; i < sides.length; i++) {
      var side = sides[i];
      var rookSq = state.castling[side.key];
      if (rookSq === null || rookSq === undefined) continue;
      var rookPiece = turn === 'w' ? 'R' : 'r';
      if (state.board[rookSq] !== rookPiece) continue;
      if (rankOf(rookSq) !== homeRank) continue;

      var kingFinal = makeSq(side.kingFile, homeRank);
      var rookFinal = makeSq(side.rookFile, homeRank);

      // Every square the king or rook starts on, passes over, or lands on
      // must be empty except for the king and rook themselves (960 rule).
      var occupied = {};
      var clear = true;
      function checkPath(fromSq, toSq) {
        var lo = Math.min(fileOf(fromSq), fileOf(toSq));
        var hi = Math.max(fileOf(fromSq), fileOf(toSq));
        for (var f = lo; f <= hi; f++) {
          var sq = makeSq(f, homeRank);
          if (sq === kingSq || sq === rookSq) continue;
          if (state.board[sq]) return false;
        }
        return true;
      }
      if (!checkPath(kingSq, kingFinal)) clear = false;
      if (clear && !checkPath(rookSq, rookFinal)) clear = false;
      if (!clear) continue;

      // King may not castle out of, through, or into check: every square on
      // the king's path (start and final included) must be unattacked.
      var kLo = Math.min(fileOf(kingSq), side.kingFile);
      var kHi = Math.max(fileOf(kingSq), side.kingFile);
      var safe = true;
      for (var kf = kLo; kf <= kHi; kf++) {
        if (isSquareAttacked(state.board, makeSq(kf, homeRank), enemy)) {
          safe = false;
          break;
        }
      }
      if (!safe) continue;

      moves.push(makeMove(state, kingSq, kingFinal,
        { castle: side.key, captured: null }));
    }
  }

  function legalMoves(state, fromSq) {
    var pseudo = pseudoMoves(state, fromSq);
    var legal = [];
    for (var i = 0; i < pseudo.length; i++) {
      var next = applyMove(state, pseudo[i]);
      // After the move it is the opponent's turn; our king must not be in
      // check. This one test covers pins, check evasion, and the en
      // passant pin edge case (both pawns leave the rank/file).
      if (!isInCheck(next, state.turn)) legal.push(pseudo[i]);
    }
    return legal;
  }

  function applyMove(state, move) {
    var board = state.board.slice();
    var piece = board[move.from];
    if (!piece) throw new Error('applyMove: no piece on ' + squareName(move.from));
    var turn = state.turn;
    var type = piece.toUpperCase();
    var castling = {
      K: state.castling.K, Q: state.castling.Q,
      k: state.castling.k, q: state.castling.q
    };

    // Infer castling for plain {from,to} moves: king jumping more than one
    // file, or king "capturing" its own castling rook (960 UCI style).
    var castle = move.castle;
    if (!castle && type === 'K') {
      var ownRook = turn === 'w' ? 'R' : 'r';
      var keys = turn === 'w' ? ['K', 'Q'] : ['k', 'q'];
      for (var ki = 0; ki < keys.length; ki++) {
        if (castling[keys[ki]] !== null && castling[keys[ki]] === move.to &&
            board[move.to] === ownRook) {
          castle = keys[ki];
        }
      }
      if (!castle && Math.abs(fileOf(move.to) - fileOf(move.from)) > 1 &&
          rankOf(move.to) === rankOf(move.from)) {
        castle = fileOf(move.to) > fileOf(move.from) ? keys[0] : keys[1];
      }
    }

    var isEpCapture = !!move.ep ||
      (type === 'P' && state.ep !== null && state.ep !== undefined &&
       move.to === state.ep && !board[move.to] &&
       fileOf(move.to) !== fileOf(move.from));
    var captured = isEpCapture
      ? board[makeSq(fileOf(move.to), rankOf(move.from))]
      : board[move.to];

    board[move.from] = null;

    if (castle) {
      var homeRank = turn === 'w' ? 0 : 7;
      var kingside = castle === 'K' || castle === 'k';
      var rookSq = castling[castle];
      var kingFinal = makeSq(kingside ? 6 : 2, homeRank);
      var rookFinal = makeSq(kingside ? 5 : 3, homeRank);
      if (rookSq !== null && rookSq !== undefined) board[rookSq] = null;
      board[kingFinal] = piece;
      board[rookFinal] = turn === 'w' ? 'R' : 'r';
      captured = null;
    } else {
      if (isEpCapture) {
        board[makeSq(fileOf(move.to), rankOf(move.from))] = null;
      }
      var placed = piece;
      if (type === 'P' && (rankOf(move.to) === 0 || rankOf(move.to) === 7)) {
        var promo = (move.promotion || 'q').toLowerCase();
        placed = turn === 'w' ? promo.toUpperCase() : promo;
      }
      board[move.to] = placed;
    }

    // Castling-rights updates.
    if (type === 'K') {
      if (turn === 'w') { castling.K = null; castling.Q = null; }
      else { castling.k = null; castling.q = null; }
    }
    var allKeys = ['K', 'Q', 'k', 'q'];
    for (var i = 0; i < allKeys.length; i++) {
      var key = allKeys[i];
      if (castling[key] === null) continue;
      if (move.from === castling[key] && type === 'R') castling[key] = null;
      // Rook captured on its castling square (not an en passant capture,
      // and not our own rook during castling).
      if (!castle && !isEpCapture && move.to === castling[key] &&
          captured && captured.toUpperCase() === 'R') {
        castling[key] = null;
      }
    }

    // New en passant target on a double pawn push.
    var ep = null;
    if (type === 'P' && Math.abs(rankOf(move.to) - rankOf(move.from)) === 2) {
      ep = makeSq(fileOf(move.from),
                  (rankOf(move.from) + rankOf(move.to)) / 2);
    }

    return {
      board: board,
      turn: opposite(turn),
      castling: castling,
      ep: ep,
      halfmove: (type === 'P' || captured) ? 0 : state.halfmove + 1,
      fullmove: turn === 'b' ? state.fullmove + 1 : state.fullmove,
      chess960: !!state.chess960
    };
  }

  function findMove(state, from, to, promotion) {
    var moves = legalMoves(state, from);
    var matches = [];
    var i, m;
    for (i = 0; i < moves.length; i++) {
      m = moves[i];
      if (m.to === to) matches.push(m);
    }
    if (!matches.length) {
      // 960 UCI style: king "captures" its own rook to castle.
      for (i = 0; i < moves.length; i++) {
        m = moves[i];
        if (m.castle && state.castling[m.castle] === to) return m;
      }
      return null;
    }
    if (promotion) {
      var want = String(promotion).toLowerCase();
      for (i = 0; i < matches.length; i++) {
        if (matches[i].promotion === want) return matches[i];
      }
      return null;
    }
    // Prefer castling when a plain king step lands on the same square
    // (possible in 960), then queen promotion as the default promotion.
    for (i = 0; i < matches.length; i++) if (matches[i].castle) return matches[i];
    for (i = 0; i < matches.length; i++) {
      if (matches[i].promotion === 'q') return matches[i];
    }
    return matches[0];
  }

  // ----------------------------------------------------------------- SAN --

  function moveToSAN(state, move) {
    // Resolve to the full legal move so castle/ep/promotion flags are set.
    var legal = legalMoves(state, move.from);
    var resolved = null;
    for (var i = 0; i < legal.length; i++) {
      var m = legal[i];
      if (m.to !== move.to) continue;
      if (move.castle && m.castle !== move.castle) continue;
      if (move.promotion && m.promotion !== move.promotion) continue;
      if (!move.castle && m.castle &&
          Math.abs(fileOf(move.to) - fileOf(move.from)) <= 1 &&
          legal.some(function (x) { return x.to === move.to && !x.castle; })) {
        continue; // plain king step, not the castle, was asked for
      }
      resolved = m;
      break;
    }
    if (!resolved) {
      throw new Error('moveToSAN: illegal move ' +
        squareName(move.from) + '-' + squareName(move.to));
    }
    move = resolved;

    var san;
    if (move.castle) {
      san = (move.castle === 'K' || move.castle === 'k') ? 'O-O' : 'O-O-O';
    } else {
      var type = move.piece.toUpperCase();
      if (type === 'P') {
        san = move.capture
          ? 'abcdefgh'.charAt(fileOf(move.from)) + 'x' + squareName(move.to)
          : squareName(move.to);
        if (move.promotion) san += '=' + move.promotion.toUpperCase();
      } else {
        // Disambiguation against other same-type pieces that can also
        // legally reach the destination.
        var others = legalMoves(state).filter(function (m) {
          return m.from !== move.from && m.to === move.to &&
                 m.piece.toUpperCase() === type && !m.castle;
        });
        var disamb = '';
        if (others.length) {
          var sameFile = others.some(function (m) {
            return fileOf(m.from) === fileOf(move.from);
          });
          var sameRank = others.some(function (m) {
            return rankOf(m.from) === rankOf(move.from);
          });
          if (!sameFile) {
            disamb = 'abcdefgh'.charAt(fileOf(move.from));
          } else if (!sameRank) {
            disamb = String(rankOf(move.from) + 1);
          } else {
            disamb = squareName(move.from);
          }
        }
        san = type + disamb + (move.capture ? 'x' : '') + squareName(move.to);
      }
    }

    var next = applyMove(state, move);
    if (isInCheck(next, next.turn)) {
      san += legalMoves(next).length === 0 ? '#' : '+';
    }
    return san;
  }

  // -------------------------------------------------------------- status --

  function insufficientMaterial(board) {
    var minors = [];
    for (var sq = 0; sq < 64; sq++) {
      var piece = board[sq];
      if (!piece) continue;
      var type = piece.toUpperCase();
      if (type === 'K') continue;
      if (type === 'B' || type === 'N') {
        minors.push({ type: type, sq: sq });
      } else {
        return false; // pawn, rook, or queen can always mate
      }
    }
    if (minors.length === 0) return true;              // K vs K
    if (minors.length === 1) return true;              // K+minor vs K
    // Only bishops, all on the same color (covers K+B vs K+B same color).
    var allBishops = minors.every(function (m) { return m.type === 'B'; });
    if (allBishops) {
      var color = (fileOf(minors[0].sq) + rankOf(minors[0].sq)) % 2;
      return minors.every(function (m) {
        return (fileOf(m.sq) + rankOf(m.sq)) % 2 === color;
      });
    }
    return false;
  }

  function gameStatus(state) {
    var moves = legalMoves(state);
    var check = isInCheck(state, state.turn);
    var status = {
      over: false,
      check: check,
      checkmate: false,
      stalemate: false,
      draw: false,
      result: null,
      reason: null
    };
    if (moves.length === 0) {
      status.over = true;
      if (check) {
        status.checkmate = true;
        status.result = state.turn === 'w' ? '0-1' : '1-0';
        status.reason = 'checkmate';
      } else {
        status.stalemate = true;
        status.draw = true;
        status.result = '1/2-1/2';
        status.reason = 'stalemate';
      }
      return status;
    }
    if (insufficientMaterial(state.board)) {
      status.over = true;
      status.draw = true;
      status.result = '1/2-1/2';
      status.reason = 'insufficient material';
      return status;
    }
    if (state.halfmove >= 100) {
      status.over = true;
      status.draw = true;
      status.result = '1/2-1/2';
      status.reason = 'fifty-move rule';
      return status;
    }
    return status;
  }

  function perft(state, depth) {
    if (depth === 0) return 1;
    var moves = legalMoves(state);
    if (depth === 1) return moves.length;
    var nodes = 0;
    for (var i = 0; i < moves.length; i++) {
      nodes += perft(applyMove(state, moves[i]), depth - 1);
    }
    return nodes;
  }

  return {
    START_FEN: START_FEN,
    parseFEN: parseFEN,
    toFEN: toFEN,
    initialState: initialState,
    random960BackRank: random960BackRank,
    validate960: validate960,
    legalMoves: legalMoves,
    applyMove: applyMove,
    findMove: findMove,
    moveToSAN: moveToSAN,
    gameStatus: gameStatus,
    perft: perft,
    squareName: squareName,
    parseSquare: parseSquare,
    // Extras (handy for UI): not part of the required spec.
    isInCheck: isInCheck,
    isSquareAttacked: isSquareAttacked
  };
});
