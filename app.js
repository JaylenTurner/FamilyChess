/* ============================================================
   Family Chess Club — app.js
   Vanilla JS, no build step, no frameworks.

   Pieces of the puzzle:
   - config.js  -> window.CHESS_SERVER_URL
   - chess.js   -> window.ChessEngine (rules: moves, check, mate)
   - puzzles.js -> window.PUZZLES (mate-in-1 / mate-in-2 puzzles)
   - app.js     -> everything on screen (this file)

   Sections:
     1. Small helpers + app state
     2. Talking to the chess engine
     3. The board (shared by every mode) + tap-to-move + confirm
     4. Home screen, options screens, How to Play
     5. Playing online (create / join / lobby / games / spectating)
     6. Playing on this device (vs computer, pass & play) + the computer brain
     7. Puzzle Rush
     8. Start-up
   ============================================================ */
(function () {
  'use strict';

  /* ----------------------------------------------------------
     1. Small helpers + app state
     ---------------------------------------------------------- */

  var appEl = document.getElementById('app');
  var toastEl = document.getElementById('toast');
  var modalRoot = document.getElementById('modal-root');
  var overlayRoot = document.getElementById('overlay-root');

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  // Escape text that came from a person (names, server messages) before
  // putting it into HTML, so nobody can sneak markup into the page.
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function store(key, value) {
    try {
      if (value === undefined) return window.localStorage.getItem(key);
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
    } catch (e) { /* private mode etc. — the club still works */ }
    return null;
  }

  // Board colour themes (2026-12-14). The actual square colours live in
  // style.css under html[data-board-theme="..."]; this just remembers the
  // choice on this device and applies it everywhere (games, replay, puzzles).
  var BOARD_THEMES = [
    { id: 'green',  name: 'Green',  note: 'the classic club board', light: '#eeeed2', dark: '#769656' },
    { id: 'brown',  name: 'Brown',  note: 'warm wooden board',      light: '#f0d9b5', dark: '#b58863' },
    { id: 'purple', name: 'Purple', note: 'royal purple board',     light: '#ece5f5', dark: '#8b6cc9' },
    { id: 'blue',   name: 'Blue',   note: 'calm blue board',        light: '#dbe7f3', dark: '#5b84b8' }
  ];
  function applyBoardTheme(id) {
    var known = BOARD_THEMES.some(function (t) { return t.id === id; });
    if (!known) id = 'green';
    document.documentElement.setAttribute('data-board-theme', id);
    return id;
  }

  var toastTimer = null;
  function toast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 4200);
  }

  // Friendly yes/no dialog. onYes runs only if they tap the yes button.
  function confirmDialog(title, body, yesLabel, onYes) {
    modalRoot.innerHTML =
      '<div class="modal-backdrop"><div class="modal" role="dialog" aria-modal="true" aria-label="' + esc(title) + '">' +
      '<h2>' + esc(title) + '</h2><p>' + esc(body) + '</p>' +
      '<div class="btn-row">' +
      '<button type="button" class="big-btn btn-secondary" id="modal-no">Not yet</button>' +
      '<button type="button" class="big-btn btn-danger" id="modal-yes">' + esc(yesLabel) + '</button>' +
      '</div></div></div>';
    var no = $('#modal-no'), yes = $('#modal-yes');
    function close() { modalRoot.innerHTML = ''; }
    if (no) { no.addEventListener('click', close); no.focus(); }
    if (yes) yes.addEventListener('click', function () { close(); onYes(); });
  }

  function showOverlay(html) { overlayRoot.innerHTML = '<div class="overlay">' + html + '</div>'; }
  function hideOverlay() { overlayRoot.innerHTML = ''; }

  function formatClock(ms) {
    if (ms == null || !isFinite(ms)) return '--:--';
    ms = Math.max(0, ms);
    var totalSec = Math.ceil(ms / 1000);
    var m = Math.floor(totalSec / 60);
    var s = totalSec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function shuffle(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  // Which server do we talk to?
  //  1. ?server=... in the link wins (handy for testing)
  //  2. page opened on localhost -> local test server
  //  3. otherwise the real clubhouse from config.js
  function serverUrl() {
    try {
      var q = new URLSearchParams(window.location.search).get('server');
      if (q) return q;
    } catch (e) { /* older browser: fall through */ }
    var host = window.location.hostname;
    if (host === 'localhost' || host === '127.0.0.1') return 'ws://localhost:10000';
    return window.CHESS_SERVER_URL || 'wss://family-chess-server.onrender.com';
  }

  var MODE_INFO = {
    duel:        { icon: '♞', name: 'Play a Friend',       desc: 'One game against one person. Make a room, family taps Join.' },
    koth:        { icon: '♜', name: 'King of the Hill',    desc: 'Winner stays on. Everyone else lines up for their turn.' },
    tournament:  { icon: '♛', name: 'Tournament',          desc: '4 players. Two semi-finals, then a final for the crown.' },
    roundrobin:  { icon: '♝', name: 'Round Robin League',  desc: 'Everybody plays everybody. Most points wins the league.' },
    computer:    { icon: '♟', name: 'Play the Computer',   desc: 'Practice on your own, easy to hard.' },
    pass:        { icon: '♙', name: 'Pass & Play',         desc: 'Two people, one phone or tablet. Take turns.' },
    puzzle:      { icon: '♔', name: 'Puzzle Rush',         desc: 'Find checkmate, fast. How many can you solve in 3 minutes?' },
    howto:       { icon: '?', name: 'How to Play',         desc: 'New to chess? Start here. Plain words, no jargon.' }
  };

  var S = {
    screen: 'home',            // home | options | howto | online | local | puzzle | puzzle-done
    name: store('fc-name') || '',
    showCoords: store('fc-coords') !== 'off',
    turnAlert: store('fc-turn-alert') !== 'off',
    boardTheme: store('fc-board-theme') || 'green', // green | brown | purple | blue
    profileTab: 'record',        // record | settings (My Profile tabs)
    options: {
      mode: 'duel',
      timerSec: 600,           // 300 = 5 min, 600 = 10 min, 0 = no timer
      color: 'random',         // duel + computer: white | black | random
      chess960: false,
      handicap: 'none',        // none | hostLess | guestLess
      difficulty: 'easy',      // computer: easy | medium | hard
      passWhite: '',
      passBlack: '',
      flipPass: true
    },
    online: {
      ws: null,
      wantConnected: false,    // true while we should keep (re)connecting
      joined: false,           // have we ever joined this room?
      pending: null,           // first message to send when the socket opens
      code: null,
      playerId: null,
      token: null,
      state: null,             // latest room state from the server
      clockOffsetMs: 0,        // server time minus our time
      connectDeadline: 0,      // give up on first connect after this
      reconnectDelayMs: 1000,
      reconnectTimer: null,
      wakeTimer: null,
      awaitingJoin: false,     // sent create/join/rejoin, waiting for 'joined'
      connectFailedShown: false,
      opponentAwaySince: null, // when our opponent dropped (for Claim win)
      spectateGameId: null,
      lastGameKey: null        // gameId+fen we last drew (to reset taps)
    },
    rooms: { list: null, error: false, timer: null }, // home-screen rooms lobby
    local: null,               // vs-computer / pass-&-play game
    puzzle: null,              // puzzle rush run
    orientationOverride: null  // 'w' | 'b' when the player flips the board by hand
  };

  /* ----------------------------------------------------------
     2. Talking to the chess engine (window.ChessEngine)
     Squares: 0 = a1 ... 63 = h8. Pieces: 'P'..'K' white, 'p'..'k' black.
     ---------------------------------------------------------- */

  var E = window.ChessEngine || null;

  var GLYPHS = {
    K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙',
    k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟'
  };

  // Staunton piece artwork (Cburnett, Wikimedia Commons, CC BY-SA 3.0).
  function pieceImg(piece, cls) {
    var kind = piece.toLowerCase();
    var color = piece === piece.toUpperCase() ? 'l' : 'd';
    return '<img class="piece-img ' + (cls || '') + '" src="pieces/Chess_' + kind + color +
      't45.svg" alt="" aria-hidden="true" draggable="false">';
  }
  var PIECE_NAMES = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };
  var PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

  function pieceColor(piece) {
    if (!piece) return null;
    return piece === piece.toUpperCase() ? 'w' : 'b';
  }
  function colorWord(c) { return c === 'w' ? 'White' : 'Black'; }

  function squareName(sq) {
    if (E && E.squareName) {
      try { return E.squareName(sq); } catch (e) { /* fall through */ }
    }
    return 'abcdefgh'[sq % 8] + (Math.floor(sq / 8) + 1);
  }

  function parseFEN(fen) {
    if (!E || !fen) return null;
    try { return E.parseFEN(fen); } catch (e) { return null; }
  }

  function freshState(chess960) {
    if (!E) return null;
    try {
      if (E.initialState) return E.initialState({ chess960: !!chess960 });
    } catch (e) { /* fall through to FEN */ }
    return parseFEN('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  }

  // All legal moves for the side to move, or just from one square.
  function legalMoves(state, fromSq) {
    if (!E || !state) return [];
    try {
      var moves = (fromSq == null) ? E.legalMoves(state) : E.legalMoves(state, fromSq);
      if (!moves) return [];
      if (fromSq != null) moves = moves.filter(function (m) { return m.from === fromSq; });
      return moves;
    } catch (e) { return []; }
  }

  function applyMove(state, move) {
    try { return E.applyMove(state, move); } catch (e) { return state; }
  }

  function moveSAN(state, move) {
    try { return E.moveToSAN(state, move); } catch (e) {
      return squareName(move.from) + '-' + squareName(move.to);
    }
  }

  function gameStatus(state) {
    var fallback = { over: false, check: false, checkmate: false, stalemate: false, draw: false, result: null, reason: null };
    if (!E || !state) return fallback;
    try { return E.gameStatus(state) || fallback; } catch (e) { return fallback; }
  }

  function findKing(state, color) {
    var target = color === 'w' ? 'K' : 'k';
    for (var i = 0; i < 64; i++) if (state.board[i] === target) return i;
    return -1;
  }

  // Pieces each side has captured, worked out from what is missing.
  // Returns { byWhite: ['p','n',...], byBlack: [...], diff: points white is ahead }
  function capturedInfo(state) {
    var start = { p: 8, n: 2, b: 2, r: 2, q: 1 };
    var onBoard = { w: {}, b: {} };
    var i, piece, c, kind;
    for (i = 0; i < 64; i++) {
      piece = state.board[i];
      if (!piece) continue;
      c = pieceColor(piece);
      kind = piece.toLowerCase();
      onBoard[c][kind] = (onBoard[c][kind] || 0) + 1;
    }
    function missing(color) {
      var out = [];
      ['q', 'r', 'b', 'n', 'p'].forEach(function (k) {
        var gone = start[k] - (onBoard[color][k] || 0);
        for (var n = 0; n < gone; n++) out.push(k);
      });
      return out;
    }
    var byWhite = missing('b'); // black pieces that are gone = white captured them
    var byBlack = missing('w');
    function total(list) {
      return list.reduce(function (sum, k) { return sum + PIECE_VALUES[k]; }, 0);
    }
    return { byWhite: byWhite, byBlack: byBlack, diff: total(byWhite) - total(byBlack) };
  }

  function capturedRowHTML(capturedKinds, capturedColor, diffForThisRow) {
    var glyphs = capturedKinds.map(function (k) {
      var piece = capturedColor === 'w' ? k.toUpperCase() : k;
      return '<span class="cap-' + (capturedColor === 'w' ? 'white' : 'black') + '">' + pieceImg(piece, 'cap-img') + '</span>';
    }).join('');
    var diff = diffForThisRow > 0 ? '<span class="material-diff">+' + diffForThisRow + '</span>' : '';
    return '<div class="captured-row" aria-hidden="true">' + (glyphs || '&nbsp;') + diff + '</div>';
  }

  function moveListHTML(sans) {
    if (!sans || !sans.length) {
      return '<p class="muted">No moves yet. White goes first.</p>';
    }
    var rows = '';
    for (var i = 0; i < sans.length; i += 2) {
      rows += '<tr><td class="move-num">' + (i / 2 + 1) + '.</td><td>' + esc(sans[i]) +
        '</td><td>' + esc(sans[i + 1] || '') + '</td></tr>';
    }
    return '<div class="move-list" id="move-list"><table>' + rows + '</table></div>';
  }
  function scrollMoveList() {
    var el = $('#move-list');
    if (el) el.scrollTop = el.scrollHeight;
  }

  /* ----------------------------------------------------------
     3. The board — shared by every mode.
     Tap your piece -> dots show where it can go.
     Tap a dotted square -> PREVIEW: the piece moves on screen,
     but nothing counts until you tap the big Confirm button.
     ---------------------------------------------------------- */

  var boardUI = {
    slot: null,          // element the board lives in
    confirmSlot: null,   // element under the board for Confirm / Cancel
    historySlot: null,   // element under your name/time/captured (history bar)
    current: null,       // options from the latest mountBoard() call
    selected: null,      // square tapped first
    preview: null,       // { from, to, move, choices, stateAfter, san }
    contextKey: null,    // changes when the position changes
    gameKey: null        // same game across positions (selection survives)
  };

  function clearBoardTaps() {
    boardUI.selected = null;
    boardUI.preview = null;
  }

  /* Step through previous moves in a live game (Jaylen, 2026-12-25).
     opts.history = { key, sans, startFen } turns this on. idx null =
     live; a number = viewing the position after that many moves.
     Browsing never moves pieces, and a new move arriving while
     browsing leaves the viewed position where it is. */
  var historyBrowse = {
    key: null, idx: null, sans: [], states: [], lastMoves: [],
    matched: 0, truncated: false, startFen: undefined
  };

  function isBrowsingHistory() {
    var opts = boardUI.current;
    return !!(opts && opts.history && historyBrowse.idx != null &&
      historyBrowse.idx < historyBrowse.sans.length);
  }

  // The position the board is showing right now (history or live).
  function boardState() {
    var opts = boardUI.current;
    if (!opts) return null;
    if (isBrowsingHistory()) {
      return historyBrowse.states[historyBrowse.idx] || opts.state;
    }
    return opts.state;
  }

  function syncHistory(opts) {
    if (!opts.history) {
      historyBrowse.key = null;
      historyBrowse.idx = null;
      return;
    }
    var h = opts.history;
    var sans = h.sans || [];
    if (historyBrowse.key !== h.key || historyBrowse.startFen !== (h.startFen || null)) {
      historyBrowse.key = h.key;
      historyBrowse.startFen = h.startFen || null;
      historyBrowse.idx = null;
      historyBrowse.sans = [];
      historyBrowse.states = [];
      historyBrowse.lastMoves = [];
      historyBrowse.matched = 0;
      historyBrowse.truncated = false;
    }
    // Rebuild only if the move list is not a simple extension of the
    // cached one (new game / rematch under the same key, truncation).
    var cached = historyBrowse.sans;
    var extendsCache = sans.length >= cached.length &&
      cached.every(function (san, i) { return sans[i] === san; });
    if (!extendsCache) {
      historyBrowse.sans = [];
      historyBrowse.states = [];
      historyBrowse.lastMoves = [];
      historyBrowse.matched = 0;
      historyBrowse.truncated = false;
      if (historyBrowse.idx != null && historyBrowse.idx > sans.length) {
        historyBrowse.idx = null;
      }
    }
    if (!historyBrowse.states.length) {
      var start = (h.startFen && parseFEN(h.startFen)) || freshState(false);
      historyBrowse.states = [start];
      historyBrowse.lastMoves = [null];
    }
    // Extend the cache with any moves not yet rebuilt. Matching is
    // the same SAN-against-legal-moves approach as openReplay; an
    // unmatchable move stops the rebuild at the last good position.
    for (var i = historyBrowse.matched; i < sans.length; i++) {
      if (historyBrowse.truncated) break;
      var cur = historyBrowse.states[historyBrowse.states.length - 1];
      var match = null;
      legalMoves(cur).forEach(function (m) {
        if (!match && normSAN(moveSAN(cur, m)) === normSAN(sans[i])) match = m;
      });
      if (!match) { historyBrowse.truncated = true; break; }
      historyBrowse.states.push(applyMove(cur, match));
      historyBrowse.lastMoves.push({ from: match.from, to: match.to });
      historyBrowse.matched++;
    }
    historyBrowse.sans = sans.slice();
    if (historyBrowse.idx != null && historyBrowse.idx >= sans.length) {
      historyBrowse.idx = null; // stepped forward to the end = live
    }
    if (historyBrowse.idx != null && historyBrowse.idx > historyBrowse.matched) {
      historyBrowse.idx = historyBrowse.matched;
    }
  }

  function setHistoryIdx(idx) {
    if (!boardUI.current || !boardUI.current.history) return;
    if (boardUI.preview || dragState.active) return;
    var total = historyBrowse.sans.length;
    if (idx == null || idx >= total) historyBrowse.idx = null;
    // Never browse past the last position we could rebuild.
    else historyBrowse.idx = Math.max(0, Math.min(idx, historyBrowse.matched));
    if (isBrowsingHistory()) boardUI.selected = null;
    refreshBoard();
  }

  function stepHistory(delta) {
    var total = historyBrowse.sans.length;
    var cur = historyBrowse.idx == null ? total : historyBrowse.idx;
    // At the last rebuildable position of a truncated list, Next
    // returns to live instead of sticking.
    if (delta > 0 && historyBrowse.idx != null &&
        cur >= historyBrowse.matched && cur < total) {
      setHistoryIdx(null);
      return;
    }
    setHistoryIdx(cur + delta);
  }

  function historyBarHTML() {
    var opts = boardUI.current;
    if (!opts || !opts.history) return '';
    var total = historyBrowse.sans.length;
    var idx = historyBrowse.idx == null ? total : historyBrowse.idx;
    var browsing = isBrowsingHistory();
    var label;
    if (!total) label = 'No moves yet';
    else if (!browsing) label = '● Live · ' + total + (total === 1 ? ' move' : ' moves');
    else if (idx === 0) label = 'Starting position (0 of ' + total + ')';
    else {
      label = 'Move ' + Math.ceil(idx / 2) +
        (idx % 2 === 1 ? ' — White: ' : ' — Black: ') +
        historyBrowse.sans[idx - 1] + ' (' + idx + ' of ' + total + ')';
    }
    var locked = boardUI.preview || dragState.active;
    function btn(act, text, disabled, aria) {
      return '<button type="button" class="hist-btn" data-hist="' + act + '"' +
        (disabled || locked ? ' disabled' : '') +
        ' aria-label="' + aria + '">' + text + '</button>';
    }
    return '<div class="history-bar' + (browsing ? ' browsing' : '') + '">' +
      btn('start', '⏮ Start', idx === 0, 'Back to the starting position') +
      btn('prev', '◀ Prev', idx === 0, 'Previous move') +
      '<span class="history-label" role="status">' + esc(label) + '</span>' +
      btn('next', 'Next ▶', !browsing, 'Next move') +
      btn('live', '● Live', !browsing, 'Back to the live position') +
      '</div>';
  }

  function bindHistoryBar(slot) {
    $$('.hist-btn', slot).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var act = btn.dataset.hist;
        if (act === 'start') setHistoryIdx(0);
        else if (act === 'prev') stepHistory(-1);
        else if (act === 'next') stepHistory(1);
        else if (act === 'live') setHistoryIdx(null);
      });
    });
  }

  // opts: { state, orientation:'w'|'b', movable:'w'|'b'|'both'|null,
  //         lastMove:{from,to}|null, hintSq, contextKey, gameKey,
  //         history:{key,sans,startFen}|null, onConfirm(move) }
  function mountBoard(slot, confirmSlot, opts) {
    boardUI.slot = slot;
    boardUI.confirmSlot = confirmSlot;
    boardUI.historySlot = opts.historySlot || null;
    boardUI.current = opts;
    syncHistory(opts);
    var gameKey = opts.gameKey || opts.contextKey;
    if (gameKey !== boardUI.gameKey) {
      // A different game/board: no selection or held drag carries over.
      boardUI.gameKey = gameKey;
      boardUI.contextKey = opts.contextKey;
      clearBoardTaps();
      if (dragState.active) { endDragCleanup(); dragState.dragging = false; }
    } else if (opts.contextKey !== boardUI.contextKey) {
      // Same game, new position (opponent/computer just moved).
      // Preview never survives, but a selected or held piece does —
      // Jaylen, 2026-12-25: pick a piece up on their turn, drop it
      // when yours starts. It only survives if that square still
      // holds a piece you may move/premove with.
      boardUI.contextKey = opts.contextKey;
      boardUI.preview = null;
      if (isBrowsingHistory()) {
        boardUI.selected = null;
      } else if (boardUI.selected != null && !draggableSq(boardUI.selected)) {
        boardUI.selected = null;
      }
      if (dragState.active && !draggableSq(dragState.fromSq)) {
        // The held piece was captured / is no longer ours: let go.
        endDragCleanup();
        dragState.dragging = false;
        boardUI.selected = null;
      }
    }
    drawBoard();
    drawConfirmBar();
  }

  function refreshBoard() {
    if (boardUI.slot && boardUI.current) {
      drawBoard();
      drawConfirmBar();
    }
  }

  function drawBoard() {
    var opts = boardUI.current;
    if (!opts || !boardUI.slot) return;
    var state = boardUI.preview ? boardUI.preview.stateAfter : opts.state;
    if (!state) {
      boardUI.slot.innerHTML = '<div class="banner bad">Sorry — the board could not load. Please refresh the page.</div>';
      return;
    }
    var orientation = opts.orientation || 'w';
    var browsing = isBrowsingHistory();
    if (browsing && !boardUI.preview) state = boardState();
    var legalDests = {};
    if (boardUI.selected != null && !boardUI.preview && !browsing) {
      var destState = opts.state;
      if (!canMoveNow() && opts.premoveColor) {
        // Premove: show where the piece could go if it were our turn.
        destState = Object.assign({}, opts.state,
          { turn: opts.premoveColor, ep: null });
      }
      legalMoves(destState, boardUI.selected).forEach(function (m) {
        var target = opts.state.board[m.to];
        var isCapture = m.capture || m.ep ||
          (target && pieceColor(target) !== opts.state.turn);
        legalDests[m.to] = isCapture ? 'capture' : 'move';
      });
    }
    var status = gameStatus(state);
    var checkSq = status.check ? findKing(state, state.turn) : -1;

    var board = document.createElement('div');
    board.className = 'board' +
      (opts.yourTurn && !browsing ? ' your-turn-glow' : '') +
      (browsing ? ' browsing-history' : '');
    var shownLastMove = browsing
      ? historyBrowse.lastMoves[historyBrowse.idx] : opts.lastMove;
    board.id = 'the-board';
    board.setAttribute('role', 'grid');
    board.setAttribute('aria-label', 'Chess board');

    // Walk the squares in display order (top-left first for whoever is viewing).
    var ranks = orientation === 'w' ? [7,6,5,4,3,2,1,0] : [0,1,2,3,4,5,6,7];
    var files = orientation === 'w' ? [0,1,2,3,4,5,6,7] : [7,6,5,4,3,2,1,0];

    ranks.forEach(function (rank, rowIdx) {
      files.forEach(function (file, colIdx) {
        var sq = rank * 8 + file;
        var piece = state.board[sq];
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'square ' + (((file + rank) % 2 === 0) ? 'dark' : 'light');
        btn.dataset.sq = sq;

        var label = squareName(sq);
        if (piece) {
          label += ', ' + (pieceColor(piece) === 'w' ? 'white ' : 'black ') +
            PIECE_NAMES[piece.toLowerCase()];
        } else {
          label += ', empty';
        }
        if (legalDests[sq]) label += ', you can move here';
        btn.setAttribute('aria-label', label);

        if (boardUI.selected === sq && !browsing) btn.classList.add('selected');
        if (shownLastMove && (shownLastMove.from === sq || shownLastMove.to === sq)) {
          btn.classList.add('last-move');
        }
        // A drag held across a re-render keeps its origin faded and
        // its hover square outlined on the freshly drawn board.
        if (dragState.dragging && dragState.fromSq === sq) {
          btn.classList.add('drag-origin');
        }
        if (dragState.dragging && dragState.overSq === sq) {
          btn.classList.add('drag-over');
        }
        if (!browsing && opts.premove && (opts.premove.from === sq || opts.premove.to === sq)) {
          btn.classList.add('premove-sq');
        }
        if (boardUI.preview && boardUI.preview.from === sq) btn.classList.add('preview-from');
        if (boardUI.preview && boardUI.preview.to === sq) btn.classList.add('preview-to');
        if (sq === checkSq) btn.classList.add('check');
        if (opts.hintSq === sq && !boardUI.preview) btn.classList.add('hint-sq');

        var inner = '';
        if (piece) {
          inner += '<span class="piece ' + (pieceColor(piece) === 'w' ? 'white' : 'black') +
            '" aria-hidden="true">' + pieceImg(piece, 'board-img') + '</span>';
        }
        if (legalDests[sq] === 'move') inner += '<span class="dot" aria-hidden="true"></span>';
        if (legalDests[sq] === 'capture') inner += '<span class="capture-ring" aria-hidden="true"></span>';
        if (S.showCoords) {
          if (colIdx === 0) inner += '<span class="coord coord-rank" aria-hidden="true">' + (rank + 1) + '</span>';
          if (rowIdx === 7) inner += '<span class="coord coord-file" aria-hidden="true">' + 'abcdefgh'[file] + '</span>';
        }
        btn.innerHTML = inner;
        btn.addEventListener('click', function () {
          // A pointer gesture already handled this tap/drag (see below);
          // keyboard clicks have no pointer gesture and pass through.
          if (dragState.suppressClickUntil > Date.now()) return;
          onSquareTap(sq);
        });
        btn.addEventListener('pointerdown', function (e) { onSquarePointerDown(e, sq); });
        board.appendChild(btn);
      });
    });

    boardUI.slot.innerHTML = '';
    boardUI.slot.appendChild(board);
  }

  function canMoveNow() {
    var opts = boardUI.current;
    if (!opts || !opts.state || !opts.movable) return false;
    if (isBrowsingHistory()) return false;
    if (opts.movable === 'both') return true;
    return opts.movable === opts.state.turn;
  }

  function onSquareTap(sq) {
    var opts = boardUI.current;
    if (!opts || boardUI.preview) return; // preview waits for Confirm / Cancel
    if (isBrowsingHistory()) return; // viewing history: Live to play
    if (!canMoveNow()) {
      // Opponent's turn: plan with your pieces; dropping/tapping a
      // destination queues a premove.
      if (!opts.premoveColor) return;
      var pPiece = opts.state.board[sq];
      var pOwn = pPiece && pieceColor(pPiece) === opts.premoveColor;
      if (boardUI.selected != null && sq !== boardUI.selected) {
        var flipped = Object.assign({}, opts.state,
          { turn: opts.premoveColor, ep: null });
        var dests = legalMoves(flipped, boardUI.selected)
          .filter(function (m) { return m.to === sq; });
        if (dests.length) {
          var fromSq = boardUI.selected;
          boardUI.selected = null;
          if (opts.onPremove) opts.onPremove(fromSq, sq);
          return;
        }
      }
      boardUI.selected = pOwn && boardUI.selected !== sq ? sq : null;
      refreshBoard();
      return;
    }
    var state = opts.state;
    var piece = state.board[sq];
    var isOwn = piece && pieceColor(piece) === state.turn;

    if (boardUI.selected != null) {
      var destMoves = legalMoves(state, boardUI.selected).filter(function (m) { return m.to === sq; });
      if (destMoves.length) {
        startPreview(destMoves);
        return;
      }
      if (isOwn) {
        boardUI.selected = sq;
        refreshBoard();
        return;
      }
      boardUI.selected = null;
      refreshBoard();
      return;
    }
    if (isOwn) {
      boardUI.selected = sq;
      refreshBoard();
    }
  }

  /* Drag-to-move (Jaylen, 2026-12-25 — "both ways would be great, esp
     with low time"): press a piece and drag it to its square, or keep
     tapping piece-then-square. Both end in onSquareTap(), so preview /
     Confirm / instant-move-on-low-time / premove all behave the same. */
  var dragState = {
    active: false, dragging: false, fromSq: null, startX: 0, startY: 0,
    ghost: null, overSq: null, suppressClickUntil: 0
  };

  function draggableSq(sq) {
    var opts = boardUI.current;
    if (!opts || boardUI.preview || !opts.state) return false;
    if (isBrowsingHistory()) return false;
    var piece = opts.state.board[sq];
    if (!piece) return false;
    if (canMoveNow()) return pieceColor(piece) === opts.state.turn;
    return !!(opts.premoveColor && pieceColor(piece) === opts.premoveColor);
  }

  function squareEl(sq) {
    return boardUI.slot
      ? boardUI.slot.querySelector('.square[data-sq="' + sq + '"]') : null;
  }

  // Legal destinations for a square, mirroring drawBoard's dot logic
  // (including premove, where the piece moves as if it were our turn).
  function legalDestMap(sq) {
    var opts = boardUI.current;
    var dests = {};
    if (!opts || !opts.state) return dests;
    var destState = opts.state;
    if (!canMoveNow() && opts.premoveColor) {
      destState = Object.assign({}, opts.state,
        { turn: opts.premoveColor, ep: null });
    }
    legalMoves(destState, sq).forEach(function (m) {
      var target = opts.state.board[m.to];
      var isCapture = m.capture || m.ep ||
        (target && pieceColor(target) !== opts.state.turn);
      dests[m.to] = isCapture ? 'capture' : 'move';
    });
    return dests;
  }

  function paintSelection(sq) {
    var btn = squareEl(sq);
    if (btn) btn.classList.add('selected');
    var dests = legalDestMap(sq);
    Object.keys(dests).forEach(function (to) {
      var destBtn = squareEl(Number(to));
      if (!destBtn || destBtn.querySelector('.dot, .capture-ring')) return;
      var span = document.createElement('span');
      span.className = dests[to] === 'capture' ? 'capture-ring' : 'dot';
      span.setAttribute('aria-hidden', 'true');
      destBtn.appendChild(span);
    });
  }

  var lastPreviewTapAt = 0;
  function confirmPreview() {
    if (!boardUI.preview) return;
    var move = boardUI.preview.move;
    var onConfirm = boardUI.current.onConfirm;
    boardUI.preview = null;
    boardUI.selected = null;
    lastPreviewTapAt = 0;
    if (onConfirm) onConfirm(move);
  }

  function onSquarePointerDown(e, sq) {
    if (e.button != null && e.button > 0) return;
    if (boardUI.preview) {
      // Double-tap the board confirms the previewed move (Jaylen,
      // 2026-12-25 — the Confirm button can be slow to reach).
      // Both taps must land after the preview is showing.
      var nowMs = Date.now();
      if (nowMs - lastPreviewTapAt < 400) { confirmPreview(); return; }
      lastPreviewTapAt = nowMs;
      return;
    }
    if (isBrowsingHistory()) return;
    if (dragState.active) return; // second finger: first gesture owns it
    // Capture the pointer on <body>, which survives re-renders. If
    // the pressed square kept capture, the opponent's move redrawing
    // the board would remove it and fire pointercancel mid-hold —
    // exactly the hold-across-the-turn case this must support.
    // Window listeners are the same function refs every time, so
    // re-adding them never duplicates.
    try { document.body.setPointerCapture(e.pointerId); } catch (err) { /* older browser */ }
    dragState.active = true;
    dragState.dragging = false;
    dragState.fromSq = sq;
    dragState.startX = e.clientX;
    dragState.startY = e.clientY;
    dragState.overSq = null;
    // Pressing your piece selects it right away, so the dots show
    // while you drag (and a plain tap still just selects). Paint the
    // selection by hand instead of refreshBoard(): redrawing removes
    // the pressed square from the DOM, which cancels the pointer
    // gesture before the drag can start (verified live 2026-12-25 —
    // drag only worked from an already-selected piece).
    if (draggableSq(sq) && boardUI.selected !== sq) {
      boardUI.selected = sq;
      paintSelection(sq);
    }
    window.addEventListener('pointermove', onDragMove, { passive: false });
    window.addEventListener('pointerup', onDragEnd);
    window.addEventListener('pointercancel', onDragCancel);
  }

  function onDragMove(e) {
    if (!dragState.active) return;
    if (!dragState.dragging) {
      var dx = e.clientX - dragState.startX;
      var dy = e.clientY - dragState.startY;
      if (dx * dx + dy * dy < 64) return; // under 8px: still a tap
      if (!draggableSq(dragState.fromSq)) return;
      dragState.dragging = true;
      var origin = squareEl(dragState.fromSq);
      var img = origin && origin.querySelector('.board-img');
      if (origin) origin.classList.add('drag-origin');
      if (img) {
        var size = origin.getBoundingClientRect().width;
        var ghost = document.createElement('img');
        ghost.src = img.src;
        ghost.alt = '';
        ghost.className = 'drag-ghost';
        ghost.style.width = size + 'px';
        ghost.style.height = size + 'px';
        document.body.appendChild(ghost);
        dragState.ghost = ghost;
      }
    }
    e.preventDefault();
    if (dragState.ghost) {
      dragState.ghost.style.left = e.clientX + 'px';
      dragState.ghost.style.top = e.clientY + 'px';
    }
    var under = document.elementFromPoint(e.clientX, e.clientY);
    var btn = under && under.closest ? under.closest('.square') : null;
    var overSq = btn ? Number(btn.dataset.sq) : null;
    if (overSq !== dragState.overSq) {
      var prev = dragState.overSq != null ? squareEl(dragState.overSq) : null;
      if (prev) prev.classList.remove('drag-over');
      dragState.overSq = overSq;
      if (btn) btn.classList.add('drag-over');
    }
  }

  function endDragCleanup() {
    window.removeEventListener('pointermove', onDragMove);
    window.removeEventListener('pointerup', onDragEnd);
    window.removeEventListener('pointercancel', onDragCancel);
    if (dragState.ghost) dragState.ghost.remove();
    dragState.ghost = null;
    var origin = dragState.fromSq != null ? squareEl(dragState.fromSq) : null;
    if (origin) origin.classList.remove('drag-origin');
    var over = dragState.overSq != null ? squareEl(dragState.overSq) : null;
    if (over) over.classList.remove('drag-over');
    dragState.active = false;
    dragState.suppressClickUntil = Date.now() + 500;
  }

  function onDragEnd(e) {
    if (!dragState.active) return;
    var wasDragging = dragState.dragging;
    var fromSq = dragState.fromSq;
    var under = document.elementFromPoint(e.clientX, e.clientY);
    var btn = under && under.closest ? under.closest('.square') : null;
    var dropSq = btn ? Number(btn.dataset.sq) : null;
    endDragCleanup();
    dragState.dragging = false;
    if (wasDragging) {
      // Dropped on a legal square: same as tapping it with the piece
      // selected. Illegal drop: piece snaps back, stays selected.
      if (dropSq != null && dropSq !== fromSq && legalDestMap(fromSq)[dropSq]) {
        onSquareTap(dropSq);
      } else {
        refreshBoard();
      }
    } else if (!draggableSq(fromSq)) {
      // Plain tap on a destination/empty/opponent square.
      onSquareTap(fromSq);
    } else {
      // Plain tap on your own piece: selected on press; redraw so the
      // hand-painted dots become the real ones.
      refreshBoard();
    }
  }

  function onDragCancel() {
    if (!dragState.active) return;
    endDragCleanup();
    dragState.dragging = false;
    refreshBoard();
  }

  function startPreview(destMoves) {
    var state = boardUI.current.state;
    // A pawn reaching the far end can become queen/rook/bishop/knight.
    // Queen is the usual choice, so it starts selected.
    var chosen = destMoves[0];
    destMoves.forEach(function (m) {
      if (m.promotion && String(m.promotion).toLowerCase() === 'q') chosen = m;
    });
    // Low on time (clock in the red): skip Confirm so the move
    // counts the instant the destination is tapped. A promotion
    // auto-queens, the usual choice under time pressure.
    var instant = false;
    try {
      instant = !!(boardUI.current.instantMove && boardUI.current.instantMove());
    } catch (e) { instant = false; }
    if (instant) {
      boardUI.selected = null;
      boardUI.preview = null;
      if (boardUI.current.onConfirm) boardUI.current.onConfirm(chosen);
      return;
    }
    lastPreviewTapAt = 0;
    boardUI.preview = {
      from: chosen.from,
      to: chosen.to,
      move: chosen,
      choices: destMoves,
      stateAfter: applyMove(state, chosen),
      san: moveSAN(state, chosen)
    };
    boardUI.selected = null;
    refreshBoard();
    var confirmBtn = $('#confirm-move-btn');
    if (confirmBtn) confirmBtn.focus();
  }

  function drawConfirmBar() {
    var slot = boardUI.confirmSlot;
    if (!slot) return;
    var opts = boardUI.current;
    // History bar lives under your name/time/captured row when the
    // screen provides a slot for it (Jaylen, 2026-12-25); otherwise
    // it rides at the top of the confirm slot as before.
    var histHTML = '';
    if (boardUI.historySlot) {
      boardUI.historySlot.innerHTML = historyBarHTML();
      bindHistoryBar(boardUI.historySlot);
    } else {
      histHTML = historyBarHTML();
    }

    if (!boardUI.preview) {
      if (isBrowsingHistory()) {
        slot.innerHTML = histHTML +
          '<div class="confirm-hint">Viewing an earlier position — ' +
          'tap ● Live to get back to the game.</div>';
        bindHistoryBar(slot);
        return;
      }
      if (opts && opts.premove) {
        slot.innerHTML = histHTML + '<div class="confirm-hint premove-hint">Premove set: ' +
          esc(squareName(opts.premove.from)) + ' → ' + esc(squareName(opts.premove.to)) +
          ' — it plays the instant your turn starts (costs 0.1s). ' +
          '<button type="button" class="big-btn btn-ghost" id="cancel-premove-btn">Cancel</button></div>';
        bindHistoryBar(slot);
        var cp = $('#cancel-premove-btn', slot);
        if (cp) cp.addEventListener('click', function () {
          if (opts.onCancelPremove) opts.onCancelPremove();
        });
        return;
      }
      var hint = '';
      if (opts && opts.premoveColor && !canMoveNow()) {
        hint = 'Their turn — tap or drag your piece to plan. Drop it to ' +
          'premove, or hold it and drop when your turn starts.';
      }
      if (opts && opts.movable && canMoveNow()) {
        var instantNow = false;
        try { instantNow = !!(opts.instantMove && opts.instantMove()); } catch (e) {}
        if (instantNow) {
          hint = 'Low on time — moves count right away, no Confirm needed.';
        } else {
          hint = boardUI.selected != null
            ? 'Now tap a dotted square to see the move.'
            : 'Tap or drag one of your pieces.';
        }
      }
      slot.innerHTML = histHTML +
        (hint ? '<div class="confirm-hint">' + esc(hint) + '</div>' : '');
      bindHistoryBar(slot);
      return;
    }

    var p = boardUI.preview;
    var isPromotion = p.choices.some(function (m) { return !!m.promotion; });
    var promoHTML = '';
    if (isPromotion) {
      var moverColor = opts.state.turn;
      var names = { q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' };
      promoHTML = '<p><strong>Your pawn reached the end!</strong> What should it become?</p><div class="promo-row">' +
        ['q', 'r', 'b', 'n'].map(function (kind) {
          var piece = moverColor === 'w' ? kind.toUpperCase() : kind;
          var active = p.move.promotion && String(p.move.promotion).toLowerCase() === kind;
          return '<button type="button" class="promo-btn' + (active ? ' active' : '') +
            '" data-promo="' + kind + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
            '<span class="promo-glyph piece ' + (moverColor === 'w' ? 'white' : 'black') + '">' +
            pieceImg(piece, 'promo-img') + '</span>' + names[kind] + '</button>';
        }).join('') + '</div>';
    }

    slot.innerHTML = histHTML +
      '<div class="confirm-bar" role="group" aria-label="Confirm your move">' +
      '<div class="confirm-text">Move ' + esc(squareName(p.from)) + ' to ' + esc(squareName(p.to)) +
      (p.san ? ' <span class="muted">(' + esc(p.san) + ')</span>' : '') + '?</div>' +
      promoHTML +
      '<div class="confirm-hint">Double-tap the board to confirm.</div>' +
      '<div class="btn-row">' +
      '<button type="button" class="big-btn btn-secondary" id="cancel-move-btn">Cancel</button>' +
      '<button type="button" class="big-btn btn-primary" id="confirm-move-btn">✓ Confirm Move</button>' +
      '</div></div>';
    bindHistoryBar(slot);

    $$('.promo-btn', slot).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var kind = btn.dataset.promo;
        var match = null;
        p.choices.forEach(function (m) {
          if (m.promotion && String(m.promotion).toLowerCase() === kind) match = m;
        });
        if (!match) return;
        p.move = match;
        p.stateAfter = applyMove(boardUI.current.state, match);
        p.san = moveSAN(boardUI.current.state, match);
        refreshBoard();
      });
    });

    var cancelBtn = $('#cancel-move-btn', slot);
    if (cancelBtn) cancelBtn.addEventListener('click', function () {
      boardUI.preview = null;
      refreshBoard();
    });

    var confirmBtn = $('#confirm-move-btn', slot);
    if (confirmBtn) confirmBtn.addEventListener('click', confirmPreview);
  }

  function shakeBoard() {
    var board = $('#the-board');
    if (!board) return;
    board.classList.remove('shake');
    // Restart the animation even if it just played.
    void board.offsetWidth;
    board.classList.add('shake');
  }

  // Unmissable "your turn": a soft two-tone beep + a buzz, fired once
  // when the turn becomes yours. Browsers only allow sound after the
  // player has tapped something, which joining a game covers.
  var audioCtx = null;
  function turnAlert() {
    if (!S.turnAlert) return;
    try { if (navigator.vibrate) navigator.vibrate([90, 60, 90]); } catch (e) {}
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      [660, 880].forEach(function (freq, i) {
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, audioCtx.currentTime + i * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.18, audioCtx.currentTime + i * 0.14 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + i * 0.14 + 0.16);
        osc.connect(gain); gain.connect(audioCtx.destination);
        osc.start(audioCtx.currentTime + i * 0.14);
        osc.stop(audioCtx.currentTime + i * 0.14 + 0.18);
      });
    } catch (e) { /* sound is a bonus, never a blocker */ }
  }

  // Standard game-screen skeleton: opponent on top, you at the bottom,
  // board + confirm bar in the middle, side panel for moves and buttons.
  // Names/clocks/captured rows are filled by fillPlayerBars().
  function gameSkeletonHTML(turnBannerHTML, sidePanelHTML) {
    // Turn banner disabled 2026-12-14 (Jaylen): it made the screen bounce
    // when moves came fast. Callers now pass '' and the green board border
    // + sound/buzz say "your turn". The old banner-building code is kept
    // commented out at each call site, and .turn-banner CSS is kept, so
    // bringing it back is just un-commenting those blocks.
    return '<div class="game-layout">' +
      '<div class="board-col">' +
      turnBannerHTML +
      '<div id="bar-top"></div>' +
      '<div id="board-slot"></div>' +
      '<div id="confirm-slot" class="confirm-slot"></div>' +
      '<div id="bar-bottom"></div>' +
      '<div id="history-slot" class="confirm-slot"></div>' +
      '</div>' +
      '<div class="side-panel">' + sidePanelHTML + '</div>' +
      '</div>';
  }

  function playerBarHTML(name, sub, clockId, clockColor, capturedHTML) {
    return '<div class="player-bar">' +
      '<div class="player-name">' + esc(name) +
      (sub ? ' <span class="player-sub">' + esc(sub) + '</span>' : '') + '</div>' +
      '<div class="clock" id="' + clockId + '" data-clock-color="' + clockColor + '">--:--</div>' +
      '</div>' + capturedHTML;
  }

  function settingsRowHTML(extraHTML) {
    return '<div class="settings-row">' +
      '<label class="check-row"><input type="checkbox" id="coords-toggle"' +
      (S.showCoords ? ' checked' : '') + '> Square labels (a–h, 1–8)</label>' +
      '<label class="check-row"><input type="checkbox" id="turn-alert-toggle"' +
      (S.turnAlert ? ' checked' : '') + '> Your-turn sound</label>' +
      '<button type="button" class="big-btn btn-ghost" data-action="flip-board">Flip board</button>' +
      (extraHTML || '') +
      '</div>';
  }

  function bindSettingsRow(onFlip) {
    var toggle = $('#coords-toggle');
    if (toggle) toggle.addEventListener('change', function () {
      S.showCoords = toggle.checked;
      store('fc-coords', S.showCoords ? 'on' : 'off');
      refreshBoard();
    });
    var alertToggle = $('#turn-alert-toggle');
    if (alertToggle) alertToggle.addEventListener('change', function () {
      S.turnAlert = alertToggle.checked;
      store('fc-turn-alert', S.turnAlert ? 'on' : 'off');
      if (S.turnAlert) turnAlert();
    });
    var flipBtn = $('[data-action="flip-board"]');
    if (flipBtn && onFlip) flipBtn.addEventListener('click', onFlip);
  }

  function topBarHTML() {
    return '<div class="topbar">' +
      '<div class="brand"><span class="brand-piece">♞</span> Family Chess Club</div>' +
      '<button type="button" class="big-btn btn-ghost" data-action="go-home">Home</button>' +
      '</div>';
  }

  /* ----------------------------------------------------------
     4. Home screen, options screens, How to Play
     ---------------------------------------------------------- */

  function savedSession() {
    try {
      var raw = store('fc-session');
      if (!raw) return null;
      var s = JSON.parse(raw);
      if (s && s.code && s.token) return s;
    } catch (e) { /* ignore */ }
    return null;
  }

  function readNameInput() {
    var input = $('#name-input');
    if (input) {
      S.name = input.value.trim().slice(0, 24);
      store('fc-name', S.name);
    }
    return S.name;
  }

  function requireName() {
    var name = readNameInput();
    if (!name) {
      toast('First, type your name at the top — so family knows who they are playing.');
      var input = $('#name-input');
      if (input) { input.focus(); input.scrollIntoView({ block: 'center' }); }
      return null;
    }
    return name;
  }


  /* ----------------------------------------------------------
     Device profile: this phone/tablet/computer gets a permanent
     ID (saved in the browser), so your record follows the device
     no matter what name you type. Browsers cannot read a MAC
     address, so we mint our own ID on first visit and keep it.
     Results are stored on this device; each finished online game
     you played is recorded once, against the opponent's device.
     ---------------------------------------------------------- */

  function deviceId() {
    var id = store('fc-device-id');
    if (!id) {
      id = 'dev-' + Date.now().toString(36) + '-' +
        Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
      store('fc-device-id', id);
    }
    return id;
  }

  function loadProfile() {
    try {
      var raw = store('fc-profile');
      if (raw) {
        var p = JSON.parse(raw);
        if (p && p.opponents && p.recorded) return p;
      }
    } catch (e) { /* fall through */ }
    return { opponents: {}, recorded: {} };
  }

  function saveProfile(p) {
    // Keep the recorded-game ledger from growing forever.
    var keys = Object.keys(p.recorded);
    if (keys.length > 500) {
      keys.slice(0, keys.length - 500).forEach(function (k) { delete p.recorded[k]; });
    }
    store('fc-profile', JSON.stringify(p));
  }

  // Called on every room state: record any finished game I played in,
  // exactly once, against the opponent's device (name is just a label).
  function recordProfileResults(state) {
    var me = S.online.playerId;
    if (!me || !state || !state.games) return;
    var profile = loadProfile();
    var changed = false;
    state.games.forEach(function (g) {
      if (g.status !== 'finished') return;
      if (g.whiteId !== me && g.blackId !== me) return;
      var key = (state.code || '') + ':' + g.id;
      if (profile.recorded[key]) return;
      var oppId = g.whiteId === me ? g.blackId : g.whiteId;
      var opp = playerById(state, oppId);
      var oppKey = (opp && opp.deviceId) ? opp.deviceId : 'name:' + (opp ? opp.name : 'Unknown');
      var rec = profile.opponents[oppKey] ||
        { name: opp ? opp.name : 'Unknown', w: 0, l: 0, d: 0, last: 0 };
      rec.name = opp ? opp.name : rec.name;
      if (!g.winnerId) rec.d++;
      else if (g.winnerId === me) rec.w++;
      else rec.l++;
      rec.last = Date.now();
      profile.opponents[oppKey] = rec;
      profile.recorded[key] = 1;
      changed = true;
    });
    if (changed) saveProfile(profile);
  }



  /* ----------------------------------------------------------
     Game replay — step through a finished game move by move.
     Moves are stored as SAN; we rebuild each position by
     matching the SAN against the legal moves. No engine
     judgment, just the board as it was.
     ---------------------------------------------------------- */

  var replay = null; // {sans, states, lastMoves, idx, whiteName, blackName,
                     //  result, reason, orientation, timer, truncated}

  function normSAN(s) { return String(s || '').replace(/[+#]$/, ''); }

  function openReplay(data) {
    stopReplayTimer();
    var state = (data.startFen && parseFEN(data.startFen)) || freshState(false);
    if (!state) { toast('Sorry — that game could not be loaded.'); return; }
    var states = [state];
    var lastMoves = [null];
    var sans = [];
    var truncated = false;
    (data.moves || []).forEach(function (san) {
      if (truncated) return;
      var cur = states[states.length - 1];
      var match = null;
      legalMoves(cur).forEach(function (m) {
        if (!match && normSAN(moveSAN(cur, m)) === normSAN(san)) match = m;
      });
      if (!match) { truncated = true; return; }
      states.push(applyMove(cur, match));
      lastMoves.push({ from: match.from, to: match.to });
      sans.push(san);
    });
    replay = {
      sans: sans, states: states, lastMoves: lastMoves, idx: 0,
      whiteName: data.whiteName || 'White', blackName: data.blackName || 'Black',
      result: data.result || '', reason: data.reason || '',
      orientation: data.orientation || 'w', timer: null, truncated: truncated
    };
    renderReplay();
  }

  function openReplayById(id) {
    toast('Loading that game…');
    fetch(apiBase() + '/api/game?id=' + encodeURIComponent(id))
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (!data || !data.ok || !data.game) {
          toast('Sorry — that game could not be found.');
          return;
        }
        var g = data.game;
        g.orientation = (g.blackDevice && g.blackDevice === deviceId()) ? 'b' : 'w';
        openReplay(g);
      })
      .catch(function () {
        toast('Could not reach the clubhouse. It may be waking up — try again in a moment.');
      });
  }

  function stopReplayTimer() {
    if (replay && replay.timer) { clearInterval(replay.timer); replay.timer = null; }
  }

  function replayGo(idx) {
    if (!replay) return;
    replay.idx = Math.max(0, Math.min(replay.sans.length, idx));
    if (replay.idx >= replay.sans.length) stopReplayTimer();
    renderReplay();
  }

  function replayTogglePlay() {
    if (!replay) return;
    if (replay.timer) { stopReplayTimer(); renderReplay(); return; }
    if (replay.idx >= replay.sans.length) replay.idx = 0;
    replay.timer = setInterval(function () {
      if (!replay || S.screen !== 'replay') { stopReplayTimer(); return; }
      replayGo(replay.idx + 1);
    }, 1400);
    renderReplay();
  }

  function renderReplay() {
    if (!replay) return;
    S.screen = 'replay';
    var idx = replay.idx;
    var total = replay.sans.length;
    var moveLabel = idx === 0
      ? 'Starting position'
      : 'Move ' + Math.ceil(idx / 2) + (idx % 2 === 1 ? ' — White: ' : ' — Black: ') +
        replay.sans[idx - 1];
    var resultText = replay.result
      ? esc(replay.whiteName) + ' vs ' + esc(replay.blackName) + ' · ' +
        esc(replay.result) + (replay.reason ? ' (' + esc(replay.reason) + ')' : '')
      : esc(replay.whiteName) + ' vs ' + esc(replay.blackName);

    var rows = '';
    for (var i = 0; i < total; i += 2) {
      function cell(j) {
        if (j >= total) return '<td></td>';
        return '<td><button type="button" class="replay-move' +
          (idx === j + 1 ? ' current' : '') + '" data-action="replay-jump" data-idx="' +
          (j + 1) + '">' + esc(replay.sans[j]) + '</button></td>';
      }
      rows += '<tr><td class="move-num">' + (i / 2 + 1) + '.</td>' + cell(i) + cell(i + 1) + '</tr>';
    }

    appEl.innerHTML = topBarHTML() +
      '<div class="card replay-card"><h1 class="center">Game Replay</h1>' +
      '<p class="center muted">' + resultText + '</p>' +
      '<div id="replay-board"></div><div id="replay-confirm"></div>' +
      '<p class="center replay-status"><strong>' + esc(moveLabel) + '</strong>' +
      ' <span class="muted">(' + idx + ' of ' + total + ' moves)</span></p>' +
      (replay.truncated
        ? '<p class="center muted">This older game could only be rebuilt partway.</p>' : '') +
      '<div class="btn-row replay-controls">' +
      '<button type="button" class="big-btn btn-secondary" data-action="replay-start"' +
        (idx === 0 ? ' disabled' : '') + ' aria-label="Back to start">⏮ Start</button>' +
      '<button type="button" class="big-btn btn-secondary" data-action="replay-prev"' +
        (idx === 0 ? ' disabled' : '') + ' aria-label="Previous move">◀ Prev</button>' +
      '<button type="button" class="big-btn btn-primary" data-action="replay-play">' +
        (replay.timer ? '⏸ Pause' : '▶ Play') + '</button>' +
      '<button type="button" class="big-btn btn-secondary" data-action="replay-next"' +
        (idx >= total ? ' disabled' : '') + ' aria-label="Next move">Next ▶</button>' +
      '<button type="button" class="big-btn btn-secondary" data-action="replay-end"' +
        (idx >= total ? ' disabled' : '') + ' aria-label="Jump to end">End ⏭</button>' +
      '</div>' +
      '<div class="btn-row" style="justify-content:center">' +
      '<button type="button" class="big-btn btn-ghost" data-action="replay-flip">Flip board</button>' +
      '<button type="button" class="big-btn btn-ghost" data-action="open-profile">Back to Profile</button>' +
      '</div>' +
      (total
        ? '<div class="move-list" id="replay-moves"><table>' + rows + '</table></div>'
        : '<p class="center muted">No moves were played in this game.</p>') +
      '</div>';

    mountBoard($('#replay-board'), $('#replay-confirm'), {
      state: replay.states[idx],
      orientation: replay.orientation,
      movable: null,
      lastMove: replay.lastMoves[idx],
      hintSq: null,
      contextKey: 'replay:' + idx + ':' + replay.orientation,
      onConfirm: function () { /* watching only */ }
    });
    // Keep the current move visible inside the move list only —
    // never scroll the whole page while stepping through.
    var list = $('#replay-moves');
    var cur = $('.replay-move.current');
    if (list && cur) {
      var top = cur.offsetTop - list.offsetTop;
      if (top < list.scrollTop || top + cur.offsetHeight > list.scrollTop + list.clientHeight) {
        list.scrollTop = top - list.clientHeight / 2;
      }
    }
  }

  function apiBase() {
    return serverUrl().replace(/^ws/, 'http').replace(/\/$/, '');
  }


  /* ----------------------------------------------------------
     Profile analytics (2026-12-14): overall record first, then
     head-to-head cards, recent form, and a "More numbers" fold
     (by colour, by game type, games per week). Pure CSS/SVG
     charts — no libraries. Data comes from /api/profile
     (totals + head-to-head matrix + myGames history); the
     on-device fallback passes myGames=null and simply shows
     fewer sections.
     ---------------------------------------------------------- */

  function pct(part, whole) {
    return whole ? Math.round((part / whole) * 100) : 0;
  }

  // One stacked Won/Drew/Lost bar. Widths are shares of the total.
  function wdlBarHTML(w, d, l, label) {
    var total = w + d + l;
    if (!total) return '';
    function seg(n, cls, word) {
      if (!n) return '';
      return '<span class="wdl-seg ' + cls + '" style="width:' +
        (n / total * 100) + '%" title="' + word + ' ' + n + '"></span>';
    }
    return '<div class="wdl-bar" role="img" aria-label="' + esc(label || '') +
      'Won ' + w + ', drew ' + d + ', lost ' + l + '">' +
      seg(w, 'wdl-w', 'Won') + seg(d, 'wdl-d', 'Drew') + seg(l, 'wdl-l', 'Lost') +
      '</div>';
  }

  // Donut of Won/Drew/Lost with the win rate in the middle.
  function wdlDonutHTML(w, d, l) {
    var total = w + d + l;
    var C = 2 * Math.PI * 52; // circumference, r=52 in a 130 viewBox
    if (!total) {
      return '<svg class="donut" viewBox="0 0 130 130" role="img" ' +
        'aria-label="No games yet"><circle cx="65" cy="65" r="52" fill="none" ' +
        'stroke="#ddd2b8" stroke-width="20"/></svg>';
    }
    var offset = 0;
    function arc(n, color) {
      if (!n) return '';
      var len = n / total * C;
      var out = '<circle cx="65" cy="65" r="52" fill="none" stroke="' + color +
        '" stroke-width="20" stroke-dasharray="' + len.toFixed(1) + ' ' +
        (C - len).toFixed(1) + '" stroke-dashoffset="' + (-offset).toFixed(1) + '"/>';
      offset += len;
      return out;
    }
    return '<svg class="donut" viewBox="0 0 130 130" role="img" aria-label="Won ' +
      w + ', drew ' + d + ', lost ' + l + '">' +
      '<g transform="rotate(-90 65 65)">' +
      arc(w, '#2e9e4f') + arc(d, '#c98a2d') + arc(l, '#b3261e') + '</g>' +
      '<text x="65" y="62" text-anchor="middle" class="donut-big">' +
      pct(w, total) + '%</text>' +
      '<text x="65" y="84" text-anchor="middle" class="donut-small">won</text></svg>';
  }

  function gameOutcome(g, me) {
    if (!g.winnerDevice) return 'D';
    return g.winnerDevice === me ? 'W' : 'L';
  }

  var MODE_WORDS = {
    duel: '1 vs 1', koth: 'King of the Hill',
    tournament: 'Tournament', roundrobin: 'Round Robin'
  };

  // totals {w,l,d}, vsRows [{name,w,l,d}], myGames (newest first) or null.
  function profileAnalyticsHTML(totals, vsRows, myGames, me) {
    var w = totals.w, l = totals.l, d = totals.d;
    var games = w + l + d;
    var html = '';

    // 1) Overall — the headline, always first.
    html += '<div class="overall-card">' + wdlDonutHTML(w, d, l) +
      '<div class="overall-numbers">' +
      '<div class="profile-totals overall-totals">' +
      '<div><strong>' + w + '</strong><span>Wins</span></div>' +
      '<div><strong>' + l + '</strong><span>Losses</span></div>' +
      '<div><strong>' + d + '</strong><span>Draws</span></div></div>' +
      '<p class="overall-sub">' + games + (games === 1 ? ' game' : ' games') +
      (games ? ' · you win ' + pct(w, games) + '% of them' : '') + '</p>' +
      wdlBarHTML(w, d, l, 'Overall: ') +
      '<p class="wdl-legend"><span class="legend-dot wdl-w"></span>Won ' +
      '<span class="legend-dot wdl-d"></span>Drew ' +
      '<span class="legend-dot wdl-l"></span>Lost</p>' +
      '</div></div>';

    // 2) Recent form + streaks (needs game-by-game history).
    var chrono = null;
    if (myGames && myGames.length) {
      chrono = myGames.slice().sort(function (a, b) {
        return String(a.playedAt || '').localeCompare(String(b.playedAt || '')) ||
          (a.id || 0) - (b.id || 0);
      });
      var last10 = chrono.slice(-10);
      html += '<h3>Recent form</h3><div class="form-row" aria-label="Last ' +
        last10.length + ' games, oldest to newest">' +
        last10.map(function (g) {
          var o = gameOutcome(g, me);
          var word = o === 'W' ? 'Won' : (o === 'L' ? 'Lost' : 'Drew');
          return '<span class="form-dot form-' + o.toLowerCase() + '" title="' +
            word + '">' + o + '</span>';
        }).join('') +
        '<span class="muted form-note">oldest → newest</span></div>';

      var streak = 0, bestWinStreak = 0, run = 0;
      chrono.forEach(function (g) {
        if (gameOutcome(g, me) === 'W') { run++; bestWinStreak = Math.max(bestWinStreak, run); }
        else run = 0;
      });
      var lastOutcome = gameOutcome(chrono[chrono.length - 1], me);
      for (var i = chrono.length - 1; i >= 0; i--) {
        if (gameOutcome(chrono[i], me) === lastOutcome) streak++; else break;
      }
      var streakWord = lastOutcome === 'W' ? 'wins' : (lastOutcome === 'L' ? 'losses' : 'draws');
      html += '<p class="muted">Current streak: <strong>' + streak + ' ' +
        streakWord + '</strong> in a row · best win streak: <strong>' +
        bestWinStreak + '</strong></p>';
    }

    // 3) Head-to-head, one friendly card per person.
    if (vsRows.length) {
      html += '<h3>Against each person</h3><div class="vs-list">' +
        vsRows.map(function (r) {
          var n = r.w + r.l + r.d;
          return '<div class="vs-card"><div class="vs-head">' +
            '<span class="vs-name">' + esc(r.name) + '</span>' +
            '<span class="vs-score">You ' + r.w + ' – ' + r.l + ' Them' +
            (r.d ? ' · ' + r.d + (r.d === 1 ? ' draw' : ' draws') : '') + '</span></div>' +
            wdlBarHTML(r.w, r.d, r.l, 'Against ' + r.name + ': ') +
            '<p class="vs-sub">' + n + (n === 1 ? ' game' : ' games') +
            ' · you win ' + pct(r.w, n) + '%</p></div>';
        }).join('') + '</div>';
    } else if (!games) {
      html += '<p class="muted">No finished online games yet. Play one with family ' +
        'and the record book starts here.</p>';
    }

    // 4) More numbers, folded away so the page stays simple.
    if (chrono && chrono.length) {
      var asWhite = { w: 0, l: 0, d: 0 }, asBlack = { w: 0, l: 0, d: 0 };
      var byMode = {}, moveTotal = 0, moveGames = 0;
      chrono.forEach(function (g) {
        var bucket = g.whiteDevice === me ? asWhite : asBlack;
        var o = gameOutcome(g, me);
        bucket[o === 'W' ? 'w' : (o === 'L' ? 'l' : 'd')]++;
        var mode = MODE_WORDS[g.mode] || 'Other games';
        byMode[mode] = byMode[mode] || { w: 0, l: 0, d: 0 };
        byMode[mode][o === 'W' ? 'w' : (o === 'L' ? 'l' : 'd')]++;
        if (g.moveCount) { moveTotal += g.moveCount; moveGames++; }
      });
      function splitRow(label, b) {
        var n = b.w + b.l + b.d;
        if (!n) return '';
        return '<div class="split-row"><span class="split-label">' + esc(label) +
          '</span><span class="split-bar">' + wdlBarHTML(b.w, b.d, b.l, label + ': ') +
          '</span><span class="split-num">' + b.w + 'W ' + b.d + 'D ' + b.l + 'L</span></div>';
      }
      var more = '<h4>By colour</h4>' +
        splitRow('As White', asWhite) + splitRow('As Black', asBlack) +
        '<h4>By game type</h4>' +
        Object.keys(byMode).map(function (m) { return splitRow(m, byMode[m]); }).join('');
      if (moveGames) {
        more += '<p class="muted">Your games last about <strong>' +
          Math.round(moveTotal / moveGames) + ' moves</strong> on average.</p>';
      }
      // Games per week, last 8 weeks (this week on the right).
      var now = new Date();
      var monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
      var weeks = [];
      for (var k = 7; k >= 0; k--) {
        var start = new Date(monday); start.setDate(start.getDate() - k * 7);
        weeks.push({ start: start, n: 0 });
      }
      chrono.forEach(function (g) {
        var t = new Date(g.playedAt);
        if (isNaN(t)) return;
        weeks.forEach(function (wk) {
          var end = new Date(wk.start); end.setDate(end.getDate() + 7);
          if (t >= wk.start && t < end) wk.n++;
        });
      });
      var maxWeek = Math.max.apply(null, weeks.map(function (wk) { return wk.n; }).concat([1]));
      more += '<h4>Games each week</h4><div class="week-chart" role="img" ' +
        'aria-label="Games played in each of the last 8 weeks">' +
        weeks.map(function (wk, idx) {
          var label = idx === weeks.length - 1 ? 'this week'
            : wk.start.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
          return '<div class="week-col"><span class="week-num">' + wk.n + '</span>' +
            '<span class="week-bar" style="height:' +
            Math.max(4, Math.round(wk.n / maxWeek * 64)) + 'px"></span>' +
            '<span class="week-label">' + esc(label) + '</span></div>';
        }).join('') + '</div>';
      html += '<details class="analytics-more"><summary>More numbers</summary>' +
        more + '</details>';
    }
    return html;
  }

  // Board-colour picker for the Settings tab.
  function boardThemePickerHTML() {
    return '<h3>Board colour</h3>' +
      '<p class="muted">Pick the board you like best. It changes right away, ' +
      'in every game on this device — family keep their own choice on theirs.</p>' +
      '<div class="theme-grid" role="group" aria-label="Board colour">' +
      BOARD_THEMES.map(function (t) {
        var chosen = S.boardTheme === t.id;
        return '<button type="button" class="theme-btn' + (chosen ? ' chosen' : '') +
          '" data-action="board-theme" data-theme="' + t.id + '" aria-pressed="' +
          chosen + '">' +
          '<span class="theme-swatch" style="--sw-light:' + t.light +
          ';--sw-dark:' + t.dark + '" aria-hidden="true"></span>' +
          '<span class="theme-name">' + t.name +
          (t.id === 'green' ? ' (default)' : '') + '</span>' +
          '<span class="theme-note">' + t.note + '</span>' +
          '<span class="theme-chosen">' + (chosen ? '✓ Chosen' : '') + '</span>' +
          '</button>';
      }).join('') + '</div>';
  }

  // Central record book (Neon). Falls back to the on-device record
  // whenever the database is not set up or unreachable.
  function renderProfileCentral() {
    var slot = $('#profile-body');
    if (!slot) return;
    var url = apiBase() + '/api/profile?device=' + encodeURIComponent(deviceId()) +
      '&name=' + encodeURIComponent(S.name || 'Player');
    fetch(url).then(function (r) { return r.json(); }).then(function (data) {
      if (!data || !data.central || !data.board) return; // keep local view
      var board = data.board;
      var me = deviceId();
      var mine = board.players.filter(function (p) { return p.deviceId === me; })[0] ||
        { wins: 0, losses: 0, draws: 0, games: 0 };
      var names = {};
      board.players.forEach(function (p) { names[p.deviceId] = p.name; });

      // My head-to-head from the matrix.
      var vs = {};
      board.headToHead.forEach(function (r) {
        var opp = r.white === me ? r.black : (r.black === me ? r.white : null);
        if (!opp) return;
        var rec = vs[opp] || { w: 0, l: 0, d: 0 };
        if (!r.winner) rec.d += r.n;
        else if (r.winner === me) rec.w += r.n;
        else rec.l += r.n;
        vs[opp] = rec;
      });
      var vsRows = Object.keys(vs).map(function (id) {
        var r = vs[id];
        return { name: names[id] || 'Family', w: r.w, l: r.l, d: r.d };
      }).sort(function (a, b) { return (b.w + b.l + b.d) - (a.w + a.l + a.d); });

      var html = profileAnalyticsHTML(
        { w: mine.wins, l: mine.losses, d: mine.draws }, vsRows,
        data.myGames || null, me);

      var ranked = board.players.filter(function (p) { return p.games > 0; });
      if (ranked.length) {
        // Everyone's head-to-head, built from the same matrix, so each
        // leaderboard row can drop down into "how they did vs each person".
        var vsByPlayer = {};
        board.headToHead.forEach(function (r) {
          [[r.white, r.black], [r.black, r.white]].forEach(function (pair) {
            var who = pair[0], opp = pair[1];
            if (!who || !opp) return;
            vsByPlayer[who] = vsByPlayer[who] || {};
            var rec = vsByPlayer[who][opp] || { w: 0, l: 0, d: 0 };
            if (!r.winner) rec.d += r.n;
            else if (r.winner === who) rec.w += r.n;
            else rec.l += r.n;
            vsByPlayer[who][opp] = rec;
          });
        });

        // Everyone's record in each game mode (1 vs 1, King of the Hill,
        // Tournament, Round Robin), for the same dropdown.
        var modesByPlayer = {};
        (board.modeStats || []).forEach(function (r) {
          modesByPlayer[r.deviceId] = modesByPlayer[r.deviceId] || {};
          modesByPlayer[r.deviceId][r.mode || 'other'] = r;
        });

        html += '<h3>Family leaderboard</h3>' +
          '<p class="muted">Tap a name to see how they have done against ' +
          'each person and in each game mode.</p>' +
          '<div class="leaderboard">' +
          ranked.map(function (p, idx) {
            var mineRow = p.deviceId === me;
            var oppRows = Object.keys(vsByPlayer[p.deviceId] || {}).map(function (id) {
              var r = vsByPlayer[p.deviceId][id];
              return { name: names[id] || 'Family', w: r.w, l: r.l, d: r.d,
                you: id === me };
            }).sort(function (a, b) {
              return (b.w + b.l + b.d) - (a.w + a.l + a.d);
            });
            var breakdown = oppRows.length
              ? oppRows.map(function (r) {
                  var n = r.w + r.l + r.d;
                  return '<div class="lb-vs-row"><div class="lb-vs-head">' +
                    '<span>vs ' + esc(r.name) + (r.you ? ' (you)' : '') + '</span>' +
                    '<span class="lb-vs-score">' + esc(p.name) + ' ' + r.w +
                    ' – ' + r.l + ' ' + esc(r.name) +
                    (r.d ? ' · ' + r.d + (r.d === 1 ? ' draw' : ' draws') : '') +
                    '</span></div>' +
                    wdlBarHTML(r.w, r.d, r.l,
                      p.name + ' against ' + r.name + ': ') +
                    '<p class="vs-sub">' + n + (n === 1 ? ' game' : ' games') +
                    ' · wins ' + pct(r.w, n) + '%</p></div>';
                }).join('')
              : '<p class="muted">No games against anyone yet.</p>';
            var modeOrder = ['duel', 'koth', 'tournament', 'roundrobin'];
            var myModes = modesByPlayer[p.deviceId] || {};
            var modeRows = modeOrder.concat(
              Object.keys(myModes).filter(function (m) {
                return modeOrder.indexOf(m) === -1;
              })).filter(function (m) { return myModes[m]; })
              .map(function (m) {
                var r = myModes[m];
                var label = MODE_WORDS[m] || 'Other games';
                return '<div class="lb-vs-row"><div class="lb-vs-head">' +
                  '<span>' + esc(label) + '</span>' +
                  '<span class="lb-vs-score">' + r.wins + 'W · ' + r.losses +
                  'L · ' + r.draws + 'D</span></div>' +
                  wdlBarHTML(r.wins, r.draws, r.losses,
                    p.name + ' in ' + label + ': ') +
                  '<p class="vs-sub">' + r.games +
                  (r.games === 1 ? ' game' : ' games') +
                  ' · wins ' + pct(r.wins, r.games) + '%</p></div>';
              }).join('');
            if (modeRows) {
              breakdown += '<h4 class="lb-mode-head">By game mode</h4>' + modeRows;
            }
            return '<details class="lb-row' + (mineRow ? ' me' : '') + '">' +
              '<summary class="lb-summary" aria-label="Show ' + esc(p.name) +
              ' breakdown against each person">' +
              '<span class="lb-rank">' + (idx + 1) + '</span>' +
              '<span class="lb-name">' + esc(p.name) + (mineRow ? ' (you)' : '') +
              '<span class="lb-chevron" aria-hidden="true">▾</span></span>' +
              '<span class="lb-record">' + p.wins + 'W · ' + p.losses + 'L · ' +
              p.draws + 'D</span>' +
              '<span class="lb-games">' + p.games +
              (p.games === 1 ? ' game' : ' games') + '</span>' +
              '</summary>' +
              '<div class="lb-breakdown">' + breakdown + '</div></details>';
          }).join('') + '</div>';
      }

      if (board.recent && board.recent.length) {
        html += '<h3>Recent games</h3><p class="muted">Tap a game to watch it again, move by move.</p><ul class="recent-list">' +
          board.recent.map(function (g) {
            var text = !g.winnerDevice
              ? esc(g.whiteName) + ' drew with ' + esc(g.blackName)
              : esc(g.winnerDevice === g.whiteDevice ? g.whiteName : g.blackName) +
                ' beat ' + esc(g.winnerDevice === g.whiteDevice ? g.blackName : g.whiteName);
            return '<li><button type="button" class="recent-game-btn" ' +
              'data-action="replay-game" data-game-id="' + esc(g.id) + '">' + text +
              ' <span class="muted">(' + esc(g.mode || 'game') +
              (g.reason ? ', ' + esc(g.reason) : '') + ')</span>' +
              ' <span class="replay-hint">▶ Replay</span></button></li>';
          }).join('') + '</ul>';
      }

      html += '<div class="profile-code-box"><p><strong>Your profile code:</strong> ' +
        '<span class="profile-code">' + esc(data.profileCode || '') + '</span></p>' +
        '<p class="muted">Keep this somewhere safe. If you get a new phone, open ' +
        'My Profile there and enter this code to bring your whole record with you. ' +
        'You never need it just to play.</p>' +
        '<div class="join-row"><input class="text-input" id="claim-code" type="text" ' +
        'autocomplete="off" autocapitalize="characters" maxlength="12" ' +
        'placeholder="XXXX-XXXX" aria-label="Profile code">' +
        '<button type="button" class="big-btn btn-secondary" data-action="claim-profile">' +
        'Bring my record here</button></div></div>';

      slot.innerHTML = html;
    }).catch(function () { /* offline or waking up: local view stays */ });
  }

  function claimProfile() {
    var input = $('#claim-code');
    var code = input ? input.value.trim() : '';
    if (!code) { toast('Type your profile code first — it looks like K7QX-9M2P.'); return; }
    fetch(apiBase() + '/api/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: code, deviceId: deviceId(), name: S.name || 'Player' })
    }).then(function (r) { return r.json(); }).then(function (data) {
      if (data && data.ok) {
        toast('Welcome back! Your record now lives on this device.');
        renderProfile();
      } else {
        toast('That code did not match anyone. Double-check it and try again.');
      }
    }).catch(function () {
      toast('Could not reach the clubhouse. Try again in a moment.');
    });
  }

  function renderProfile() {
    S.screen = 'profile';
    var profile = loadProfile();
    var rows = Object.keys(profile.opponents).map(function (k) {
      return profile.opponents[k];
    }).sort(function (a, b) {
      return (b.w + b.l + b.d) - (a.w + a.l + a.d) || b.last - a.last;
    });
    var tw = 0, tl = 0, td = 0;
    rows.forEach(function (r) { tw += r.w; tl += r.l; td += r.d; });

    // On-device view first; the central record book replaces it when
    // it answers (same layout, plus form/colour/week analytics).
    var body = profileAnalyticsHTML({ w: tw, l: tl, d: td }, rows, null, null);
    var onRecord = S.profileTab !== 'settings';

    appEl.innerHTML = topBarHTML() +
      '<div class="card"><h1 class="center">My Profile</h1>' +
      '<div class="tabs" role="group" aria-label="Profile sections">' +
      '<button type="button" class="tab-btn' + (onRecord ? ' active' : '') +
      '" data-action="profile-tab" data-tab="record">My Record</button>' +
      '<button type="button" class="tab-btn' + (!onRecord ? ' active' : '') +
      '" data-action="profile-tab" data-tab="settings">Settings</button></div>' +
      '<div id="profile-record-panel"' + (onRecord ? '' : ' class="hidden"') + '>' +
      '<p class="center muted">This profile lives on this device, so it stays yours ' +
      'no matter what name you type when you join a game. ' +
      'Each family member is tracked by their own device too, so the record ' +
      'stays right even if they change their name.</p>' +
      '<div id="profile-body">' + body + '</div></div>' +
      '<div id="profile-settings-panel"' + (onRecord ? ' class="hidden"' : '') + '>' +
      boardThemePickerHTML() + '</div>' +
      '<div class="btn-row" style="justify-content:center">' +
      '<button type="button" class="big-btn btn-secondary" data-action="go-home">Back to Home</button>' +
      // Reset button removed 2026-12-14 (Jaylen): stats resets are done
      // by asking Milo, not from this screen. Old button kept commented:
      // (rows.length
      //   ? '<button type="button" class="big-btn btn-ghost" data-action="reset-profile">Reset my record</button>'
      //   : '') +
      '</div></div>';
    window.scrollTo(0, 0);
    renderProfileCentral();
  }

  function renderHome() {
    S.screen = 'home';
    S.orientationOverride = null;
    clearBoardTaps();
    var session = savedSession();
    var engineWarning = E ? '' :
      '<div class="banner bad">Oh no — the chess board itself did not load. Please refresh the page. ' +
      'If it keeps happening, tell whoever set up the club.</div>';

    var modeCards = Object.keys(MODE_INFO).map(function (mode) {
      var info = MODE_INFO[mode];
      return '<button type="button" class="mode-card" data-action="choose-mode" data-mode="' + mode + '">' +
        '<span class="mode-icon" aria-hidden="true">' + info.icon + '</span>' +
        '<span><span class="mode-name">' + esc(info.name) + '</span>' +
        '<span class="mode-desc">' + esc(info.desc) + '</span></span></button>';
    }).join('');

    appEl.innerHTML =
      '<div class="hero">' +
      '<div class="hero-piece" aria-hidden="true">♞</div>' +
      '<h1>Family Chess Club</h1>' +
      '<p class="tagline">Chess with the people you love — across the table or across the country.</p>' +
      '</div>' +
      engineWarning +
      '<div class="card">' +
      '<div class="field"><label for="name-input">Your name</label>' +
      '<input class="text-input" id="name-input" type="text" autocomplete="name" maxlength="24" ' +
      'placeholder="e.g. Grandpa" value="' + esc(S.name) + '"></div>' +
      '<p class="muted">This is the name family will see in games. We will remember it on this device.</p>' +
      '<div class="btn-row"><button type="button" class="big-btn btn-secondary" data-action="open-profile">My Profile — wins &amp; losses</button></div>' +
      '</div>' +
      (session
        ? '<div class="rejoin-banner"><p><strong>You have a game waiting.</strong></p>' +
          '<div class="btn-row"><button type="button" class="big-btn btn-primary" data-action="rejoin">Rejoin your game</button>' +
          '<button type="button" class="big-btn btn-ghost" data-action="forget-session">Forget it</button></div></div>'
        : '') +
      // Rooms lobby (Jaylen, 2026-12-24): no more codes. Open rooms are
      // listed right here with who is in them, and Join vs Watch are
      // separate buttons so watching never seats you in a game.
      // Old "Got a code?" box kept for reference:
      // '<div class="join-box"><h2>Got a code? Type it here</h2>...</div>'
      '<div class="rooms-box">' +
      '<h2>Rooms</h2>' +
      '<p class="muted">Games family has open right now. <strong>Join game</strong> takes a seat. ' +
      '<strong>Watch</strong> only watches — it never puts you in the game.</p>' +
      '<div id="rooms-list">' + roomsListHTML() + '</div>' +
      '<div class="btn-row"><button type="button" class="big-btn btn-ghost" data-action="refresh-rooms">Refresh rooms</button></div>' +
      '</div>' +
      dailyCardHTML() +
      '<h2 class="center">Or start a new room</h2>' +
      '<div class="mode-grid">' + modeCards + '</div>' +
      '<p class="footer-note">Every move asks you to confirm before it counts — no accidental taps. ' +
      'Take your time, have fun, and be kind to whoever loses.</p>';

    var nameInput = $('#name-input');
    if (nameInput) nameInput.addEventListener('change', readNameInput);
    startRoomsPolling();
    window.scrollTo(0, 0);
  }

  /* ----- Rooms lobby (2026-12-24, replaces room codes) ----- */

  function roomTimerWords(timerSec) {
    if (!timerSec) return 'No timer';
    return (timerSec / 60) + ' minutes each';
  }

  function roomNamesHTML(people) {
    return (people || []).map(function (person) {
      return esc(person.name) + (person.connected ? '' : ' (away)');
    }).join(', ');
  }

  function roomsListHTML() {
    if (S.rooms.error && !S.rooms.list) {
      return '<p class="muted center">We could not reach the clubhouse yet. ' +
        'It may still be waking up — tap Refresh rooms in a moment.</p>';
    }
    if (!S.rooms.list) {
      return '<p class="muted center">Looking for open rooms… ' +
        '(the first look of the day can take up to a minute while the clubhouse wakes up)</p>';
    }
    if (!S.rooms.list.length) {
      return '<p class="muted center"><strong>No rooms open right now.</strong><br>' +
        'Start one below and family will see it here.</p>';
    }
    return S.rooms.list.map(function (room) {
      var info = MODE_INFO[room.mode] || MODE_INFO.duel;
      var playersLine = '<strong>Players ' + room.seatedCount + '/' + room.seatedMax + ':</strong> ' +
        (room.players && room.players.length ? roomNamesHTML(room.players) : 'nobody yet');
      var watchLine = room.watcherCount
        ? '<br><strong>Watching (' + room.watcherCount + '):</strong> ' + roomNamesHTML(room.watchers)
        : '';
      var joinBtn = room.canJoin
        ? '<button type="button" class="big-btn btn-primary" data-action="room-join" data-room="' +
          esc(room.id) + '">Join game</button>'
        : '';
      var watchBtn = room.canWatch
        ? '<button type="button" class="big-btn btn-secondary" data-action="room-watch" data-room="' +
          esc(room.id) + '">Watch</button>'
        : '';
      var fullNote = room.canJoin ? '' :
        '<p class="muted room-full-note">No seat open — watching only.</p>';
      return '<div class="room-card">' +
        '<div class="room-head"><span class="mode-icon" aria-hidden="true">' + info.icon + '</span>' +
        '<span class="room-title"><span class="mode-name">' + esc(room.name) + '</span>' +
        '<span class="mode-desc">' + esc(room.modeLabel) + ' · ' + esc(roomTimerWords(room.timerSec)) +
        (room.chess960 ? ' · Chess960' : '') +
        (room.hostName ? ' · hosted by ' + esc(room.hostName) : '') + '</span></span>' +
        '<span class="room-status">' + esc(room.status) + '</span></div>' +
        '<p class="room-people">' + playersLine + watchLine + '</p>' +
        fullNote +
        '<div class="btn-row room-btns">' + joinBtn + watchBtn + '</div>' +
        '</div>';
    }).join('');
  }

  function paintRooms() {
    var el = $('#rooms-list');
    if (el && S.screen === 'home') el.innerHTML = roomsListHTML();
  }

  function fetchRooms() {
    return fetch(apiBase() + '/api/rooms')
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (data && data.ok && Array.isArray(data.rooms)) {
          S.rooms.list = data.rooms;
          S.rooms.error = false;
        } else {
          S.rooms.error = true;
        }
        paintRooms();
      })
      .catch(function () {
        S.rooms.error = true;
        paintRooms();
      });
  }

  function startRoomsPolling() {
    fetchRooms();
    if (S.rooms.timer) clearInterval(S.rooms.timer);
    S.rooms.timer = setInterval(function () {
      if (S.screen !== 'home') {
        clearInterval(S.rooms.timer);
        S.rooms.timer = null;
        return;
      }
      fetchRooms();
    }, 4000);
  }

  function joinRoom(roomId, intent) {
    var name = requireName();
    if (!name) return;
    startOnline({
      type: 'join', code: roomId, intent: intent,
      name: name, deviceId: deviceId()
    });
  }

  function toggleGroupHTML(label, group, choices, current) {
    return '<div class="field"><label>' + esc(label) + '</label><div class="toggle-row" role="group" aria-label="' + esc(label) + '">' +
      choices.map(function (choice) {
        var active = String(choice.value) === String(current);
        return '<button type="button" class="toggle-btn' + (active ? ' active' : '') +
          '" data-opt-group="' + group + '" data-opt-value="' + esc(choice.value) +
          '" aria-pressed="' + (active ? 'true' : 'false') + '">' + esc(choice.label) +
          (choice.sub ? '<small>' + esc(choice.sub) + '</small>' : '') + '</button>';
      }).join('') + '</div></div>';
  }

  var TIMER_CHOICES = [
    { value: 300, label: '5 minutes', sub: 'quick game' },
    { value: 600, label: '10 minutes', sub: 'relaxed' },
    { value: 0, label: 'No timer', sub: 'take all day' }
  ];

  function renderOptions(mode) {
    S.screen = 'options';
    S.options.mode = mode;
    var o = S.options;
    var info = MODE_INFO[mode];
    var isOnline = ['duel', 'koth', 'tournament', 'roundrobin'].indexOf(mode) !== -1;
    var body = '';

    if (mode === 'puzzle') {
      body = '<p>You get <strong>3 minutes</strong>. Each puzzle is a position where White — that is you — ' +
        'can force checkmate in 1, 2, or 3 moves, or win material with a tactic like a fork or a pin. ' +
        'Opening, middlegame, and endgame puzzles are all mixed in.</p>' +
        '<p>Find the winning move, tap <strong>Confirm Move</strong> (or double-tap the board), and the next puzzle appears. ' +
        'Wrong guesses cost you time, not points. Stuck? The Hint button helps.</p>' +
        '<p>Prefer one a day? The <strong>Daily Puzzle</strong> is on the home screen — timed, first try counts, fastest family member wins the day.</p>' +
        '<div class="btn-row"><button type="button" class="big-btn btn-primary" data-action="start-puzzle">Start Puzzle Rush</button></div>';
    } else {
      if (mode === 'computer') {
        body += toggleGroupHTML('How strong should the computer be?', 'difficulty', [
          { value: 'easy', label: 'Easy', sub: 'still learning' },
          { value: 'medium', label: 'Medium', sub: 'a fair fight' },
          { value: 'hard', label: 'Hard', sub: 'bring your best' }
        ], o.difficulty);
        body += toggleGroupHTML('Which color do you want?', 'color', [
          { value: 'white', label: 'White', sub: 'you move first' },
          { value: 'black', label: 'Black', sub: 'computer starts' },
          { value: 'random', label: 'Surprise me', sub: 'coin flip' }
        ], o.color);
      }
      if (mode === 'duel') {
        body += toggleGroupHTML('Which color do you want?', 'color', [
          { value: 'white', label: 'White', sub: 'you move first' },
          { value: 'black', label: 'Black', sub: 'they start' },
          { value: 'random', label: 'Surprise me', sub: 'coin flip' }
        ], o.color);
        body += toggleGroupHTML('Clocks — want to even things up?', 'handicap', [
          { value: 'none', label: 'Fair clocks', sub: 'same time each' },
          { value: 'hostLess', label: 'Give them more time', sub: 'you get less' },
          { value: 'guestLess', label: 'Give me more time', sub: 'they get less' }
        ], o.handicap);
        body += '<label class="check-row"><input type="checkbox" id="opt-chess960"' +
          (o.chess960 ? ' checked' : '') + '> <span>Chess960 — the back-row pieces start shuffled. ' +
          'A fun twist once normal chess feels easy.</span></label>';
      }
      if (mode === 'pass') {
        body += '<div class="field"><label for="pass-white">White player name</label>' +
          '<input class="text-input" id="pass-white" type="text" maxlength="24" placeholder="White" value="' + esc(o.passWhite) + '"></div>' +
          '<div class="field"><label for="pass-black">Black player name</label>' +
          '<input class="text-input" id="pass-black" type="text" maxlength="24" placeholder="Black" value="' + esc(o.passBlack) + '"></div>' +
          '<label class="check-row"><input type="checkbox" id="opt-flip-pass"' +
          (o.flipPass ? ' checked' : '') + '> <span>Flip the board each turn, so it always faces the player who is moving.</span></label>';
      }
      body += toggleGroupHTML('Timer — how long does each player get for the whole game?', 'timerSec', TIMER_CHOICES, o.timerSec);

      if (mode === 'tournament') {
        body += '<p class="muted">Your room will show on the home screen for family to join. The game starts when 4 players have joined ' +
          'and you tap Start. Losers can watch the final.</p>';
      } else if (mode === 'roundrobin') {
        body += '<p class="muted">Your room will show on the home screen for family to join. Best with 3–6 players. ' +
          'When everyone is in, tap Start. Win = 1 point, draw = half a point.</p>';
      } else if (mode === 'koth') {
        body += '<p class="muted">Your room will show on the home screen for family to join. The first two players start right away; ' +
          'everyone else lines up and watches. Winner stays on!</p>';
      } else if (mode === 'duel') {
        body += '<p class="muted">Your room will show on the home screen — your opponent taps Join game. ' +
          'The game starts as soon as they join.</p>';
      }

      var startLabel = isOnline ? 'Make my room'
        : (mode === 'computer' ? 'Start game' : 'Start — White to move');
      body += '<div class="btn-row">' +
        '<button type="button" class="big-btn btn-secondary" data-action="go-home">Back</button>' +
        '<button type="button" class="big-btn btn-primary" data-action="start-from-options">' + startLabel + '</button>' +
        '</div>';
    }

    appEl.innerHTML = topBarHTML() +
      '<div class="card"><h1>' + esc(info.name) + '</h1>' +
      '<p class="muted">' + esc(info.desc) + '</p>' + body + '</div>';

    $$('[data-opt-group]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        savePassNames();
        var group = btn.dataset.optGroup;
        var value = btn.dataset.optValue;
        S.options[group] = group === 'timerSec' ? parseInt(value, 10) : value;
        renderOptions(mode);
      });
    });
    var c960 = $('#opt-chess960');
    if (c960) c960.addEventListener('change', function () { S.options.chess960 = c960.checked; });
    var flip = $('#opt-flip-pass');
    if (flip) flip.addEventListener('change', function () { S.options.flipPass = flip.checked; });
    window.scrollTo(0, 0);
  }

  function savePassNames() {
    var w = $('#pass-white'), b = $('#pass-black');
    if (w) S.options.passWhite = w.value.trim().slice(0, 24);
    if (b) S.options.passBlack = b.value.trim().slice(0, 24);
  }

  /* ---------- How to Play ---------- */

  function miniDiagram(piece, dots, captures) {
    var cells = '';
    for (var row = 0; row < 5; row++) {
      for (var col = 0; col < 5; col++) {
        var dx = col - 2, dy = row - 2;
        var cls = 'mini-cell ' + (((col + row) % 2 === 0) ? 'light' : 'dark');
        var content = '';
        if (dx === 0 && dy === 0) {
          content = '<span class="piece white">' + pieceImg(piece, 'mini-img') + '</span>';
        } else if (captures && captures.some(function (d) { return d[0] === dx && d[1] === dy; })) {
          content = '<span class="mini-x" aria-hidden="true">×</span>';
        } else if (dots.some(function (d) { return d[0] === dx && d[1] === dy; })) {
          content = '<span class="mini-dot" aria-hidden="true"></span>';
        }
        cells += '<div class="' + cls + '">' + content + '</div>';
      }
    }
    return '<div class="mini-grid" aria-hidden="true">' + cells + '</div>';
  }

  function lineDots(directions, steps) {
    var out = [];
    directions.forEach(function (d) {
      for (var i = 1; i <= steps; i++) {
        var x = d[0] * i, y = d[1] * i;
        if (Math.abs(x) <= 2 && Math.abs(y) <= 2) out.push([x, y]);
      }
    });
    return out;
  }

  function renderHowTo() {
    S.screen = 'howto';
    var diag = [[1,1],[1,-1],[-1,1],[-1,-1]];
    var straight = [[1,0],[-1,0],[0,1],[0,-1]];
    var pieces = [
      { piece: 'P', title: 'Pawn — the little foot soldier',
        dots: [[0,-1],[0,-2]], captures: [[-1,-1],[1,-1]],
        text: 'Pawns march straight forward one square (two squares on their very first move). ' +
          'But they capture diagonally — the red × squares. If a pawn reaches the far end of the board, ' +
          'it turns into a queen (or rook, bishop, or knight). That is called promotion, and it is a big deal.' },
      { piece: 'N', title: 'Knight — the horse that jumps',
        dots: [[1,-2],[2,-1],[2,1],[1,2],[-1,2],[-2,1],[-2,-1],[-1,-2]], captures: [],
        text: 'Knights move in an L shape: two squares one way, then one square to the side. ' +
          'They are the only piece that can jump over others. Sneaky and wonderful.' },
      { piece: 'B', title: 'Bishop — the diagonal slider',
        dots: lineDots(diag, 2), captures: [],
        text: 'Bishops glide diagonally as far as the path is clear. Each bishop stays on its own color forever.' },
      { piece: 'R', title: 'Rook — the castle tower',
        dots: lineDots(straight, 2), captures: [],
        text: 'Rooks charge straight up, down, left, and right as far as the path is clear. Very strong, especially near the end.' },
      { piece: 'Q', title: 'Queen — the most powerful piece',
        dots: lineDots(diag.concat(straight), 2), captures: [],
        text: 'The queen moves like a rook and a bishop combined — any direction, any distance. ' +
          'Protect yours, and watch out for theirs.' },
      { piece: 'K', title: 'King — the one you protect',
        dots: lineDots(diag.concat(straight), 1), captures: [],
        text: 'The king moves one square in any direction. He is not strong, but he is everything: ' +
          'if he cannot escape, the game is over.' }
    ];

    var pieceRows = pieces.map(function (p) {
      return '<div class="piece-row">' + miniDiagram(p.piece, p.dots, p.captures) +
        '<div class="piece-text"><h3>' + esc(p.title) + '</h3><p>' + esc(p.text) + '</p></div></div>';
    }).join('');

    appEl.innerHTML = topBarHTML() +
      '<div class="howto">' +
      '<div class="card"><h1>How to Play</h1>' +
      '<p>Chess is a game for two players. <strong>White always moves first.</strong> ' +
      'On your turn, move one of your pieces. If you land on an opponent piece, you capture it — it leaves the board.</p>' +
      '<h2>The goal</h2>' +
      '<p>The goal is <strong>checkmate</strong>: trap the other king so he is under attack and has no safe move. ' +
      'You never actually capture the king — the game ends the moment he is trapped.</p>' +
      '<h2>Three words to know</h2>' +
      '<p><strong>Check</strong> — your king is under attack right now. You must get him safe on this move: ' +
      'move the king, block the attack, or capture the attacker.</p>' +
      '<p><strong>Checkmate</strong> — your king is in check and nothing can save him. The other player wins.</p>' +
      '<p><strong>Stalemate</strong> — it is your turn, you are <em>not</em> in check, but you have no legal move at all. ' +
      'That is a draw (a tie), even if you are losing badly. A famous escape hatch!</p>' +
      '<p class="muted">Games can also end in a draw if both players agree, if neither side has enough pieces left to mate, ' +
      'or if the same position keeps repeating. The club will tell you in plain words when it happens.</p>' +
      '</div>' +

      '<div class="card"><h2>How each piece moves</h2>' +
      '<p class="muted">Dots show where the piece in the middle can go. Pieces cannot jump over others (except the knight), ' +
      'and cannot land on their own pieces.</p>' + pieceRows +
      '<h3>Two special moves</h3>' +
      '<p><strong>Castling</strong> — once per game, your king and a rook can swap toward each other to tuck the king safely ' +
      'in the corner. Tap your king, and if castling is allowed you will see the destination dotted.</p>' +
      '<p><strong>En passant</strong> — a rare pawn capture with a French name. If it ever comes up, the dots will show it. ' +
      'Do not worry about memorizing it.</p>' +
      '</div>' +

      '<div class="card"><h2>Playing with family here</h2>' +
      '<h3>Rooms</h3>' +
      '<p>When you start an online game, your <strong>room</strong> shows up on the home screen with ' +
      'the game type and who has joined. Family taps <strong>Join game</strong> to take a seat, or ' +
      '<strong>Watch</strong> to just watch — watching never puts you in the game. ' +
      'No codes, no accounts, no passwords.</p>' +
      '<p>If your connection drops mid-game, do not panic — reopen the page and tap <strong>Rejoin your game</strong>. ' +
      'Your seat is saved.</p>' +
      '<h3>The ways to play</h3>' +
      '<p><strong>Play a Friend</strong> — one game, two players.</p>' +
      '<p><strong>King of the Hill</strong> — winner stays on the board, loser goes to the back of the line. ' +
      'Great when the whole family is around.</p>' +
      '<p><strong>Tournament</strong> — 4 players: two semi-finals, winners meet in the final.</p>' +
      '<p><strong>Round Robin League</strong> — everybody plays everybody once. Points add up in the standings.</p>' +
      '<p><strong>Play the Computer</strong> — practice alone, from gentle to tough.</p>' +
      '<p><strong>Pass &amp; Play</strong> — two people sharing one phone or tablet.</p>' +
      '<p><strong>Daily Puzzle</strong> — one puzzle a day, the same for the whole family. ' +
      'Your first try is timed from the moment you open it (leaving and coming back does not stop the clock), ' +
      'and the fastest solve tops the day\'s leaderboard. ' +
      'Solve it to build your streak.</p>' +
      '<p><strong>Puzzle Rush</strong> — 3 minutes to solve as many puzzles as you can: checkmates ' +
      'and win-material tactics.</p>' +
      '<h3>Timers</h3>' +
      '<p>Each player gets their own clock for the whole game — 5 minutes, 10 minutes, or no timer at all. ' +
      'Your clock only runs on your turn. If your time runs out, you lose, so keep an eye on it when it turns red. ' +
      'New players: pick 10 minutes or No timer and relax.</p>' +
      '<h3>No accidental moves</h3>' +
      '<p>Tap a piece to see its dots, then tap a dotted square — or just drag the piece there — to preview the move, then tap the big green ' +
      '<strong>Confirm Move</strong> button. Nothing counts until you confirm. Fat fingers welcome.</p>' +
      '<h3>Plan on their turn</h3>' +
      '<p>You can tap or pick up your pieces while you wait, to see where they can go. ' +
      'Drop a piece on a dotted square to <strong>premove</strong> — it plays the instant your turn starts. ' +
      'Or keep holding it and drop it when your turn begins; that way you see their move first.</p>' +
      '<h3>Look back at earlier moves</h3>' +
      '<p>The <strong>◀ Prev</strong> and <strong>Next ▶</strong> buttons under the board step through the game so far, ' +
      'even while it is still going. Tap <strong>● Live</strong> to jump back to the real position. ' +
      'On a keyboard, the ← and → arrow keys work too.</p>' +
      '<div class="btn-row"><button type="button" class="big-btn btn-primary" data-action="go-home">Back to the clubhouse</button></div>' +
      '</div></div>';
    window.scrollTo(0, 0);
  }

  /* ----------------------------------------------------------
     5. Playing online
     One WebSocket to the clubhouse server. We send small JSON
     messages; the server sends back the whole room state and
     we redraw. If the connection drops, we quietly reconnect
     and rejoin with our saved token.
     ---------------------------------------------------------- */

  function onlineSend(obj) {
    var ws = S.online.ws;
    if (ws && ws.readyState === 1) {
      try { ws.send(JSON.stringify(obj)); return true; } catch (e) { /* fall through */ }
    }
    toast('Connection hiccup — give it a second and try again.');
    return false;
  }

  function startOnline(pendingMessage) {
    var o = S.online;
    o.wantConnected = true;
    o.joined = false;
    o.state = null;
    o.pending = pendingMessage;
    o.connectDeadline = Date.now() + 90000;
    o.reconnectDelayMs = 1000;
    o.awaitingJoin = false;
    o.connectFailedShown = false;
    o.opponentAwaySince = null;
    o.spectateGameId = null;
    S.screen = 'online';
    S.orientationOverride = null;
    renderConnecting('Connecting to the clubhouse…');
    connectSocket();
  }

  function connectSocket() {
    var o = S.online;
    if (!o.wantConnected) return;
    if (o.ws && (o.ws.readyState === 0 || o.ws.readyState === 1)) return;

    var ws;
    try {
      ws = new WebSocket(serverUrl());
    } catch (e) {
      scheduleReconnect();
      return;
    }
    o.ws = ws;

    // The free server naps when nobody is playing. If it takes more
    // than a moment to answer, explain instead of leaving a blank stare.
    if (o.wakeTimer) clearTimeout(o.wakeTimer);
    o.wakeTimer = setTimeout(function () {
      if (o.wantConnected && !o.joined && ws.readyState !== 1) {
        showOverlay(
          '<div class="spinner" aria-hidden="true"></div>' +
          '<div class="overlay-big">Waking up the clubhouse…</div>' +
          '<p>The first game of the day can take up to a minute while the lights come on. Hang tight!</p>' +
          '<button type="button" class="big-btn btn-secondary" id="wake-cancel">Cancel</button>');
        var cancel = $('#wake-cancel');
        if (cancel) cancel.addEventListener('click', function () { leaveOnline(false); });
      }
    }, 1500);

    ws.onopen = function () {
      if (o.wakeTimer) clearTimeout(o.wakeTimer);
      hideOverlay();
      o.reconnectDelayMs = 1000;
      if (o.pending) {
        o.awaitingJoin = true;
        try { ws.send(JSON.stringify(o.pending)); } catch (e) { /* onclose will retry */ }
      } else if (o.code && o.token) {
        o.awaitingJoin = true;
        try { ws.send(JSON.stringify({ type: 'rejoin', code: o.code, token: o.token })); } catch (e) { /* retry */ }
      }
      if (o.joined && S.screen === 'online') renderOnline();
    };

    ws.onmessage = function (ev) {
      var msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      handleOnlineMessage(msg);
    };

    ws.onerror = function () { /* onclose follows and handles retry */ };

    ws.onclose = function () {
      if (o.wakeTimer) clearTimeout(o.wakeTimer);
      if (o.ws === ws) o.ws = null;
      if (!o.wantConnected) return;
      if (!o.joined && Date.now() > o.connectDeadline) {
        showConnectFailed();
        return;
      }
      if (o.joined && S.screen === 'online') renderOnline(); // shows Reconnecting banner
      scheduleReconnect();
    };
  }

  function scheduleReconnect() {
    var o = S.online;
    if (!o.wantConnected || o.reconnectTimer) return;
    var delay = o.joined ? o.reconnectDelayMs : 2500;
    o.reconnectTimer = setTimeout(function () {
      o.reconnectTimer = null;
      connectSocket();
    }, delay);
    o.reconnectDelayMs = Math.min(o.reconnectDelayMs * 2, 10000);
  }

  function showConnectFailed() {
    showOverlay(
      '<div class="overlay-big">We could not reach the clubhouse</div>' +
      '<p>The server may still be waking up, or the internet may be having a moment. ' +
      'Check your connection and try again.</p>' +
      '<div class="btn-row" style="justify-content:center">' +
      '<button type="button" class="big-btn btn-secondary" id="connect-home">Back home</button>' +
      '<button type="button" class="big-btn btn-primary" id="connect-retry">Try again</button>' +
      '</div>');
    var retry = $('#connect-retry'), home = $('#connect-home');
    if (retry) retry.addEventListener('click', function () {
      hideOverlay();
      S.online.connectFailedShown = false;
      S.online.connectDeadline = Date.now() + 90000;
      S.online.reconnectDelayMs = 1000;
      renderConnecting('Connecting to the clubhouse…');
      connectSocket();
    });
    if (home) home.addEventListener('click', function () { leaveOnline(false); });
  }

  function handleOnlineMessage(msg) {
    var o = S.online;
    if (msg.type === 'error') {
      var message = msg.message || 'Something went wrong. Please try again.';
      if (!o.joined || o.awaitingJoin) {
        // Bad code, full room, game already started, or our saved seat
        // is gone. Stop trying, go home, and say why in plain words.
        // Only forget the saved session if this was a rejoin attempt.
        var wasRejoin = (o.pending && o.pending.type === 'rejoin') ||
          (o.joined && o.awaitingJoin);
        leaveOnline(wasRejoin);
        toast(message);
      } else {
        toast(message);
      }
      return;
    }
    if (msg.type === 'joined') {
      o.joined = true;
      o.awaitingJoin = false;
      o.pending = null;
      o.code = msg.code || o.code;
      o.playerId = msg.playerId || o.playerId;
      o.token = msg.token || o.token;
      if (o.code && o.token) {
        store('fc-session', JSON.stringify({ code: o.code, token: o.token, playerId: o.playerId }));
      }
      if (msg.state) acceptOnlineState(msg.state);
      hideOverlay();
      renderOnline();
      return;
    }
    if (msg.type === 'state' && msg.state) {
      if (o.awaitingJoin) { o.awaitingJoin = false; o.joined = true; hideOverlay(); }
      acceptOnlineState(msg.state);
      if (S.screen === 'online') renderOnline();
    }
  }

  function acceptOnlineState(state) {
    var o = S.online;
    o.state = state;
    recordProfileResults(state);
    if (state.code) o.code = state.code;
    if (state.serverNow) o.clockOffsetMs = state.serverNow - Date.now();
    // Track how long our opponent has been disconnected (for Claim win).
    var myGame = myActiveGame(state);
    var opponent = null;
    if (myGame) {
      var oppId = myGame.whiteId === o.playerId ? myGame.blackId : myGame.whiteId;
      opponent = playerById(state, oppId);
    }
    if (opponent && !opponent.connected) {
      if (!o.opponentAwaySince) o.opponentAwaySince = Date.now();
    } else {
      o.opponentAwaySince = null;
    }
  }

  // clearSession=false keeps the saved seat (e.g. cancelling a connect,
  // or a failed join with a typo'd code should not lose a real game).
  function leaveOnline(clearSession) {
    var o = S.online;
    var ws = o.ws;
    o.wantConnected = false;
    if (o.reconnectTimer) { clearTimeout(o.reconnectTimer); o.reconnectTimer = null; }
    if (o.wakeTimer) { clearTimeout(o.wakeTimer); o.wakeTimer = null; }
    if (ws && ws.readyState === 1) {
      try { ws.send(JSON.stringify({ type: 'leave' })); } catch (e) { /* closing anyway */ }
    }
    if (ws) { try { ws.close(); } catch (e) { /* ignore */ } }
    o.ws = null;
    o.joined = false;
    o.pending = null;
    o.state = null;
    o.code = null;
    o.token = null;
    o.playerId = null;
    o.opponentAwaySince = null;
    o.awaitingJoin = false;
    if (clearSession !== false) store('fc-session', null);
    hideOverlay();
    S.boardTheme = applyBoardTheme(S.boardTheme);
  renderHome();
  }

  function createOnlineGame() {
    var name = S.name || readNameInput();
    if (!name) {
      renderHome();
      toast('First, type your name at the top — so family knows who they are playing.');
      return;
    }
    var o = S.options;
    startOnline({
      type: 'create',
      mode: o.mode,
      name: name,
      deviceId: deviceId(),
      options: {
        timerSec: o.timerSec,
        color: o.mode === 'duel' ? o.color : 'random',
        chess960: o.mode === 'duel' ? !!o.chess960 : false,
        handicap: o.mode === 'duel' ? o.handicap : 'none'
      }
    });
  }

  // Old code-entry join, replaced by the rooms lobby 2026-12-24. Kept:
  // function joinWithCode() { ... read #join-code, startOnline join ... }
  // joinRoom(roomId, intent) above is the rooms version.

  function rejoinSaved() {
    var session = savedSession();
    if (!session) { renderHome(); return; }
    S.online.code = session.code;
    S.online.token = session.token;
    S.online.playerId = session.playerId || null;
    startOnline({ type: 'rejoin', code: session.code, token: session.token });
  }

  /* ----- Reading the room state ----- */

  // Button data attributes are always strings; hand the server back
  // the game id in whatever type it originally sent us.
  function resolveGameId(datasetValue) {
    var state = S.online.state;
    if (state) {
      var found = null;
      (state.games || []).forEach(function (g) {
        if (String(g.id) === String(datasetValue)) found = g.id;
      });
      if (found !== null) return found;
    }
    return datasetValue;
  }

  function playerById(state, id) {
    if (!state || !id) return null;
    var found = null;
    (state.players || []).forEach(function (p) { if (p.id === id) found = p; });
    return found;
  }
  function playerName(state, id) {
    var p = playerById(state, id);
    return p ? p.name : 'Waiting…';
  }
  function myGames(state) {
    return (state.games || []).filter(function (g) {
      return g.whiteId === S.online.playerId || g.blackId === S.online.playerId;
    });
  }
  function myActiveGame(state) {
    if (!state) return null;
    var mine = myGames(state).filter(function (g) { return g.status === 'active'; });
    return mine[0] || null;
  }
  function myWaitingGame(state) {
    var mine = myGames(state).filter(function (g) { return g.status === 'waiting'; });
    return mine[0] || null;
  }
  function activeGames(state) {
    return (state.games || []).filter(function (g) { return g.status === 'active'; });
  }

  function reasonWords(reason) {
    var r = String(reason || '').toLowerCase();
    if (r.indexOf('checkmate') !== -1 || r === 'mate') return 'checkmate';
    if (r.indexOf('stalemate') !== -1) return 'stalemate';
    if (r.indexOf('time') !== -1 || r.indexOf('flag') !== -1 || r.indexOf('clock') !== -1) return 'timeout';
    if (r.indexOf('resign') !== -1) return 'resign';
    if (r.indexOf('forfeit') !== -1 || r.indexOf('disconnect') !== -1 || r.indexOf('abandon') !== -1 || r.indexOf('left') !== -1) return 'forfeit';
    if (r.indexOf('repetition') !== -1) return 'repetition';
    if (r.indexOf('insufficient') !== -1 || r.indexOf('material') !== -1) return 'insufficient';
    if (r.indexOf('agreement') !== -1 || r.indexOf('agreed') !== -1) return 'agreement';
    if (r.indexOf('fifty') !== -1 || r.indexOf('50') !== -1) return 'fifty';
    return r;
  }

  // Plain-language result, e.g. "Checkmate! Jaylen wins"
  function resultHeadline(state, game) {
    var reason = reasonWords(game.reason);
    if (game.winnerId) {
      var winner = playerName(state, game.winnerId);
      var loserId = game.winnerId === game.whiteId ? game.blackId : game.whiteId;
      var loser = playerName(state, loserId);
      if (reason === 'checkmate') return 'Checkmate! ' + winner + ' wins';
      if (reason === 'timeout') return "Time's up — " + winner + ' wins';
      if (reason === 'resign') return winner + ' wins — ' + loser + ' resigned';
      if (reason === 'forfeit') return winner + ' wins — ' + loser + ' left the game';
      return winner + ' wins';
    }
    if (reason === 'stalemate') return 'Draw by stalemate';
    if (reason === 'repetition') return 'Draw — the same position kept repeating';
    if (reason === 'insufficient') return 'Draw — not enough pieces left to checkmate';
    if (reason === 'agreement') return 'Draw — both players agreed';
    if (reason === 'fifty') return 'Draw — 50 moves with no capture or pawn move';
    return "It's a draw";
  }

  function timerSummary(state) {
    var t = state.options && state.options.timerSec;
    if (!t) return 'No timer';
    return (t / 60) + ' minutes each';
  }

  function playersListHTML(state) {
    var rows = (state.players || []).map(function (p) {
      var badges = '';
      if (p.id === state.hostId) badges += ' <span class="host-badge">host</span>';
      if (p.id === S.online.playerId) badges += ' <span class="host-badge">you</span>';
      if (p.spectator) badges += ' <span class="host-badge">watching</span>';
      if (p.streak) badges += ' <span class="streak-badge">streak: ' + p.streak + '</span>';
      return '<li class="player-row">' +
        '<span class="' + (p.connected ? 'dot-connected' : 'dot-away') + '" aria-hidden="true"></span>' +
        '<span class="who">' + esc(p.name) + badges + '</span>' +
        '<span class="muted">' + (p.connected ? '' : 'away') + '</span></li>';
    }).join('');
    return '<ul class="player-list">' + rows + '</ul>';
  }

  function standingsHTML(state) {
    var players = (state.players || []).filter(function (p) { return !p.spectator; }).slice().sort(function (a, b) {
      return (b.points || 0) - (a.points || 0) || (b.wins || 0) - (a.wins || 0);
    });
    var rows = players.map(function (p, i) {
      return '<tr' + (p.id === S.online.playerId ? ' class="me"' : '') + '>' +
        '<td>' + (i + 1) + '. ' + esc(p.name) + (p.id === S.online.playerId ? ' (you)' : '') + '</td>' +
        '<td class="num"><strong>' + (p.points == null ? 0 : p.points) + '</strong></td>' +
        '<td class="num">' + (p.wins || 0) + '</td>' +
        '<td class="num">' + (p.draws || 0) + '</td>' +
        '<td class="num">' + (p.losses || 0) + '</td></tr>';
    }).join('');
    return '<div class="panel-card"><h3>Standings</h3>' +
      '<table class="standings"><tr><th>Player</th><th class="num">Points</th>' +
      '<th class="num">Won</th><th class="num">Drew</th><th class="num">Lost</th></tr>' +
      rows + '</table>' +
      '<p class="muted">Win = 1 point, draw = half a point.</p></div>';
  }

  function pairingLineHTML(state, game) {
    var result;
    if (game.status === 'finished') {
      result = game.winnerId ? esc(playerName(state, game.winnerId)) + ' won' : 'Draw';
    } else if (game.status === 'active') {
      result = 'Playing…';
    } else {
      result = 'Waiting';
    }
    return '<div class="pairing"><span>' +
      (game.label ? '<span class="pair-label">' + esc(game.label) + '</span>' : '') +
      esc(playerName(state, game.whiteId)) + ' <span class="muted">(White)</span> vs ' +
      esc(playerName(state, game.blackId)) + ' <span class="muted">(Black)</span></span>' +
      '<span class="pair-result">' + result + '</span></div>';
  }

  function bracketHTML(state) {
    var games = (state.games || []).slice();
    if (!games.length) return '';
    var rounds = {};
    games.forEach(function (g) {
      var r = g.round || 1;
      if (!rounds[r]) rounds[r] = [];
      rounds[r].push(g);
    });
    var roundNums = Object.keys(rounds).map(Number).sort(function (a, b) { return a - b; });
    var html = '<div class="panel-card"><h3>' +
      (state.mode === 'tournament' ? 'Tournament bracket' : 'Games') + '</h3>';
    roundNums.forEach(function (r) {
      var heading;
      if (state.mode === 'tournament') {
        heading = r === roundNums[roundNums.length - 1] && roundNums.length > 1 ? 'Final' : 'Semi-finals';
      } else {
        heading = 'Round ' + r;
      }
      html += '<h3>' + heading + '</h3>' +
        rounds[r].map(function (g) { return pairingLineHTML(state, g); }).join('');
    });
    return html + '</div>';
  }

  function queueHTML(state) {
    var queue = state.queue || [];
    var streaks = (state.players || []).filter(function (p) { return !p.spectator; }).slice()
      .sort(function (a, b) { return (b.streak || 0) - (a.streak || 0); });
    var queueRows = queue.length
      ? queue.map(function (id, i) {
          var p = playerById(state, id);
          return '<li class="player-row"><span class="who">' + (i + 1) + '. ' + esc(playerName(state, id)) +
            (id === S.online.playerId ? ' (you)' : '') + '</span>' +
            (p && p.streak ? '<span class="streak-badge">streak: ' + p.streak + '</span>' : '') + '</li>';
        }).join('')
      : '<li class="player-row"><span class="who muted">Nobody waiting right now.</span></li>';
    var streakRows = streaks.map(function (p) {
      return '<li class="player-row"><span class="who">' + esc(p.name) +
        (p.id === S.online.playerId ? ' (you)' : '') + '</span>' +
        '<span class="streak-badge">streak: ' + (p.streak || 0) + '</span></li>';
    }).join('');
    return '<div class="panel-card"><h3>Line for the board</h3>' +
      '<ul class="player-list">' + queueRows + '</ul>' +
      '<h3>Winning streaks</h3><ul class="player-list">' + streakRows + '</ul></div>';
  }

  function modePanelHTML(state) {
    if (state.mode === 'roundrobin') return standingsHTML(state) + bracketHTML(state);
    if (state.mode === 'tournament') return bracketHTML(state);
    if (state.mode === 'koth') return queueHTML(state);
    return '';
  }

  /* ----- Online screens ----- */

  function renderConnecting(message) {
    appEl.innerHTML = topBarHTML() +
      '<div class="card center"><div class="spinner" style="margin:10px auto" aria-hidden="true"></div>' +
      '<h2>' + esc(message) + '</h2>' +
      '<p class="muted">One moment…</p></div>';
  }

  function reconnectBannerHTML() {
    var o = S.online;
    if (o.joined && o.wantConnected && (!o.ws || o.ws.readyState !== 1)) {
      return '<div class="banner warn" role="status">Reconnecting… your seat is saved, hang tight.</div>';
    }
    return '';
  }

  function renderOnline() {
    var state = S.online.state;
    if (!state) { renderConnecting('Connecting to the clubhouse…'); return; }
    S.screen = 'online';

    if (state.phase === 'lobby') { renderLobby(state); return; }

    var mine = myActiveGame(state) || myWaitingGame(state);
    if (mine && state.phase === 'playing') { renderOnlineGame(state, mine); return; }

    // A finished duel stays on the board (result + Rematch), whether the
    // server calls the room 'playing' or 'finished'.
    if (state.mode === 'duel') {
      var myDone = myGames(state).filter(function (g) { return g.status === 'finished'; });
      if (myDone.length) { renderOnlineGame(state, myDone[myDone.length - 1]); return; }
    }

    var mePlayer = playerById(state, S.online.playerId);
    if (mePlayer && mePlayer.spectator && state.phase === 'playing' && state.mode !== 'duel') {
      renderSpectate(state, 'You are watching this game — you are not in it. Pull up a chair!');
      return;
    }
    if (state.mode === 'duel' && mePlayer && mePlayer.spectator) {
      var doneGames = (state.games || []).filter(function (g) { return g.status === 'finished'; });
      renderSpectate(state, doneGames.length && state.phase === 'finished'
        ? resultHeadline(state, doneGames[doneGames.length - 1]) + '. You are watching — if they rematch, the new game appears here.'
        : 'You are watching this game — pull up a chair!');
      return;
    }

    if (state.phase === 'finished') { renderOnlineFinished(state); return; }

    // Playing, but I'm not in a live game: spectate / sit out this round.
    var note = '';
    var myFinished = myGames(state).filter(function (g) { return g.status === 'finished'; });
    if (state.mode === 'koth') {
      note = myFinished.length
        ? resultHeadline(state, myFinished[myFinished.length - 1]) +
          '. You are in line — winner stays on, so watch and wait for your turn.'
        : 'You are in line for the board. Winner stays on!';
    } else if (state.mode === 'tournament') {
      note = myFinished.length
        ? resultHeadline(state, myFinished[myFinished.length - 1]) + '. Watch the rest of the tournament!'
        : 'Watch the tournament unfold.';
    } else if (state.mode === 'roundrobin') {
      note = "You're sitting out this round. Watch a game while you wait.";
    }
    renderSpectate(state, note);
  }

  function renderLobby(state) {
    var info = MODE_INFO[state.mode] || MODE_INFO.duel;
    var count = (state.players || []).filter(function (p) { return !p.spectator; }).length;
    var totalHere = (state.players || []).length;
    var meHere = playerById(state, S.online.playerId);
    var iAmWatching = !!(meHere && meHere.spectator);
    var isHost = state.hostId === S.online.playerId;
    var waitingText;
    if (state.mode === 'duel') {
      waitingText = count < 2
        ? 'Your room is on the home screen. The game starts the moment your opponent taps Join game. Family can tap Watch just to watch.'
        : 'Your opponent is here — starting…';
    } else if (state.mode === 'koth') {
      waitingText = count < 2
        ? 'Your room is on the home screen. The first two players start; everyone else lines up.'
        : 'Starting… winner stays on!';
    } else if (state.mode === 'tournament') {
      waitingText = count < 3
        ? 'Your room is on the home screen. Best with 4 players — ' + count + ' of 4 are here. (3 works too: one player gets a bye to the final.)'
        : count + ' players in. ' + (isHost ? 'Tap Start when everyone has arrived.' : 'Waiting for the host to start…');
    } else {
      waitingText = count < 3
        ? 'Your room is on the home screen. Best with 3–6 players.'
        : count + ' players in. ' + (isHost ? 'Tap Start when everyone has arrived.' : 'Waiting for the host to start…');
    }

    var startButton = '';
    if (isHost && (state.mode === 'tournament' || state.mode === 'roundrobin')) {
      var canStart = count >= 3;
      startButton = '<button type="button" class="big-btn btn-primary btn-block" data-action="start-online"' +
        (canStart ? '' : ' disabled') + '>Start the ' +
        (state.mode === 'tournament' ? 'tournament' : 'league') + '</button>' +
        (canStart ? '' : '<p class="muted center">The Start button wakes up when enough players have joined.</p>');
    }

    appEl.innerHTML = topBarHTML() + reconnectBannerHTML() +
      '<div class="card">' +
      '<h1 class="center">' + esc(info.name) + '</h1>' +
      '<p class="center muted">' + esc(timerSummary(state)) +
      (state.options && state.options.chess960 ? ' · Chess960 (shuffled back row)' : '') + '</p>' +
      // Old big-code display + Copy code button removed 2026-12-24 (rooms).
      '<p class="center"><strong>Your room:</strong></p>' +
      '<div class="room-big">' + esc(state.name || info.name) + '</div>' +
      '<p class="center muted">Family sees this room on the home screen — no code needed.</p>' +
      (iAmWatching ? '<p class="center"><strong>You are watching</strong> — you are not in this game.</p>' : '') +
      '<div class="btn-row">' +
      '<button type="button" class="big-btn btn-primary" data-action="share-room">Share with family</button>' +
      '</div>' +
      '<p class="center" style="margin-top:16px">' + esc(waitingText) + '</p>' +
      '<h3>Who is here (' + totalHere + ')</h3>' + playersListHTML(state) +
      startButton +
      '<div class="btn-row"><button type="button" class="big-btn btn-ghost" data-action="leave-online">Leave this game</button></div>' +
      '</div>';
    window.scrollTo(0, 0);
  }

  function copyText(text, doneMessage) {
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); toast(doneMessage); }
      catch (e) { toast('Copy did not work — here it is: ' + text); }
      document.body.removeChild(ta);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast(doneMessage); }, fallback);
    } else {
      fallback();
    }
  }

  function shareRoom() {
    var roomName = (S.online.state && S.online.state.name) || 'my room';
    var text = 'Come play chess with me at the Family Chess Club! ' +
      'Open the club, type your name, and tap Join game on "' + roomName + '" under Rooms.';
    if (navigator.share) {
      navigator.share({ title: 'Family Chess Club', text: text, url: window.location.href })
        .catch(function () { /* they closed the share sheet — fine */ });
    } else {
      copyText(text + ' ' + window.location.href, 'Invitation copied — paste it into a text to family.');
    }
  }

  // How much time is left on a color's clock in an online game, right now.
  function onlineClockMs(game, color) {
    if (!game || !game.clocksMs) return null;
    var ms = game.clocksMs[color];
    if (ms == null) return null;
    if (game.status === 'active' && game.clockRunning === color && game.clockUpdatedAt) {
      var serverNow = Date.now() + S.online.clockOffsetMs;
      ms -= (serverNow - game.clockUpdatedAt);
    }
    return Math.max(0, ms);
  }

  function myColorOf(game) {
    return game && game.whiteId === S.online.playerId ? 'w' : 'b';
  }

  function paintClock(el, ms, running) {
    if (!el) return;
    if (ms == null) {
      el.textContent = 'No timer';
      el.style.fontSize = '1rem';
      el.classList.remove('low', 'running');
      return;
    }
    el.style.fontSize = '';
    el.textContent = formatClock(ms);
    el.classList.toggle('running', !!running);
    el.classList.toggle('low', ms < 30000);
  }

  function updateOnlineClocks() {
    var state = S.online.state;
    if (!state || S.screen !== 'online') return;
    var gameId = S.online.displayGameId;
    var game = null;
    (state.games || []).forEach(function (g) { if (g.id === gameId) game = g; });
    if (!game) return;
    ['clock-top', 'clock-bottom'].forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      var color = el.dataset.clockColor;
      paintClock(el, onlineClockMs(game, color),
        game.status === 'active' && game.clockRunning === color);
    });
    // Crossing into the red turns Confirm off — refresh the hint line.
    var myMs = onlineClockMs(game, myColorOf(game));
    var instantNow = myMs != null && myMs < 30000;
    if (instantNow !== S.online._instantHint && !boardUI.preview) {
      S.online._instantHint = instantNow;
      // Guarded to the crossing only. Never full re-render while a
      // piece is selected or held — just repaint the hint.
      if (boardUI.selected == null && !dragState.active) renderOnline();
      else drawConfirmBar();
    }
    // Reveal the Claim win button once the opponent has been gone 2 minutes.
    if (S.online.opponentAwaySince &&
        Date.now() - S.online.opponentAwaySince >= 120000 &&
        !document.getElementById('claim-win-btn')) {
      renderOnline();
    }
  }

  function resultBannerHTML(state, game) {
    var votes = state.rematchVotes || [];
    var iVoted = votes.indexOf(S.online.playerId) !== -1;
    var theyVoted = votes.some(function (id) { return id !== S.online.playerId; });
    var buttons = '';
    if (state.mode === 'duel') {
      if (iVoted) {
        buttons += '<button type="button" class="big-btn btn-secondary" disabled>Waiting for your opponent to agree…</button>';
      } else {
        buttons += '<button type="button" class="big-btn btn-primary" data-action="rematch">' +
          (theyVoted ? 'Accept rematch!' : 'Rematch') + '</button>';
      }
    }
    buttons += '<button type="button" class="big-btn btn-secondary" data-action="leave-online">Back to Home</button>';
    var sub = '';
    if (state.mode === 'duel' && theyVoted && !iVoted) sub = '<div class="result-sub">Your opponent wants a rematch!</div>';
    return '<div class="result-banner" role="status">' +
      '<div class="result-big">' + esc(resultHeadline(state, game)) + '</div>' + sub +
      '<div class="btn-row" style="justify-content:center">' + buttons + '</div></div>';
  }

  function renderOnlineGame(state, game) {
    var me = S.online.playerId;
    var myColor = game.whiteId === me ? 'w' : 'b';
    var oppColor = myColor === 'w' ? 'b' : 'w';
    var oppId = myColor === 'w' ? game.blackId : game.whiteId;
    var myName = playerName(state, me);
    var oppName = playerName(state, oppId);
    var opponent = playerById(state, oppId);
    var position = parseFEN(game.fen) || freshState(game.chess960);
    var finished = game.status === 'finished';
    var waiting = game.status === 'waiting';
    var myTurn = !finished && !waiting && game.turn === myColor;

    // Premove execution: the instant our turn starts, play the queued
    // move if it is still legal; otherwise cancel it (Chess.com rules).
    if (S.online.premove && S.online.premove.gameId !== game.id) {
      S.online.premove = null;
    }
    if (myTurn && S.online.premove) {
      var pm = S.online.premove;
      S.online.premove = null;
      var pmPos = parseFEN(game.fen);
      var pmMove = null;
      if (pmPos) {
        legalMoves(pmPos, pm.from).forEach(function (m) {
          if (m.to === pm.to &&
              (!m.promotion || String(m.promotion).toLowerCase() === 'q')) pmMove = m;
        });
      }
      if (pmMove) {
        S.online._justPremoved = true;
        onlineSend({
          type: 'move', gameId: game.id, from: pm.from, to: pm.to,
          promotion: pmMove.promotion || undefined, premove: true
        });
      } else {
        toast('Premove cancelled — that move is no longer legal.');
      }
    }
    if (finished) S.online.premove = null;

    // Fire the alert once when the turn becomes ours (not on first
    // render of a game we just joined mid-turn, not after our premove).
    var turnKey = game.id + ':' + (game.moves ? game.moves.length : 0);
    if (myTurn && S.online._turnKey && S.online._turnKey !== turnKey &&
        !S.online._justPremoved) {
      turnAlert();
    }
    if (myTurn) S.online._turnKey = turnKey;
    S.online._justPremoved = false;
    S.online.displayGameId = game.id;

    // Turn banner removed 2026-12-14 — see gameSkeletonHTML. Old code kept:
    /*
    var banner;
    if (finished) {
      banner = '<div class="turn-banner">Game over</div>';
    } else if (waiting) {
      banner = '<div class="turn-banner">Next game: you vs ' + esc(oppName) + ' — starting soon…</div>';
    } else if (myTurn) {
      var lastSan = game.moves && game.moves.length
        ? game.moves[game.moves.length - 1] : null;
      banner = '<div class="turn-banner your-turn">● ' +
        (game.check ? 'Check! ' : '') + 'YOUR TURN, ' + esc(myName) +
        (lastSan ? '<div class="turn-sub">' + esc(oppName) + ' played ' +
          esc(lastSan) + '</div>' : '') + '</div>';
    } else {
      banner = '<div class="turn-banner">' +
        (game.check ? 'Check! ' : '') + 'Waiting for ' + esc(oppName) + '…</div>';
    }
    */
    var banner = '';

    var notices = reconnectBannerHTML();
    if (!finished && opponent && !opponent.connected && oppId) {
      notices += '<div class="banner warn">' + esc(oppName) +
        ' lost connection. Give them a moment to come back — their clock keeps running.';
      if (S.online.opponentAwaySince && Date.now() - S.online.opponentAwaySince >= 120000) {
        notices += '<div class="btn-row"><button type="button" class="big-btn btn-primary" ' +
          'id="claim-win-btn" data-action="claim-forfeit" data-game="' + esc(game.id) +
          '">Claim win</button></div>';
      }
      notices += '</div>';
    }
    if (!finished && game.drawOfferBy && game.drawOfferBy !== me) {
      notices += '<div class="banner info"><strong>' + esc(oppName) + ' offers a draw</strong> (a tie).' +
        '<div class="btn-row">' +
        '<button type="button" class="big-btn btn-primary" data-action="draw-accept" data-game="' + esc(game.id) + '">Accept draw</button>' +
        '<button type="button" class="big-btn btn-secondary" data-action="draw-decline" data-game="' + esc(game.id) + '">Keep playing</button>' +
        '</div></div>';
    } else if (!finished && game.drawOfferBy === me) {
      notices += '<div class="banner info">Draw offer sent — waiting for ' + esc(oppName) + ' to answer.</div>';
    }

    // "+2 minutes" request (online only — the other person decides).
    if (!finished && game.timeRequestBy && game.timeRequestBy !== me) {
      notices += '<div class="banner info"><strong>' + esc(oppName) +
        ' asks for +2 minutes</strong> on their clock.' +
        '<div class="btn-row">' +
        '<button type="button" class="big-btn btn-primary" data-action="time-accept" data-game="' + esc(game.id) + '">Give +2 minutes</button>' +
        '<button type="button" class="big-btn btn-secondary" data-action="time-decline" data-game="' + esc(game.id) + '">Decline</button>' +
        '</div></div>';
    } else if (!finished && game.timeRequestBy === me) {
      notices += '<div class="banner info">You asked for +2 minutes — ' +
        esc(oppName) + ' is deciding…' +
        '<div class="btn-row">' +
        '<button type="button" class="big-btn btn-secondary" data-action="time-cancel" data-game="' + esc(game.id) + '">Cancel request</button>' +
        '</div></div>';
    }
    // Toast once when a time request is answered (server stamps each
    // outcome with a sequence number). First sight of a game just marks
    // the current outcome as seen, so joining mid-game stays quiet.
    if (game.timeNotice) {
      var seenNotice = S.online._timeNoticeSeen;
      if (!seenNotice || seenNotice.gameId !== game.id) {
        S.online._timeNoticeSeen = { gameId: game.id, seq: game.timeNotice.seq };
      } else if (game.timeNotice.seq !== seenNotice.seq) {
        S.online._timeNoticeSeen = { gameId: game.id, seq: game.timeNotice.seq };
        var reqName = game.timeNotice.requesterId === me ? myName : oppName;
        if (game.timeNotice.kind === 'accepted') {
          toast('2 minutes added to ' + reqName + "'s clock.");
        } else if (game.timeNotice.kind === 'declined') {
          toast(game.timeNotice.requesterId === me
            ? oppName + ' declined the +2 minutes.'
            : 'You declined the +2 minutes.');
        } else if (game.timeNotice.kind === 'cancelled' &&
                   game.timeNotice.requesterId !== me) {
          toast(oppName + ' cancelled their +2 minutes request.');
        }
      }
    }
    if (state.message) {
      notices += '<div class="banner info">' + esc(state.message) + '</div>';
    }

    var cap = position ? capturedInfo(position) : { byWhite: [], byBlack: [], diff: 0 };
    function capturedFor(color) {
      var list = color === 'w' ? cap.byWhite : cap.byBlack;
      var diff = color === 'w' ? cap.diff : -cap.diff;
      return capturedRowHTML(list, color === 'w' ? 'b' : 'w', diff);
    }

    var sidePanel =
      '<div class="panel-card"><h3>Game</h3>' +
      '<p class="muted">' + esc(state.name || 'Family Chess') + ' · ' + esc(timerSummary(state)) +
      (game.chess960 ? ' · Chess960' : '') + '</p>' +
      settingsRowHTML() +
      (finished
        ? '<div class="btn-row"><button type="button" class="big-btn btn-primary" ' +
          'data-action="replay-current" data-game="' + esc(game.id) + '">▶ Watch replay</button></div>'
        :
        '<div class="btn-row">' +
        '<button type="button" class="big-btn btn-secondary" data-action="draw-offer" data-game="' + esc(game.id) + '">Offer draw</button>' +
        (state.options && state.options.timerSec && game.clocksMs && game.clocksMs[myColor] != null
          ? '<button type="button" class="big-btn btn-secondary" data-action="time-request" data-game="' + esc(game.id) + '"' +
            (game.timeRequestBy ? ' disabled' : '') + '>+2 minutes</button>'
          : '') +
        '<button type="button" class="big-btn btn-danger" data-action="resign-online" data-game="' + esc(game.id) + '">Resign</button>' +
        '</div>') +
      '<div class="btn-row"><button type="button" class="big-btn btn-ghost" data-action="leave-online">Leave game</button></div>' +
      '</div>' +
      '<div class="panel-card"><h3>Moves</h3>' + moveListHTML(game.moves) + '</div>' +
      modePanelHTML(state);

    appEl.innerHTML = topBarHTML() + notices +
      (finished ? resultBannerHTML(state, game) : '') +
      gameSkeletonHTML(banner, sidePanel);

    var orientation = S.orientationOverride || myColor;
    var topColor = orientation === 'w' ? 'b' : 'w';
    var bottomColor = orientation;
    function barFor(color, clockId) {
      var isMe = color === myColor;
      var name = isMe ? myName : oppName;
      var sub = colorWord(color) + (isMe ? ' · you' : '') +
        (!finished && game.check && game.turn === color ? ' · Check!' : '');
      return playerBarHTML(name, sub, clockId, color, capturedFor(color));
    }
    $('#bar-top').innerHTML = barFor(topColor, 'clock-top');
    $('#bar-bottom').innerHTML = barFor(bottomColor, 'clock-bottom');

    mountBoard($('#board-slot'), $('#confirm-slot'), {
      state: position,
      orientation: orientation,
      movable: myTurn ? myColor : null,
      yourTurn: myTurn,
      instantMove: function () {
        var ms = onlineClockMs(game, myColor);
        return myTurn && ms != null && ms < 30000;
      },
      // Planning/premove is always available on their turn now
      // (Jaylen, 2026-12-25), not just under 30 seconds.
      premoveColor: (!myTurn && !finished && !waiting) ? myColor : null,
      premove: S.online.premove,
      onPremove: function (from, to) {
        S.online.premove = { gameId: game.id, from: from, to: to };
        renderOnline();
      },
      onCancelPremove: function () {
        S.online.premove = null;
        renderOnline();
      },
      lastMove: game.lastMove || null,
      hintSq: null,
      gameKey: 'online:' + game.id,
      historySlot: $('#history-slot'),
      history: {
        key: 'online:' + game.id,
        sans: game.moves || [],
        startFen: game.startFen || null
      },
      contextKey: 'online:' + game.id + ':' + game.fen,
      onConfirm: function (move) {
        onlineSend({
          type: 'move', gameId: game.id,
          from: move.from, to: move.to,
          promotion: move.promotion || undefined
        });
      }
    });
    bindSettingsRow(function () {
      S.orientationOverride = (S.orientationOverride || myColor) === 'w' ? 'b' : 'w';
      renderOnline();
    });
    scrollMoveList();
    updateOnlineClocks();
  }

  function renderSpectate(state, note) {
    var games = activeGames(state);
    if (!games.length) games = (state.games || []).filter(function (g) { return g.status !== 'finished'; });
    if (!games.length && (state.games || []).length) games = [state.games[state.games.length - 1]];
    var selected = null;
    games.forEach(function (g) { if (String(g.id) === String(S.online.spectateGameId)) selected = g; });
    if (!selected) selected = games[0] || null;
    S.online.displayGameId = selected ? selected.id : null;

    var tabs = '';
    if (games.length > 1) {
      tabs = '<div class="tabs" role="group" aria-label="Choose a game to watch">' +
        games.map(function (g) {
          return '<button type="button" class="tab-btn' + (selected && g.id === selected.id ? ' active' : '') +
            '" data-action="spectate-tab" data-game="' + esc(g.id) + '">' +
            esc(g.label || (playerName(state, g.whiteId) + ' vs ' + playerName(state, g.blackId))) +
            '</button>';
        }).join('') + '</div>';
    }

    // Turn banner removed 2026-12-14 — see gameSkeletonHTML. Old code kept:
    /*
    var banner = '<div class="turn-banner">' +
      (selected
        ? esc(playerName(state, selected.whiteId)) + ' vs ' + esc(playerName(state, selected.blackId)) +
          (selected.status === 'active'
            ? ' — ' + esc(playerName(state, selected.turn === 'w' ? selected.whiteId : selected.blackId)) + ' to move'
            : selected.status === 'finished'
              ? ' — ' + esc(resultHeadline(state, selected))
              : ' — starting soon')
        : 'Waiting for the next game…') + '</div>';
    */
    var banner = '';

    var sidePanel =
      (selected ? '<div class="panel-card"><h3>Moves</h3>' + moveListHTML(selected.moves) + '</div>' : '') +
      modePanelHTML(state) +
      '<div class="panel-card"><h3>Who is here</h3>' + playersListHTML(state) +
      '<p class="muted">' + esc(state.name || 'Family Chess') + ' · ' + esc(timerSummary(state)) + '</p>' +
      settingsRowHTML() +
      '<div class="btn-row"><button type="button" class="big-btn btn-ghost" data-action="leave-online">Leave game</button></div>' +
      '</div>';

    appEl.innerHTML = topBarHTML() + reconnectBannerHTML() +
      (note ? '<div class="banner info">' + esc(note) + '</div>' : '') +
      (state.message ? '<div class="banner info">' + esc(state.message) + '</div>' : '') +
      tabs + gameSkeletonHTML(banner, sidePanel);

    if (selected) {
      var position = parseFEN(selected.fen) || freshState(selected.chess960);
      var cap = position ? capturedInfo(position) : { byWhite: [], byBlack: [], diff: 0 };
      var orientation = S.orientationOverride || 'w';
      var topColor = orientation === 'w' ? 'b' : 'w';
      function barFor(color, clockId) {
        var id = color === 'w' ? selected.whiteId : selected.blackId;
        var list = color === 'w' ? cap.byWhite : cap.byBlack;
        var diff = color === 'w' ? cap.diff : -cap.diff;
        return playerBarHTML(playerName(state, id), colorWord(color), clockId, color,
          capturedRowHTML(list, color === 'w' ? 'b' : 'w', diff));
      }
      $('#bar-top').innerHTML = barFor(topColor, 'clock-top');
      $('#bar-bottom').innerHTML = barFor(orientation, 'clock-bottom');
      mountBoard($('#board-slot'), $('#confirm-slot'), {
        state: position,
        orientation: orientation,
        movable: null,
        lastMove: selected.lastMove || null,
        hintSq: null,
        gameKey: 'spectate:' + selected.id,
        historySlot: $('#history-slot'),
      history: {
          key: 'spectate:' + selected.id,
          sans: selected.moves || [],
          startFen: selected.startFen || null
        },
        contextKey: 'spectate:' + selected.id + ':' + selected.fen,
        onConfirm: function () { /* watching only */ }
      });
    } else {
      $('#board-slot').innerHTML =
        '<div class="card center"><p>The next game will appear here in a moment.</p></div>';
    }
    bindSettingsRow(function () {
      S.orientationOverride = (S.orientationOverride || 'w') === 'w' ? 'b' : 'w';
      renderOnline();
    });
    scrollMoveList();
    updateOnlineClocks();
  }

  function renderOnlineFinished(state) {
    var mine = myGames(state);
    var lastMine = mine[mine.length - 1];

    if (state.mode === 'duel' && lastMine) {
      renderOnlineGame(state, lastMine);
      return;
    }

    var headline = 'Game over';
    var sub = '';
    if (state.championId) {
      headline = playerName(state, state.championId) + ' is the champion!';
      sub = state.championId === S.online.playerId
        ? 'That is you. Take a bow!' : 'Well played, everyone.';
    } else if (lastMine) {
      headline = resultHeadline(state, lastMine);
    }

    var votes = state.rematchVotes || [];
    var iVoted = votes.indexOf(S.online.playerId) !== -1;
    var meFinished = playerById(state, S.online.playerId);
    var rematchBtn = (meFinished && meFinished.spectator)
      ? ''
      : iVoted
      ? '<button type="button" class="big-btn btn-secondary" disabled>Waiting for the others to agree…</button>'
      : '<button type="button" class="big-btn btn-primary" data-action="rematch">Play again</button>';

    appEl.innerHTML = topBarHTML() + reconnectBannerHTML() +
      '<div class="result-banner" role="status">' +
      '<div class="result-big">' + esc(headline) + '</div>' +
      (sub ? '<div class="result-sub">' + esc(sub) + '</div>' : '') +
      '<div class="btn-row" style="justify-content:center">' + rematchBtn +
      '<button type="button" class="big-btn btn-secondary" data-action="leave-online">Back to Home</button>' +
      '</div></div>' +
      '<div style="max-width:680px;margin:0 auto">' +
      modePanelHTML(state) +
      '<div class="panel-card"><h3>Who played</h3>' + playersListHTML(state) + '</div>' +
      '</div>';
    window.scrollTo(0, 0);
  }

  /* ----------------------------------------------------------
     6. Playing on this device: vs the computer, pass & play.
     The computer brain is a small search (negamax + alpha-beta)
     over material + piece-square tables, right here in app.js.
     ---------------------------------------------------------- */

  function startLocal(kind) {
    if (!E) { toast('The chess board did not load — please refresh the page.'); return; }
    savePassNames();
    var o = S.options;
    var local = {
      kind: kind,
      state: freshState(false),
      names: { w: 'White', b: 'Black' },
      playerColor: 'w',
      difficulty: o.difficulty,
      timerSec: o.timerSec,
      clocksMs: o.timerSec ? { w: o.timerSec * 1000, b: o.timerSec * 1000 } : null,
      clockRunning: 'w',
      lastTickAt: Date.now(),
      moves: [],
      lastMove: null,
      premove: null, // {from,to} queued while the computer thinks
      over: false,
      headline: '',
      thinking: false,
      drawOfferBy: null,
      timeRequestBy: null,
      message: '',
      flipPass: o.flipPass,
      token: (S.local ? S.local.token + 1 : 1)
    };
    if (kind === 'computer') {
      var color = o.color === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : (o.color === 'black' ? 'b' : 'w');
      local.playerColor = color;
      var difficultyWord = o.difficulty.charAt(0).toUpperCase() + o.difficulty.slice(1);
      local.names[color] = S.name || 'You';
      local.names[color === 'w' ? 'b' : 'w'] = 'Computer (' + difficultyWord + ')';
    } else {
      local.names.w = o.passWhite || 'White';
      local.names.b = o.passBlack || 'Black';
    }
    S.local = local;
    S.screen = 'local';
    S.orientationOverride = null;
    clearBoardTaps();
    boardUI.contextKey = null;
    renderLocal();
    maybeComputerMove();
  }

  function settleLocalClock() {
    var local = S.local;
    if (!local || !local.clocksMs || local.over || !local.clockRunning) return;
    var now = Date.now();
    var elapsed = now - local.lastTickAt;
    local.lastTickAt = now;
    if (elapsed > 0) {
      local.clocksMs[local.clockRunning] = Math.max(0, local.clocksMs[local.clockRunning] - elapsed);
    }
    if (local.clocksMs[local.clockRunning] <= 0) {
      var winnerColor = local.clockRunning === 'w' ? 'b' : 'w';
      finishLocal("Time's up — " + local.names[winnerColor] + ' wins');
    }
  }

  function finishLocal(headline) {
    var local = S.local;
    if (!local || local.over) return;
    local.over = true;
    local.headline = headline;
    local.thinking = false;
    local.premove = null;
    local.drawOfferBy = null;
    local.timeRequestBy = null;
    renderLocal();
  }

  // After a move, did the game just end? Returns true if so.
  function localGameEnded(moverColor) {
    var local = S.local;
    var status = gameStatus(local.state);
    if (status.checkmate) {
      finishLocal('Checkmate! ' + local.names[moverColor] + ' wins');
      return true;
    }
    if (status.stalemate) { finishLocal('Draw by stalemate'); return true; }
    if (status.draw || status.over) {
      var reason = reasonWords(status.reason);
      if (reason === 'repetition') finishLocal('Draw — the same position kept repeating');
      else if (reason === 'insufficient') finishLocal('Draw — not enough pieces left to checkmate');
      else if (reason === 'fifty') finishLocal('Draw — 50 moves with no capture or pawn move');
      else finishLocal("It's a draw");
      return true;
    }
    return false;
  }

  function applyLocalMove(move) {
    var local = S.local;
    if (!local || local.over) return;
    settleLocalClock();
    if (local.over) return;
    var moverColor = local.state.turn;
    local.moves.push(moveSAN(local.state, move));
    local.state = applyMove(local.state, move);
    local.lastMove = { from: move.from, to: move.to };
    local.drawOfferBy = null;
    local.message = '';
    if (localGameEnded(moverColor)) return;
    local.clockRunning = local.state.turn;
    local.lastTickAt = Date.now();
    renderLocal();
    // Premove vs the computer (parity with online): the instant our
    // turn starts, play the queued move if still legal (auto-queen),
    // else cancel it. Same 0.1s cost as online premoves.
    if (local.kind === 'computer' && local.premove &&
        local.state.turn === local.playerColor && !local.over) {
      var pm = local.premove;
      local.premove = null;
      var pmMove = null;
      legalMoves(local.state, pm.from).forEach(function (m) {
        if (m.to === pm.to &&
            (!m.promotion || String(m.promotion).toLowerCase() === 'q')) pmMove = m;
      });
      if (pmMove) {
        if (local.clocksMs) {
          local.clocksMs[local.playerColor] =
            Math.max(0, local.clocksMs[local.playerColor] - 100);
        }
        applyLocalMove(pmMove);
        return;
      }
      toast('Premove cancelled — that move is no longer legal.');
      renderLocal();
    }
    maybeComputerMove();
  }

  function maybeComputerMove() {
    var local = S.local;
    if (!local || local.kind !== 'computer' || local.over) return;
    if (local.state.turn === local.playerColor) return;
    local.thinking = true;
    renderLocal();
    var token = local.token;
    setTimeout(function () {
      if (!S.local || S.local.token !== token || S.local.over) return;
      var move = chooseComputerMove(S.local.state, S.local.difficulty);
      S.local.thinking = false;
      if (move) applyLocalMove(move);
      else renderLocal();
    }, 450 + Math.random() * 450);
  }

  function updateLocalClocks() {
    var local = S.local;
    if (!local || S.screen !== 'local') return;
    settleLocalClock();
    if (!S.local || S.screen !== 'local') return; // flag fall re-rendered
    ['clock-top', 'clock-bottom'].forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      var color = el.dataset.clockColor;
      paintClock(el, local.clocksMs ? local.clocksMs[color] : null,
        !local.over && local.clockRunning === color);
    });
  }

  function renderLocal() {
    var local = S.local;
    if (!local) { renderHome(); return; }
    S.screen = 'local';
    var state = local.state;
    var status = gameStatus(state);

    var orientation;
    if (S.orientationOverride) orientation = S.orientationOverride;
    else if (local.kind === 'pass' && local.flipPass) orientation = state.turn;
    else if (local.kind === 'computer') orientation = local.playerColor;
    else orientation = 'w';
    var topColor = orientation === 'w' ? 'b' : 'w';

    // Turn banner removed 2026-12-14 — see gameSkeletonHTML. The green
    // border + sound/buzz still say "your turn". Old code kept:
    /*
    var banner;
    if (local.over) {
      banner = '<div class="turn-banner">Game over</div>';
    } else if (local.thinking) {
      banner = '<div class="turn-banner">Computer is thinking…</div>';
    } else if (local.kind === 'computer') {
      var lastLocalSan = local.moves && local.moves.length
        ? local.moves[local.moves.length - 1] : null;
      banner = state.turn === local.playerColor
        ? '<div class="turn-banner your-turn">● ' + (status.check ? 'Check! ' : '') +
          'YOUR TURN, ' + esc(local.names[local.playerColor]) +
          (lastLocalSan && local.moves.length > 1
            ? '<div class="turn-sub">Computer played ' + esc(lastLocalSan) + '</div>' : '') +
          '</div>'
        : '<div class="turn-banner">Waiting for the computer…</div>';
    } else {
      banner = '<div class="turn-banner your-turn">' + (status.check ? 'Check! ' : '') +
        colorWord(state.turn) + ' to move — ' + esc(local.names[state.turn]) + '</div>';
    }
    */
    var banner = '';
    // Same unmissable alert as online, once per computer reply.
    // (Kept live when the banner was removed — sound/buzz stay.)
    if (local.kind === 'computer' && !local.over &&
        state.turn === local.playerColor &&
        local._alertedAt !== local.moves.length && local.moves.length > 0) {
      local._alertedAt = local.moves.length;
      turnAlert();
    }

    var notices = '';
    if (local.message) notices += '<div class="banner info">' + esc(local.message) + '</div>';
    if (!local.over && local.kind === 'pass' && local.drawOfferBy) {
      var otherColor = local.drawOfferBy === 'w' ? 'b' : 'w';
      notices += '<div class="banner info"><strong>' + esc(local.names[local.drawOfferBy]) +
        ' offers a draw</strong> (a tie). ' + esc(local.names[otherColor]) + ', what do you say?' +
        '<div class="btn-row">' +
        '<button type="button" class="big-btn btn-primary" data-action="local-draw-accept">Accept draw</button>' +
        '<button type="button" class="big-btn btn-secondary" data-action="local-draw-decline">Keep playing</button>' +
        '</div></div>';
    }
    if (!local.over && local.kind === 'pass' && local.timeRequestBy) {
      var timeOther = local.timeRequestBy === 'w' ? 'b' : 'w';
      notices += '<div class="banner info"><strong>' + esc(local.names[local.timeRequestBy]) +
        ' asks for +2 minutes</strong> on their clock. ' + esc(local.names[timeOther]) +
        ', what do you say?' +
        '<div class="btn-row">' +
        '<button type="button" class="big-btn btn-primary" data-action="local-time-accept">Give +2 minutes</button>' +
        '<button type="button" class="big-btn btn-secondary" data-action="local-time-decline">Decline</button>' +
        '</div></div>';
    }

    var resultBanner = '';
    if (local.over) {
      resultBanner = '<div class="result-banner" role="status">' +
        '<div class="result-big">' + esc(local.headline) + '</div>' +
        '<div class="btn-row" style="justify-content:center">' +
        '<button type="button" class="big-btn btn-primary" data-action="local-play-again">Play again</button>' +
        (local.kind === 'computer'
          ? '<button type="button" class="big-btn btn-secondary" data-action="local-rematch-swap">Rematch — swap colors</button>'
          : '') +
        '<button type="button" class="big-btn btn-secondary" data-action="go-home">Back to Home</button>' +
        '</div></div>';
    }

    var cap = capturedInfo(state);
    function barFor(color, clockId) {
      var list = color === 'w' ? cap.byWhite : cap.byBlack;
      var diff = color === 'w' ? cap.diff : -cap.diff;
      var sub = colorWord(color);
      if (local.kind === 'computer' && color === local.playerColor) sub += ' · you';
      if (!local.over && status.check && state.turn === color) sub += ' · Check!';
      return playerBarHTML(local.names[color], sub, clockId, color,
        capturedRowHTML(list, color === 'w' ? 'b' : 'w', diff));
    }

    var extraSettings = local.kind === 'pass'
      ? '<label class="check-row"><input type="checkbox" id="flip-pass-toggle"' +
        (local.flipPass ? ' checked' : '') + '> Flip board each turn</label>'
      : '';

    var sidePanel =
      '<div class="panel-card"><h3>Game</h3>' +
      '<p class="muted">' + (local.kind === 'computer'
        ? 'Playing the computer · ' + esc(local.difficulty)
        : 'Pass &amp; play on this device') +
      ' · ' + (local.timerSec ? (local.timerSec / 60) + ' minutes each' : 'No timer') + '</p>' +
      settingsRowHTML(extraSettings) +
      (local.over ? '' :
        '<div class="btn-row">' +
        '<button type="button" class="big-btn btn-secondary" data-action="local-draw-offer">Offer draw</button>' +
        (local.timerSec
          ? '<button type="button" class="big-btn btn-secondary" data-action="local-time-request"' +
            (local.timeRequestBy ? ' disabled' : '') + '>+2 minutes</button>'
          : '') +
        '<button type="button" class="big-btn btn-danger" data-action="local-resign">Resign</button>' +
        '</div>') +
      '</div>' +
      '<div class="panel-card"><h3>Moves</h3>' + moveListHTML(local.moves) + '</div>';

    appEl.innerHTML = topBarHTML() + notices + resultBanner +
      gameSkeletonHTML(banner, sidePanel);
    $('#bar-top').innerHTML = barFor(topColor, 'clock-top');
    $('#bar-bottom').innerHTML = barFor(orientation, 'clock-bottom');

    var movable = null;
    if (!local.over && !local.thinking && !local.drawOfferBy) {
      movable = local.kind === 'pass' ? 'both'
        : (state.turn === local.playerColor ? local.playerColor : null);
    }
    mountBoard($('#board-slot'), $('#confirm-slot'), {
      state: state,
      orientation: orientation,
      movable: movable,
      yourTurn: !local.over && (local.kind !== 'computer' ||
        state.turn === local.playerColor),
      instantMove: function () {
        if (!local.clocksMs || local.over) return false;
        var ms = local.clocksMs[state.turn];
        return ms != null && ms < 30000;
      },
      // Vs Computer parity: plan/premove while it thinks. Pass & play
      // is movable:'both' already, so no premove there.
      premoveColor: (local.kind === 'computer' && !local.over &&
        state.turn !== local.playerColor) ? local.playerColor : null,
      premove: local.premove,
      onPremove: function (from, to) {
        local.premove = { from: from, to: to };
        renderLocal();
      },
      onCancelPremove: function () {
        local.premove = null;
        renderLocal();
      },
      lastMove: local.lastMove,
      hintSq: null,
      gameKey: 'local:' + local.token,
      historySlot: $('#history-slot'),
      history: {
        key: 'local:' + local.token,
        sans: local.moves,
        startFen: null
      },
      contextKey: 'local:' + local.token + ':' + local.moves.length + ':' + state.turn,
      onConfirm: function (move) { applyLocalMove(move); }
    });
    bindSettingsRow(function () {
      S.orientationOverride = orientation === 'w' ? 'b' : 'w';
      renderLocal();
    });
    var flipToggle = $('#flip-pass-toggle');
    if (flipToggle) flipToggle.addEventListener('change', function () {
      local.flipPass = flipToggle.checked;
      S.options.flipPass = flipToggle.checked;
      S.orientationOverride = null;
      renderLocal();
    });
    scrollMoveList();
    updateLocalClocks();
  }

  /* ----- The computer brain ----- */

  // Piece-square tables (from White's point of view, a8 first).
  // They nudge pieces toward good squares: pawns forward, knights central…
  var PST = {
    p: [0,0,0,0,0,0,0,0, 50,50,50,50,50,50,50,50, 10,10,20,30,30,20,10,10,
        5,5,10,25,25,10,5,5, 0,0,0,20,20,0,0,0, 5,-5,-10,0,0,-10,-5,5,
        5,10,10,-20,-20,10,10,5, 0,0,0,0,0,0,0,0],
    n: [-50,-40,-30,-30,-30,-30,-40,-50, -40,-20,0,0,0,0,-20,-40,
        -30,0,10,15,15,10,0,-30, -30,5,15,20,20,15,5,-30,
        -30,0,15,20,20,15,0,-30, -30,5,10,15,15,10,5,-30,
        -40,-20,0,5,5,0,-20,-40, -50,-40,-30,-30,-30,-30,-40,-50],
    b: [-20,-10,-10,-10,-10,-10,-10,-20, -10,0,0,0,0,0,0,-10,
        -10,0,5,10,10,5,0,-10, -10,5,5,10,10,5,5,-10,
        -10,0,10,10,10,10,0,-10, -10,10,10,10,10,10,10,-10,
        -10,5,0,0,0,0,5,-10, -20,-10,-10,-10,-10,-10,-10,-20],
    r: [0,0,0,0,0,0,0,0, 5,10,10,10,10,10,10,5, -5,0,0,0,0,0,0,-5,
        -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5,
        -5,0,0,0,0,0,0,-5, 0,0,0,5,5,0,0,0],
    q: [-20,-10,-10,-5,-5,-10,-10,-20, -10,0,0,0,0,0,0,-10,
        -10,0,5,5,5,5,0,-10, -5,0,5,5,5,5,0,-5, 0,0,5,5,5,5,0,-5,
        -10,5,5,5,5,5,0,-10, -10,0,5,0,0,0,0,-10, -20,-10,-10,-5,-5,-10,-10,-20],
    k: [-30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30,
        -30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30,
        -20,-30,-30,-40,-40,-30,-30,-20, -10,-20,-20,-20,-20,-20,-20,-10,
        20,20,0,0,0,0,20,20, 20,30,10,0,0,10,30,20]
  };

  function evaluate(state) { // positive = good for White, in centipawns
    var score = 0;
    for (var sq = 0; sq < 64; sq++) {
      var piece = state.board[sq];
      if (!piece) continue;
      var kind = piece.toLowerCase();
      var file = sq % 8, rank = Math.floor(sq / 8);
      var table = PST[kind];
      if (pieceColor(piece) === 'w') {
        score += PIECE_VALUES[kind] * 100 + (table ? table[(7 - rank) * 8 + file] : 0);
      } else {
        score -= PIECE_VALUES[kind] * 100 + (table ? table[rank * 8 + file] : 0);
      }
    }
    return score;
  }

  function orderedMoves(state, moves) {
    return moves.slice().sort(function (a, b) {
      function captureScore(m) {
        var victim = state.board[m.to];
        if (!victim && !m.ep) return m.promotion ? 900 : 0;
        var victimValue = m.ep ? 100 : PIECE_VALUES[victim.toLowerCase()] * 100;
        var attacker = state.board[m.from];
        var attackerValue = attacker ? PIECE_VALUES[attacker.toLowerCase()] * 10 : 0;
        return victimValue - attackerValue + (m.promotion ? 900 : 0);
      }
      return captureScore(b) - captureScore(a);
    });
  }

  function negamax(state, depth, alpha, beta, ply) {
    var moves = legalMoves(state);
    if (!moves.length) {
      return gameStatus(state).check ? -100000 + ply : 0; // checkmate or stalemate
    }
    if (state.halfmove >= 100) return 0;
    if (depth === 0) {
      return (state.turn === 'w' ? 1 : -1) * evaluate(state);
    }
    var best = -Infinity;
    var ordered = orderedMoves(state, moves);
    for (var i = 0; i < ordered.length; i++) {
      var score = -negamax(applyMove(state, ordered[i]), depth - 1, -beta, -alpha, ply + 1);
      if (score > best) best = score;
      if (best > alpha) alpha = best;
      if (alpha >= beta) break;
    }
    return best;
  }

  function chooseComputerMove(state, difficulty) {
    var moves = legalMoves(state);
    if (!moves.length) return null;
    var depth = difficulty === 'hard' ? 3 : difficulty === 'medium' ? 2 : 1;
    var noise = difficulty === 'hard' ? 0 : difficulty === 'medium' ? 30 : 160;

    // Easy sometimes just grabs a random move — everybody blunders while learning.
    if (difficulty === 'easy' && Math.random() < 0.3) {
      return moves[Math.floor(Math.random() * moves.length)];
    }
    var best = null, bestScore = -Infinity;
    var ordered = orderedMoves(state, moves);
    for (var i = 0; i < ordered.length; i++) {
      var score = -negamax(applyMove(state, ordered[i]), depth - 1, -Infinity, Infinity, 1);
      score += Math.random() * noise;
      if (score > bestScore) { bestScore = score; best = ordered[i]; }
    }
    return best;
  }

  /* ----------------------------------------------------------
     7. Puzzles — Puzzle Rush (3 minutes, as many as you can)
     and the Daily Puzzle (one a day, same for everyone, with a
     streak). Types: mate in 1/2/3 and win-material, across
     opening/middlegame/endgame. Entry format: see puzzles.js.
     Mate-in-1/2 accept any correct move, worked out with the
     engine. Mate-in-3 and win-material follow the entry's
     solution line (Black replies with the scripted move);
     any immediate checkmate is always accepted too.
     ---------------------------------------------------------- */

  function isMatingMove(state, move) {
    var after = applyMove(state, move);
    return legalMoves(after).length === 0 && gameStatus(after).check;
  }

  function matingMoves(state) {
    return legalMoves(state).filter(function (m) { return isMatingMove(state, m); });
  }

  // Moves that force mate within mateIn White moves. Full search for
  // mate-in-1/2 (fast). For mate-in-3 the candidate first moves are
  // pruned to checks and captures, which keeps it snappy; the app
  // itself follows the solution line for mate-in-3, so this is a
  // safety net rather than the main path.
  function correctPuzzleMoves(state, mateIn) {
    var candidates = legalMoves(state);
    if (mateIn >= 3) {
      candidates = candidates.filter(function (move) {
        return state.board[move.to] || move.ep ||
          gameStatus(applyMove(state, move)).check;
      });
    }
    return candidates.filter(function (move) {
      if (isMatingMove(state, move)) return true;
      if (mateIn < 2) return false;
      var after = applyMove(state, move);
      var replies = legalMoves(after);
      if (!replies.length) return false; // stalemate is not mate
      return replies.every(function (reply) {
        return correctPuzzleMoves(applyMove(after, reply), mateIn - 1).length > 0;
      });
    });
  }

  function sameMove(a, b) {
    return a.from === b.from && a.to === b.to &&
      String(a.promotion || '').toLowerCase() === String(b.promotion || '').toLowerCase();
  }

  function puzzleType(puzzle) {
    if (puzzle.type) return puzzle.type;
    return puzzle.mateIn === 2 ? 'mate2' : 'mate1'; // older entries
  }
  function puzzleMateIn(puzzle) {
    var type = puzzleType(puzzle);
    return type === 'mate1' ? 1 : type === 'mate2' ? 2 : type === 'mate3' ? 3 : null;
  }
  function puzzleTypeLabel(puzzle) {
    var type = puzzleType(puzzle);
    if (type === 'win-material') return 'Win material';
    return 'Mate in ' + puzzleMateIn(puzzle);
  }
  function puzzlePhaseLabel(puzzle) {
    var phase = puzzle.phase || 'endgame';
    return phase.charAt(0).toUpperCase() + phase.slice(1);
  }
  function puzzleKindLabel(puzzle) {
    return puzzleTypeLabel(puzzle) + ' · ' + puzzlePhaseLabel(puzzle);
  }
  function puzzleGoalText(puzzle) {
    if (puzzleType(puzzle) === 'win-material') {
      return 'White to move — ' + (puzzle.goal || 'win material').toLowerCase() + '.';
    }
    var mateIn = puzzleMateIn(puzzle);
    return 'White to move, checkmate in ' + mateIn + (mateIn === 1 ? ' move.' : ' moves.');
  }
  function puzzleUsesSolution(puzzle) {
    var type = puzzleType(puzzle);
    return (type === 'mate3' || type === 'win-material') &&
      Array.isArray(puzzle.solution) && puzzle.solution.length > 0;
  }
  function parseSquareName(name) {
    var file = 'abcdefgh'.indexOf(String(name || '').charAt(0));
    var rank = parseInt(String(name || '').charAt(1), 10) - 1;
    return (file < 0 || rank < 0 || rank > 7) ? -1 : rank * 8 + file;
  }
  function solutionStepMove(state, step) {
    if (!step) return null;
    var from = parseSquareName(step.from);
    var to = parseSquareName(step.to);
    var matches = legalMoves(state, from).filter(function (m) {
      return m.to === to &&
        String(m.promotion || '').toLowerCase() ===
          String(step.promotion || '').toLowerCase();
    });
    return matches.length ? matches[0] : null;
  }

  /* ----- Daily Puzzle: one a day, streak kept on this device ----- */

  var DAILY_KEY = 'fc-daily-puzzle';

  function dateKeyOf(date) {
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  }
  function todayKey() { return dateKeyOf(new Date()); }
  function dayKeyOffset(key, days) {
    var parts = key.split('-');
    var date = new Date(+parts[0], +parts[1] - 1, +parts[2] + days);
    return dateKeyOf(date);
  }
  function prettyDateKey(key) {
    var parts = key.split('-');
    var date = new Date(+parts[0], +parts[1] - 1, +parts[2]);
    try {
      return date.toLocaleDateString(undefined,
        { weekday: 'long', month: 'long', day: 'numeric' });
    } catch (e) { return key; }
  }

  // { lastSolved, streak, bestStreak,
  //   solved: { 'YYYY-MM-DD': { attempts, hintUsed, title, type, timeMs } },
  //   startedAt: { 'YYYY-MM-DD': epochMs },   // first-try timer start
  //   progress: { 'YYYY-MM-DD': { attempts, hintUsed, penaltyMs } },
  //   pendingResult: { date, timeMs, attempts, hintUsed } | null }
  function loadDailyRecord() {
    var fallback = {
      lastSolved: null, streak: 0, bestStreak: 0,
      solved: {}, startedAt: {}, progress: {}, pendingResult: null
    };
    try {
      var parsed = JSON.parse(store(DAILY_KEY) || 'null');
      if (parsed && typeof parsed === 'object') {
        fallback.lastSolved = parsed.lastSolved || null;
        fallback.streak = parsed.streak || 0;
        fallback.bestStreak = parsed.bestStreak || 0;
        fallback.solved = parsed.solved || {};
        fallback.startedAt = parsed.startedAt || {};
        fallback.progress = parsed.progress || {};
        fallback.pendingResult = parsed.pendingResult || null;
      }
    } catch (e) { /* fresh record */ }
    return fallback;
  }
  function saveDailyRecord(record) {
    store(DAILY_KEY, JSON.stringify(record));
  }
  // Penalties (Jaylen, 2026-12-26): hint +30s, wrong move +10s,
  // added to the recorded time. Saved with progress so leaving and
  // reopening never sheds them (or the tries/hint that caused them).
  var DAILY_HINT_PENALTY_MS = 30000;
  var DAILY_WRONG_PENALTY_MS = 10000;
  function saveDailyProgress(pz) {
    if (!pz || pz.mode !== 'daily' || pz.practice) return;
    var record = loadDailyRecord();
    record.progress[pz.dailyDate || todayKey()] = {
      attempts: pz.attempts, hintUsed: !!pz.hintUsed,
      penaltyMs: pz.penaltyMs || 0
    };
    saveDailyRecord(record);
  }
  function dailyElapsedMs(pz, atMs) {
    if (!pz || !pz.startedAt) return null;
    return Math.max(1000, (atMs || Date.now()) - pz.startedAt +
      (pz.penaltyMs || 0));
  }
  // A streak only counts if the last solve was today or yesterday;
  // missing a day resets it (best streak is kept forever).
  function effectiveStreak(record) {
    var today = todayKey();
    if (record.lastSolved === today ||
        record.lastSolved === dayKeyOffset(today, -1)) {
      return record.streak || 0;
    }
    return 0;
  }

  // Today's puzzle: the entry tagged daily = today (the morning job
  // adds one a day). If none is tagged yet, fall back to a
  // deterministic date-seeded pick so the Daily never breaks.
  function dailyPuzzleFor(key) {
    var puzzles = window.PUZZLES || [];
    if (!puzzles.length) return null;
    for (var i = 0; i < puzzles.length; i++) {
      if (puzzles[i].daily === key) return puzzles[i];
    }
    var hash = 0;
    for (var j = 0; j < key.length; j++) {
      hash = ((hash * 31) + key.charCodeAt(j)) >>> 0;
    }
    return puzzles[hash % puzzles.length];
  }

  function recordDailySolve(puzzle, attempts, hintUsed, timeMs) {
    var record = loadDailyRecord();
    var today = todayKey();
    if (record.solved[today]) return record; // already counted today
    record.streak = record.lastSolved === today
      ? Math.max(1, record.streak || 1) // reopened day: keep streak
      : record.lastSolved === dayKeyOffset(today, -1)
        ? (record.streak || 0) + 1
        : 1;
    record.bestStreak = Math.max(record.bestStreak || 0, record.streak);
    record.lastSolved = today;
    record.solved[today] = {
      attempts: attempts, hintUsed: !!hintUsed,
      title: puzzle.title || '', type: puzzleType(puzzle),
      timeMs: timeMs || null
    };
    // Kept until the leaderboard accepts it, so a dropped connection
    // or a missing name never loses the first-try result.
    record.pendingResult = {
      date: today, timeMs: timeMs || null,
      attempts: attempts, hintUsed: !!hintUsed
    };
    saveDailyRecord(record);
    return record;
  }

  function formatElapsed(ms) {
    if (ms == null || !isFinite(ms)) return '--:--';
    var totalTenths = Math.max(0, Math.floor(ms / 100));
    var tenths = totalTenths % 10;
    var totalSec = Math.floor(totalTenths / 10);
    var sec = totalSec % 60;
    var min = Math.floor(totalSec / 60) % 60;
    var hours = Math.floor(totalSec / 3600);
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    return (hours ? hours + ':' + pad(min) : min) + ':' + pad(sec) + '.' + tenths;
  }

  function dailyCardHTML() {
    var today = todayKey();
    var puzzle = dailyPuzzleFor(today);
    if (!puzzle) return '';
    var record = loadDailyRecord();
    var done = record.solved[today];
    var startedAt = record.startedAt[today];
    var streak = effectiveStreak(record);
    var status;
    if (done) {
      status = '✓ Solved today' +
        (done.timeMs ? ' in ' + formatElapsed(done.timeMs) : '') +
        (done.attempts > 1 ? ' (' + done.attempts + ' tries' : ' (first try') +
        (done.hintUsed ? ', with a hint)' : ')') + '.';
    } else if (startedAt) {
      status = '⏱ Your timer is already running — ' +
        '<span id="daily-card-elapsed">' +
        formatElapsed(Date.now() - startedAt) + '</span> so far. ' +
        'First try counts, so finish when you are ready.';
    } else {
      status = '🏆 Fastest solve wins the day. ' +
        '<strong>First try counts — the timer starts the moment you ' +
        'open today\'s puzzle</strong>, and leaving does not stop it. ' +
        'Wrong move +0:10, hint +0:30.';
      if (streak > 0) status += ' 🔥 ' + streak + '-day streak — keep it going!';
    }
    if (record.bestStreak > 1 && streak !== record.bestStreak) {
      status += ' Best streak: ' + record.bestStreak + ' days.';
    }
    return '<div class="daily-card">' +
      '<div class="daily-head"><span class="mode-icon" aria-hidden="true">☀</span>' +
      '<span><span class="mode-name">Daily Puzzle</span>' +
      '<span class="mode-desc">' + esc(prettyDateKey(today)) + ' · ' +
      esc(puzzleKindLabel(puzzle)) + '</span></span>' +
      (done ? '<span class="daily-check" aria-label="Solved">✓</span>' : '') +
      '</div>' +
      '<p class="daily-status">' + status + '</p>' +
      '<div class="btn-row"><button type="button" class="big-btn btn-primary" ' +
      'data-action="start-daily">' +
      (done ? 'Replay today\'s puzzle (practice)'
        : startedAt ? 'Continue today\'s puzzle ⏱'
        : 'Start today\'s puzzle — timer starts now') +
      '</button>' +
      '<button type="button" class="big-btn btn-secondary" ' +
      'data-action="open-daily-leaderboard">🏆 Leaderboard</button>' +
      '</div></div>';
  }

  function startDaily() {
    if (!E) { toast('The chess board did not load — please refresh the page.'); return; }
    var puzzle = dailyPuzzleFor(todayKey());
    if (!puzzle) {
      toast('No puzzles loaded yet — try another way to play.');
      return;
    }
    var today = todayKey();
    var record = loadDailyRecord();
    var practice = !!record.solved[today];
    // First-try timer (Jaylen, 2026-12-26): starts the first time
    // today's puzzle is opened and is saved on the device, so
    // leaving, refreshing, or reopening never resets it.
    if (!practice && !record.startedAt[today]) {
      record.startedAt[today] = Date.now();
      saveDailyRecord(record);
    }
    var progress = record.progress[today] || {};
    S.puzzle = {
      mode: 'daily',
      dailyDate: today,
      startedAt: practice ? null : record.startedAt[today],
      finishedElapsedMs: null,
      list: [puzzle],
      idx: 0,
      score: 0,
      attempted: 0,
      deadline: null, // Daily counts up (startedAt), Rush counts down
      over: false,
      busy: false,
      state: null,
      current: null,
      playerColor: 'w',
      movesRemaining: 1,
      solutionStep: 0,
      attempts: progress.attempts || 0,
      hintUsed: !!progress.hintUsed,
      penaltyMs: progress.penaltyMs || 0,
      practice: practice,
      message: '',
      messageKind: '',
      hintText: '',
      hintSq: null,
      correctCache: null,
      token: (S.puzzle ? S.puzzle.token + 1 : 1)
    };
    S.screen = 'puzzle';
    S.orientationOverride = null;
    clearBoardTaps();
    boardUI.contextKey = null;
    loadPuzzle();
    renderPuzzle();
  }

  /* ----- Puzzle Rush ----- */

  function startPuzzle() {
    if (!E) { toast('The chess board did not load — please refresh the page.'); return; }
    var puzzles = window.PUZZLES;
    if (!puzzles || !puzzles.length) {
      toast('No puzzles loaded yet — try another way to play.');
      return;
    }
    S.puzzle = {
      mode: 'rush',
      dailyDate: null,
      startedAt: null,
      finishedElapsedMs: null,
      list: shuffle(puzzles),
      idx: 0,
      score: 0,
      attempted: 0,
      deadline: Date.now() + 180000,
      over: false,
      busy: false,
      state: null,
      current: null,
      playerColor: 'w',
      movesRemaining: 1,
      solutionStep: 0,
      attempts: 0,
      hintUsed: false,
      practice: false,
      message: '',
      messageKind: '',
      hintText: '',
      hintSq: null,
      correctCache: null,
      token: (S.puzzle ? S.puzzle.token + 1 : 1)
    };
    S.screen = 'puzzle';
    S.orientationOverride = null;
    clearBoardTaps();
    boardUI.contextKey = null;
    loadPuzzle();
    renderPuzzle();
  }

  function loadPuzzle() {
    var pz = S.puzzle;
    var guard = 0;
    while (guard < pz.list.length + 1) {
      guard++;
      if (pz.idx >= pz.list.length) {
        pz.list = shuffle(pz.list);
        pz.idx = 0;
      }
      var puzzle = pz.list[pz.idx];
      var state = puzzle && parseFEN(puzzle.fen);
      if (state) {
        pz.current = puzzle;
        pz.state = state;
        pz.playerColor = state.turn;
        pz.solutionStep = 0;
        pz.movesRemaining = puzzleUsesSolution(puzzle)
          ? Math.ceil(puzzle.solution.length / 2)
          : (puzzleMateIn(puzzle) || 1);
        pz.hintText = '';
        pz.hintSq = null;
        pz.correctCache = null;
        pz.busy = false;
        pz.message = puzzleGoalText(puzzle);
        pz.messageKind = '';
        return;
      }
      pz.idx++; // skip a broken puzzle rather than getting stuck
    }
    pz.message = 'No puzzles could be loaded.';
  }

  function puzzleCorrectMoves() {
    var pz = S.puzzle;
    var key = pz.idx + ':' + pz.movesRemaining + ':' +
      (E.toFEN ? safeToFEN(pz.state) : pz.score);
    if (pz.correctCache && pz.correctCache.key === key) return pz.correctCache.moves;
    var moves = correctPuzzleMoves(pz.state, Math.min(pz.movesRemaining, 2));
    pz.correctCache = { key: key, moves: moves };
    return moves;
  }

  function safeToFEN(state) {
    try { return E.toFEN(state); } catch (e) { return ''; }
  }

  function nextPuzzle() {
    var pz = S.puzzle;
    pz.idx++;
    loadPuzzle();
    clearBoardTaps();
    renderPuzzle();
  }

  function onPuzzleConfirm(move) {
    var pz = S.puzzle;
    if (!pz || pz.over || pz.busy) return;
    if (pz.mode === 'rush' && Date.now() >= pz.deadline) { endPuzzle(); return; }

    var usesSolution = puzzleUsesSolution(pz.current);
    var correct;
    if (usesSolution) {
      var expected = solutionStepMove(pz.state, pz.current.solution[pz.solutionStep]);
      correct = (expected && sameMove(expected, move)) || isMatingMove(pz.state, move);
    } else {
      correct = puzzleCorrectMoves().some(function (m) { return sameMove(m, move); });
    }
    if (!correct) {
      pz.attempts++;
      if (pz.mode === 'daily' && !pz.practice) {
        pz.penaltyMs = (pz.penaltyMs || 0) + DAILY_WRONG_PENALTY_MS;
        saveDailyProgress(pz);
      }
      pz.message = pz.mode === 'daily'
        ? (pz.practice ? 'Not quite — try again.'
          : 'Not quite — try again. (+0:10 penalty)')
        : 'Not quite — try again. The clock is still ticking!';
      pz.messageKind = 'bad';
      renderPuzzle();
      shakeBoard();
      return;
    }

    var token = pz.token;
    var isMate = isMatingMove(pz.state, move);
    var solutionDone = usesSolution &&
      pz.solutionStep >= pz.current.solution.length - 1;
    if (isMate || solutionDone) {
      // Freeze the Daily timer on the solving move itself, not after
      // the celebration pause.
      if (pz.mode === 'daily' && !pz.practice && pz.startedAt
          && pz.finishedElapsedMs == null) {
        pz.finishedElapsedMs = dailyElapsedMs(pz);
      }
      pz.state = applyMove(pz.state, move);
      pz.busy = true;
      pz.hintSq = null;
      pz.message = isMate ? 'Checkmate! Nicely done.' : 'You got it! Nicely done.';
      pz.messageKind = 'good';
      renderPuzzle();
      setTimeout(function () {
        if (!S.puzzle || S.puzzle.token !== token || S.puzzle.over) return;
        if (S.puzzle.mode === 'daily') { finishDaily(); return; }
        S.puzzle.score++;
        S.puzzle.attempted++;
        if (Date.now() >= S.puzzle.deadline) { endPuzzle(); return; }
        nextPuzzle();
      }, 1100);
      return;
    }

    // Correct, but not finished: play it, then Black replies — the
    // scripted solution move, or the reply that makes mate hardest.
    pz.state = applyMove(pz.state, move);
    pz.busy = true;
    pz.hintSq = null;
    pz.hintText = '';
    pz.movesRemaining = Math.max(1, pz.movesRemaining - 1);
    pz.message = puzzleType(pz.current) === 'win-material'
      ? 'Good move! Keep going — ' + (pz.current.goal || 'win material').toLowerCase() + '.'
      : 'Good move! Now finish it — checkmate in ' + pz.movesRemaining +
        (pz.movesRemaining === 1 ? ' move.' : ' moves.');
    pz.messageKind = 'good';
    renderPuzzle();
    setTimeout(function () {
      if (!S.puzzle || S.puzzle.token !== token || S.puzzle.over) return;
      var reply = null;
      if (usesSolution) {
        reply = solutionStepMove(S.puzzle.state,
          S.puzzle.current.solution[S.puzzle.solutionStep + 1]);
        S.puzzle.solutionStep += 2;
      }
      if (!reply) {
        var replies = legalMoves(S.puzzle.state);
        var fewestMates = Infinity;
        shuffle(replies).forEach(function (candidate) {
          var mates = matingMoves(applyMove(S.puzzle.state, candidate)).length;
          if (mates < fewestMates) { fewestMates = mates; reply = candidate; }
        });
      }
      if (reply) S.puzzle.state = applyMove(S.puzzle.state, reply);
      S.puzzle.correctCache = null;
      S.puzzle.busy = false;
      clearBoardTaps();
      renderPuzzle();
    }, 650);
  }

  function puzzleHint() {
    var pz = S.puzzle;
    if (!pz || pz.over || pz.busy) return;
    if (pz.mode === 'daily' && !pz.practice && !pz.hintUsed) {
      pz.penaltyMs = (pz.penaltyMs || 0) + DAILY_HINT_PENALTY_MS;
      pz.message = 'Hint used — +0:30 penalty.';
      pz.messageKind = 'bad';
    }
    pz.hintUsed = true;
    saveDailyProgress(pz);
    if (puzzleUsesSolution(pz.current)) {
      var step = pz.current.solution[pz.solutionStep];
      if (step) pz.hintSq = parseSquareName(step.from);
    } else {
      var correct = puzzleCorrectMoves();
      if (correct.length) pz.hintSq = correct[0].from;
    }
    pz.hintText = (pz.current && pz.current.hint) ||
      'Look at the highlighted piece — it starts the winning move.';
    renderPuzzle();
  }

  /* ----- Daily leaderboard (fastest first try wins the day) ----- */

  function medalFor(rank) {
    return rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉'
      : '#' + rank;
  }

  function dailyBoardsHTML(data, dateKey) {
    if (!data || !data.ok) {
      return '<div class="daily-board"><h3>🏆 Leaderboard</h3>' +
        '<p class="muted">Leaderboard unavailable right now — ' +
        'your time is saved on this device and will be sent when ' +
        'the clubhouse is reachable.</p></div>';
    }
    var board = data.board || [];
    var todayRows = board.length
      ? board.map(function (r) {
          return '<tr' + (r.you ? ' class="daily-you"' : '') + '>' +
            '<td class="daily-place">' + medalFor(r.rank) + '</td>' +
            '<td>' + esc(r.name) + (r.you ? ' (you)' : '') + '</td>' +
            '<td class="daily-time">' + formatElapsed(r.timeMs) + '</td>' +
            '<td>' + r.attempts + (r.attempts === 1 ? ' try' : ' tries') +
            (r.hintUsed ? ' 💡' : '') + '</td></tr>';
        }).join('')
      : '<tr><td colspan="4" class="muted">Nobody has solved it yet today — ' +
        'first place is wide open!</td></tr>';
    var totals = data.totals || [];
    var totalRows = totals.length
      ? totals.map(function (r) {
          return '<tr' + (r.you ? ' class="daily-you"' : '') + '>' +
            '<td>' + esc(r.name) + (r.you ? ' (you)' : '') + '</td>' +
            '<td>🥇×' + r.firsts + '</td><td>🥈×' + r.seconds + '</td>' +
            '<td>🥉×' + r.thirds + '</td>' +
            '<td>' + r.solves + (r.solves === 1 ? ' solve' : ' solves') + '</td>' +
            '<td class="daily-time">' +
            (r.bestTimeMs ? formatElapsed(r.bestTimeMs) : '—') + '</td></tr>';
        }).join('')
      : '<tr><td colspan="6" class="muted">No results yet — ' +
        'today could be the first name on the board.</td></tr>';
    return '<div class="daily-board"><h3>🏆 ' +
      esc(prettyDateKey(dateKey || data.date || todayKey())) + '</h3>' +
      '<table class="daily-table"><thead><tr><th>Place</th><th>Who</th>' +
      '<th>Time</th><th>Tries</th></tr></thead><tbody>' + todayRows +
      '</tbody></table>' +
      '<h3>👑 All-time podium</h3>' +
      '<table class="daily-table"><thead><tr><th>Who</th><th>1st</th>' +
      '<th>2nd</th><th>3rd</th><th>Solves</th><th>Best</th></tr></thead>' +
      '<tbody>' + totalRows + '</tbody></table>' +
      '<p class="muted daily-board-note">💡 = used a hint. ' +
      'Only your first try each day counts.</p></div>';
  }

  function paintDailyBoards(data, dateKey) {
    var slot = document.getElementById('daily-boards-slot');
    if (slot) slot.innerHTML = dailyBoardsHTML(data, dateKey);
  }

  // Send the saved first-try result. Safe to call repeatedly: the
  // server keeps only the first submission per day/device.
  function submitPendingDailyResult() {
    var record = loadDailyRecord();
    var pending = record.pendingResult;
    if (!pending || !pending.timeMs) return Promise.resolve(null);
    if (!S.name || !S.name.trim()) return Promise.resolve(null);
    return fetch(apiBase() + '/api/daily-result', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: deviceId(), name: S.name, date: pending.date,
        timeMs: pending.timeMs, attempts: pending.attempts,
        hintUsed: pending.hintUsed
      })
    }).then(function (r) { return r.json(); })
      .then(function (data) {
        if (data && data.ok) {
          var fresh = loadDailyRecord();
          if (fresh.pendingResult && fresh.pendingResult.date === pending.date) {
            fresh.pendingResult = null;
            saveDailyRecord(fresh);
          }
        }
        return data;
      })
      .catch(function () { return null; });
  }

  function fetchDailyLeaderboard(dateKey) {
    return fetch(apiBase() + '/api/daily-leaderboard?date=' +
      encodeURIComponent(dateKey) + '&device=' +
      encodeURIComponent(deviceId()))
      .then(function (r) { return r.json(); })
      .catch(function () { return null; });
  }

  // Standalone leaderboard screen. Viewing it never starts the timer.
  function renderDailyLeaderboard() {
    S.screen = 'daily-leaderboard';
    var today = todayKey();
    appEl.innerHTML = topBarHTML() +
      '<div class="card daily-board-card">' +
      '<h1 class="center">☀ Daily Puzzle Leaderboard</h1>' +
      '<p class="center muted">Fastest first try wins the day. ' +
      'Looking at this page does <strong>not</strong> start your timer — ' +
      'that only happens when you open the puzzle.</p>' +
      '<div id="daily-boards-slot"><p class="center muted">' +
      'Asking the clubhouse…</p></div>' +
      '<div class="btn-row" style="justify-content:center">' +
      '<button type="button" class="big-btn btn-secondary" ' +
      'data-action="refresh-daily-leaderboard">Refresh</button>' +
      '<button type="button" class="big-btn btn-primary" ' +
      'data-action="go-home">Back to Home</button>' +
      '</div></div>';
    window.scrollTo(0, 0);
    // If a result is still waiting to be sent, send it first so the
    // board already includes it.
    submitPendingDailyResult().then(function (sent) {
      if (S.screen !== 'daily-leaderboard') return;
      if (sent && sent.ok && sent.date === today) {
        paintDailyBoards(sent, today);
        return;
      }
      fetchDailyLeaderboard(today).then(function (data) {
        if (S.screen === 'daily-leaderboard') paintDailyBoards(data, today);
      });
    });
  }

  function finishDaily() {
    var pz = S.puzzle;
    if (!pz || pz.mode !== 'daily') return;
    pz.over = true;
    pz.busy = false;
    clearBoardTaps();
    var today = pz.dailyDate || todayKey();
    var elapsedMs = pz.practice ? null
      : (pz.finishedElapsedMs != null ? pz.finishedElapsedMs
        : dailyElapsedMs(pz));
    var record = pz.practice
      ? loadDailyRecord()
      : recordDailySolve(pz.current, pz.attempts + 1, pz.hintUsed, elapsedMs);
    var streak = effectiveStreak(record);
    var needsName = !pz.practice && (!S.name || !S.name.trim());
    S.screen = 'puzzle-done';
    appEl.innerHTML = topBarHTML() +
      '<div class="result-banner" role="status">' +
      '<div class="result-big">☀ Daily Puzzle solved!</div>' +
      '<div class="result-sub">' + esc(pz.current.title || '') + ' · ' +
      esc(puzzleKindLabel(pz.current)) + '</div>' +
      (pz.practice
        ? '<p class="daily-done-line">Practice replay — today\'s ' +
          'first-try result was already counted.</p>'
        : '<p class="daily-your-time">⏱ Your time: <strong>' +
          formatElapsed(elapsedMs) + '</strong>' +
          (pz.penaltyMs
            ? ' <span class="muted">(includes +' +
              formatElapsed(pz.penaltyMs) + ' penalties)</span>' : '') +
          '</p>' +
          '<p class="daily-done-line" id="daily-rank-line">' +
          (needsName ? 'Your time is saved on this device.'
            : 'Sending your time to the leaderboard…') + '</p>') +
      '<p class="daily-done-line">' +
      (streak > 1
        ? '🔥 ' + streak + '-day streak! Come back tomorrow to keep it alive.'
        : 'Come back tomorrow for a new one — that is how a streak starts.') +
      (record.bestStreak > 1 ? ' Best streak: ' + record.bestStreak + ' days.' : '') +
      '</p>' +
      (needsName
        ? '<div class="daily-name-box">' +
          '<p class="daily-done-line"><strong>One thing first:</strong> ' +
          'what name should go on the leaderboard?</p>' +
          '<div class="field"><label for="daily-name-input">Your name</label>' +
          '<input class="text-input" id="daily-name-input" type="text" ' +
          'autocomplete="name" maxlength="24" placeholder="e.g. Grandpa"></div>' +
          '<div class="btn-row"><button type="button" ' +
          'class="big-btn btn-primary" data-action="submit-daily-name">' +
          'Put my time on the board</button></div></div>'
        : '') +
      '<div id="daily-boards-slot">' +
      (pz.practice || needsName ? ''
        : '<p class="center muted">Asking the clubhouse…</p>') +
      '</div>' +
      '<div class="btn-row" style="justify-content:center">' +
      '<button type="button" class="big-btn btn-primary" data-action="go-home">Back to Home</button>' +
      '<button type="button" class="big-btn btn-secondary" data-action="start-puzzle">Puzzle Rush</button>' +
      '<button type="button" class="big-btn btn-ghost" data-action="start-daily">Replay (practice)</button>' +
      '</div></div>';
    window.scrollTo(0, 0);
    if (!pz.practice && !needsName) sendDailyAndPaint(today);
    if (pz.practice) {
      fetchDailyLeaderboard(today).then(function (data) {
        if (S.screen === 'puzzle-done') paintDailyBoards(data, today);
      });
    }
  }

  // Submit (if pending) then paint boards + rank on the solve screen.
  function sendDailyAndPaint(today) {
    submitPendingDailyResult().then(function (sent) {
      if (S.screen !== 'puzzle-done') return;
      var rankLine = document.getElementById('daily-rank-line');
      if (sent && sent.ok) {
        if (rankLine) {
          rankLine.innerHTML = sent.yourRank
            ? medalFor(sent.yourRank) + ' You are <strong>#' + sent.yourRank +
              '</strong> today' +
              (sent.recorded === false
                ? ' (your first result today already counted).' : '!')
            : 'Your time is on the board!';
        }
        paintDailyBoards(sent, today);
        return;
      }
      if (rankLine) {
        rankLine.innerHTML = 'Leaderboard unavailable right now — your ' +
          'time is saved and will be sent next time. ' +
          '<button type="button" class="big-btn btn-secondary" ' +
          'data-action="retry-daily-submit">Try again</button>';
      }
      paintDailyBoards(null, today);
    });
  }

  function endPuzzle() {
    var pz = S.puzzle;
    if (!pz || pz.over) return;
    pz.over = true;
    pz.busy = false;
    clearBoardTaps();
    S.screen = 'puzzle-done';
    var accuracy = pz.attempted
      ? Math.round((pz.score / pz.attempted) * 100) + '% of puzzles finished'
      : 'No puzzles finished this time — the next run is yours.';
    appEl.innerHTML = topBarHTML() +
      '<div class="result-banner" role="status">' +
      '<div class="result-big">Time! You solved ' + pz.score +
      (pz.score === 1 ? ' puzzle' : ' puzzles') + '</div>' +
      '<div class="result-sub">' + esc(accuracy) + '</div>' +
      '<div class="btn-row" style="justify-content:center">' +
      '<button type="button" class="big-btn btn-primary" data-action="start-puzzle">Play again</button>' +
      '<button type="button" class="big-btn btn-secondary" data-action="go-home">Back to Home</button>' +
      '</div></div>';
    window.scrollTo(0, 0);
  }

  function updatePuzzleClock() {
    var pz = S.puzzle;
    // Daily first-try timer: repaint the text only, never the board.
    if (S.screen === 'puzzle' && pz && pz.mode === 'daily'
        && !pz.practice && pz.startedAt && !pz.over) {
      var timerEl = document.getElementById('daily-timer');
      if (timerEl) timerEl.textContent = '⏱ ' + formatElapsed(dailyElapsedMs(pz));
    }
    if (S.screen === 'home') {
      var cardEl = document.getElementById('daily-card-elapsed');
      if (cardEl) {
        var rec = loadDailyRecord();
        var started = rec.startedAt[todayKey()];
        if (started && !rec.solved[todayKey()]) {
          var prog = rec.progress[todayKey()] || {};
          cardEl.textContent = formatElapsed(Date.now() - started +
            (prog.penaltyMs || 0));
        }
      }
    }
    if (!pz || S.screen !== 'puzzle' || pz.mode !== 'rush') return;
    var remaining = pz.deadline - Date.now();
    var el = document.getElementById('puzzle-clock');
    if (el) paintClock(el, Math.max(0, remaining), true);
    if (remaining <= 0) endPuzzle();
  }

  var lastPuzzleScrollToken = null;
  function renderPuzzle() {
    var pz = S.puzzle;
    if (!pz) { renderHome(); return; }
    // Land at the top of the puzzle (Jaylen, 2026-12-26) — only on
    // entering a run, never on move re-renders.
    var scrollKey = pz.mode + ':' + pz.token;
    var needScroll = lastPuzzleScrollToken !== scrollKey;
    lastPuzzleScrollToken = scrollKey;
    S.screen = 'puzzle';
    var orientation = S.orientationOverride || pz.playerColor;
    var isDaily = pz.mode === 'daily';
    var record = isDaily ? loadDailyRecord() : null;
    var streak = isDaily ? effectiveStreak(record) : 0;

    var sidePanel =
      '<div class="panel-card"><h3>' +
      esc(isDaily ? 'Daily Puzzle' : ((pz.current && pz.current.title) || 'Find the move')) +
      '</h3>' +
      '<p><strong>' + esc(puzzleKindLabel(pz.current)) + '</strong></p>' +
      '<p>You are <strong>' + colorWord(pz.playerColor) + '</strong>. ' +
      esc(puzzleGoalText(pz.current)) + '</p>' +
      (isDaily && pz.practice
        ? '<p class="muted">Practice replay — today\'s first-try result is already counted. No timer pressure.</p>'
        : isDaily
          ? '<p class="muted">⏱ First try counts — your timer is running. Fastest solve wins the day! Wrong move +0:10, hint +0:30.</p>'
          : '') +
      (pz.hintText ? '<p><strong>Hint:</strong> ' + esc(pz.hintText) + '</p>' : '') +
      '<div class="btn-row">' +
      '<button type="button" class="big-btn btn-secondary" data-action="puzzle-hint">' +
      (isDaily && !pz.practice && !pz.hintUsed ? 'Hint (+0:30)' : 'Hint') + '</button>' +
      (isDaily ? '' :
        '<button type="button" class="big-btn btn-secondary" data-action="puzzle-skip">Skip puzzle</button>') +
      '</div>' +
      settingsRowHTML() +
      '<div class="btn-row"><button type="button" class="big-btn btn-ghost" data-action="go-home">' +
      (isDaily ? 'Back to Home' : 'Quit Puzzle Rush') + '</button></div>' +
      '</div>';

    appEl.innerHTML = topBarHTML() +
      '<div class="game-layout"><div class="board-col">' +
      '<div class="puzzle-head">' +
      (isDaily
        ? '<div class="score-big">☀ ' + esc(prettyDateKey(pz.dailyDate || todayKey())) + '</div>' +
          (pz.practice
            ? '<div class="daily-streak-chip">Practice — no timer</div>'
            : '<div class="daily-timer" id="daily-timer" aria-label="Your time so far">⏱ ' +
              formatElapsed(pz.startedAt ? dailyElapsedMs(pz) : 0) + '</div>') +
          (streak > 0
            ? '<div class="daily-streak-chip">🔥 ' + streak + '-day streak</div>' : '')
        : '<div class="score-big">Solved: ' + pz.score + '</div>' +
          '<div class="clock running" id="puzzle-clock" aria-label="Time left">3:00</div>') +
      '</div>' +
      '<div class="puzzle-message ' + pz.messageKind + '" role="status">' + esc(pz.message) + '</div>' +
      '<div id="board-slot"></div>' +
      '<div id="confirm-slot" class="confirm-slot"></div>' +
      '</div><div class="side-panel">' + sidePanel + '</div></div>';

    mountBoard($('#board-slot'), $('#confirm-slot'), {
      state: pz.state,
      orientation: orientation,
      movable: pz.busy || pz.over ? null : pz.playerColor,
      lastMove: null,
      hintSq: pz.hintSq,
      contextKey: 'puzzle:' + pz.token + ':' + pz.idx + ':' + pz.solutionStep + ':' + safeToFEN(pz.state),
      onConfirm: onPuzzleConfirm
    });
    bindSettingsRow(function () {
      S.orientationOverride = orientation === 'w' ? 'b' : 'w';
      renderPuzzle();
    });
    updatePuzzleClock();
    if (needScroll) window.scrollTo(0, 0);
  }

  /* ----------------------------------------------------------
     8. Buttons (one listener for the whole page) + start-up
     ---------------------------------------------------------- */

  function goHome() {
    stopReplayTimer();
    if (S.screen === 'online') {
      var state = S.online.state;
      if (state && state.phase !== 'finished') {
        confirmDialog('Leave this game?',
          'You can rejoin later from the Rooms list if the game is still going.',
          'Yes, leave', function () { leaveOnline(); });
      } else if (state) {
        leaveOnline();
      } else {
        leaveOnline(false); // still connecting: keep any saved seat
      }
      return;
    }
    if (S.screen === 'local' && S.local && !S.local.over && S.local.moves.length) {
      confirmDialog('Leave this game?', 'The game on this device will be lost.',
        'Yes, leave', function () { S.local = null; renderHome(); });
      return;
    }
    if (S.screen === 'puzzle' && S.puzzle && !S.puzzle.over && S.puzzle.mode === 'daily') {
      S.puzzle.token++;
      S.puzzle.over = true;
      renderHome();
      return;
    }
    if (S.screen === 'puzzle' && S.puzzle && !S.puzzle.over) {
      confirmDialog('Quit Puzzle Rush?', 'Your score for this run will be lost.',
        'Yes, quit', function () {
          S.puzzle.token++;
          S.puzzle.over = true;
          renderHome();
        });
      return;
    }
    S.local = null;
    renderHome();
  }

  // ←/→ step through moves: in replay, and in a live game (history
  // browsing). Never while typing in a field.
  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    var t = ev.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' ||
        t.tagName === 'SELECT' || t.isContentEditable)) return;
    var delta = ev.key === 'ArrowLeft' ? -1 : 1;
    if (S.screen === 'replay' && replay) {
      ev.preventDefault();
      stopReplayTimer();
      replayGo(replay.idx + delta);
    } else if (boardUI.current && boardUI.current.history &&
        !boardUI.preview && !dragState.active) {
      ev.preventDefault();
      stepHistory(delta);
    }
  });

  document.addEventListener('click', function (ev) {
    var btn = ev.target.closest ? ev.target.closest('[data-action]') : null;
    if (!btn || btn.disabled) return;
    var action = btn.dataset.action;

    switch (action) {
      case 'go-home':
        goHome();
        break;

      case 'open-profile':
        readNameInput();
        renderProfile();
        break;

      case 'claim-profile':
        claimProfile();
        break;

      case 'replay-game':
        openReplayById(btn.dataset.gameId);
        break;

      case 'replay-current': {
        var st2 = S.online.state;
        var g2 = st2 ? (st2.games || []).filter(function (x) {
          return x.id === btn.dataset.game;
        })[0] : null;
        if (g2) {
          openReplay({
            whiteName: playerName(st2, g2.whiteId),
            blackName: playerName(st2, g2.blackId),
            result: g2.result, reason: g2.reason,
            moves: g2.moves || [], startFen: g2.startFen || null,
            orientation: g2.blackId === S.online.playerId ? 'b' : 'w'
          });
        }
        break;
      }

      case 'replay-start': stopReplayTimer(); replayGo(0); break;
      case 'replay-prev': stopReplayTimer(); replayGo(replay ? replay.idx - 1 : 0); break;
      case 'replay-next': stopReplayTimer(); replayGo(replay ? replay.idx + 1 : 0); break;
      case 'replay-end': stopReplayTimer(); replayGo(replay ? replay.sans.length : 0); break;
      case 'replay-play': replayTogglePlay(); break;
      case 'replay-jump':
        stopReplayTimer();
        replayGo(parseInt(btn.dataset.idx, 10) || 0);
        break;
      case 'replay-flip':
        if (replay) {
          replay.orientation = replay.orientation === 'w' ? 'b' : 'w';
          renderReplay();
        }
        break;

      // 'reset-profile' removed 2026-12-14 (Jaylen): no reset button in
      // the app any more — he asks Milo to reset stats instead. Old code:
      /*
      case 'reset-profile':
        confirmDialog('Reset your record?',
          'This clears the wins, losses, and draws saved on this device. Family members keep their own records on their devices.',
          'Yes, reset it', function () {
            store('fc-profile', null);
            renderProfile();
            toast('Record reset. Fresh start!');
          });
        break;
      */

      case 'profile-tab':
        S.profileTab = btn.dataset.tab === 'settings' ? 'settings' : 'record';
        renderProfile();
        break;

      case 'board-theme': {
        S.boardTheme = applyBoardTheme(btn.dataset.theme);
        store('fc-board-theme', S.boardTheme);
        // Update the picker in place (no re-render, no flicker).
        $$('.theme-btn').forEach(function (b) {
          var chosen = b.dataset.theme === S.boardTheme;
          b.classList.toggle('chosen', chosen);
          b.setAttribute('aria-pressed', chosen);
          var mark = b.querySelector('.theme-chosen');
          if (mark) mark.textContent = chosen ? '✓ Chosen' : '';
        });
        var themeName = BOARD_THEMES.filter(function (t) {
          return t.id === S.boardTheme;
        })[0].name;
        toast(themeName + ' board it is!');
        break;
      }

      case 'choose-mode': {
        readNameInput();
        var mode = btn.dataset.mode;
        if (mode === 'howto') renderHowTo();
        else if (['duel', 'koth', 'tournament', 'roundrobin'].indexOf(mode) !== -1) {
          if (requireName()) renderOptions(mode);
        } else {
          renderOptions(mode);
        }
        break;
      }

      case 'room-join':
        joinRoom(btn.dataset.room, 'join');
        break;

      case 'room-watch':
        joinRoom(btn.dataset.room, 'watch');
        break;

      case 'refresh-rooms':
        fetchRooms();
        break;

      case 'rejoin':
        rejoinSaved();
        break;

      case 'forget-session':
        store('fc-session', null);
        renderHome();
        toast('Forgotten. You can still join a room any time.');
        break;

      case 'start-from-options': {
        var startMode = S.options.mode;
        if (startMode === 'computer' || startMode === 'pass') startLocal(startMode);
        else createOnlineGame();
        break;
      }

      case 'start-puzzle':
        startPuzzle();
        break;

      case 'start-daily':
        readNameInput();
        startDaily();
        break;

      case 'open-daily-leaderboard':
        readNameInput();
        renderDailyLeaderboard();
        break;

      case 'refresh-daily-leaderboard':
        renderDailyLeaderboard();
        break;

      case 'submit-daily-name': {
        var dailyNameInput = document.getElementById('daily-name-input');
        var dailyName = dailyNameInput
          ? dailyNameInput.value.trim().slice(0, 24) : '';
        if (!dailyName) {
          toast('Type your name first — so family knows whose time it is.');
          if (dailyNameInput) dailyNameInput.focus();
          break;
        }
        S.name = dailyName;
        store('fc-name', S.name);
        var nameBox = document.querySelector('.daily-name-box');
        if (nameBox) nameBox.remove();
        sendDailyAndPaint(todayKey());
        break;
      }

      case 'retry-daily-submit':
        sendDailyAndPaint(todayKey());
        break;

      case 'share-room':
        shareRoom();
        break;

      case 'start-online':
        onlineSend({ type: 'start' });
        break;

      case 'leave-online': {
        var st = S.online.state;
        if (st && st.phase === 'playing' && myActiveGame(st)) {
          confirmDialog('Leave this game?',
            'Your opponent will be told you left. You can rejoin from the Rooms list if it is still going.',
            'Yes, leave', function () { leaveOnline(); });
        } else {
          leaveOnline();
        }
        break;
      }

      case 'rematch':
        if (onlineSend({ type: 'rematch' })) {
          toast('Rematch requested — waiting for the others to agree.');
        }
        break;

      case 'resign-online': {
        var resignGameId = resolveGameId(btn.dataset.game);
        confirmDialog('Resign this game?',
          'Resigning means you give up and your opponent wins. There is no undo.',
          'Yes, I resign', function () {
            onlineSend({ type: 'resign', gameId: resignGameId });
          });
        break;
      }

      case 'draw-offer':
        if (onlineSend({ type: 'drawOffer', gameId: resolveGameId(btn.dataset.game) })) {
          toast('Draw offer sent.');
        }
        break;

      case 'draw-accept':
        onlineSend({ type: 'drawAccept', gameId: resolveGameId(btn.dataset.game) });
        break;

      case 'draw-decline':
        onlineSend({ type: 'drawDecline', gameId: resolveGameId(btn.dataset.game) });
        break;

      case 'time-request':
        if (onlineSend({ type: 'timeRequest', gameId: resolveGameId(btn.dataset.game) })) {
          toast('Asked for +2 minutes — waiting for them to decide.');
        }
        break;

      case 'time-accept':
        onlineSend({ type: 'timeAccept', gameId: resolveGameId(btn.dataset.game) });
        break;

      case 'time-decline':
        onlineSend({ type: 'timeDecline', gameId: resolveGameId(btn.dataset.game) });
        break;

      case 'time-cancel':
        if (onlineSend({ type: 'timeCancel', gameId: resolveGameId(btn.dataset.game) })) {
          toast('Time request cancelled.');
        }
        break;

      case 'claim-forfeit': {
        var claimGameId = resolveGameId(btn.dataset.game);
        confirmDialog('Claim the win?',
          'Your opponent has been disconnected for over two minutes. Claiming ends the game as your win.',
          'Claim win', function () {
            onlineSend({ type: 'claimForfeit', gameId: claimGameId });
          });
        break;
      }

      case 'spectate-tab':
        S.online.spectateGameId = btn.dataset.game;
        renderOnline();
        break;

      case 'local-resign': {
        if (!S.local || S.local.over) break;
        var resignColor = S.local.kind === 'computer'
          ? S.local.playerColor : S.local.state.turn;
        var winnerColor = resignColor === 'w' ? 'b' : 'w';
        confirmDialog('Resign this game?',
          S.local.names[resignColor] + ' gives up, and ' +
          S.local.names[winnerColor] + ' wins. There is no undo.',
          'Yes, resign', function () {
            if (S.local) {
              finishLocal(S.local.names[winnerColor] + ' wins — ' +
                S.local.names[resignColor] + ' resigned');
            }
          });
        break;
      }

      case 'local-draw-offer': {
        if (!S.local || S.local.over) break;
        if (S.local.kind === 'pass') {
          S.local.drawOfferBy = S.local.state.turn;
          renderLocal();
        } else {
          var computerColor = S.local.playerColor === 'w' ? 'b' : 'w';
          var evalForComputer = (computerColor === 'w' ? 1 : -1) * evaluate(S.local.state);
          if (evalForComputer <= 60) {
            finishLocal('Draw — the computer accepted your offer');
          } else {
            S.local.message = 'The computer shakes its head — it likes its position. Keep playing!';
            renderLocal();
          }
        }
        break;
      }

      case 'local-draw-accept':
        finishLocal('Draw — both players agreed');
        break;

      case 'local-draw-decline':
        if (S.local) {
          S.local.drawOfferBy = null;
          S.local.message = 'Draw declined — play on!';
          renderLocal();
        }
        break;

      case 'local-time-request': {
        if (!S.local || S.local.over || !S.local.clocksMs) break;
        settleLocalClock();
        if (!S.local || S.local.over) break;
        if (S.local.kind === 'computer') {
          // The computer is a good sport: it always says yes, so the
          // button can be tested here exactly as it works online.
          S.local.clocksMs[S.local.playerColor] += 120000;
          S.local.message = 'The computer gave you +2 minutes. Good sport!';
          renderLocal();
        } else if (!S.local.timeRequestBy) {
          S.local.timeRequestBy = S.local.state.turn;
          renderLocal();
        }
        break;
      }

      case 'local-time-accept':
        if (S.local && S.local.timeRequestBy && S.local.clocksMs) {
          settleLocalClock();
          if (S.local && !S.local.over) {
            S.local.clocksMs[S.local.timeRequestBy] += 120000;
            S.local.message = '2 minutes added to ' +
              S.local.names[S.local.timeRequestBy] + "'s clock.";
            S.local.timeRequestBy = null;
            renderLocal();
          }
        }
        break;

      case 'local-time-decline':
        if (S.local) {
          S.local.timeRequestBy = null;
          S.local.message = '+2 minutes declined — play on!';
          renderLocal();
        }
        break;

      case 'local-play-again':
      case 'local-rematch-swap': {
        if (!S.local) break;
        var kind = S.local.kind;
        S.options.difficulty = S.local.difficulty;
        S.options.timerSec = S.local.timerSec;
        if (kind === 'computer') {
          var nextColor = action === 'local-rematch-swap'
            ? (S.local.playerColor === 'w' ? 'b' : 'w')
            : S.local.playerColor;
          S.options.color = nextColor === 'w' ? 'white' : 'black';
        } else {
          S.options.passWhite = S.local.names.w;
          S.options.passBlack = S.local.names.b;
          S.options.flipPass = S.local.flipPass;
        }
        startLocal(kind);
        break;
      }

      case 'puzzle-hint':
        puzzleHint();
        break;

      case 'puzzle-skip':
        if (S.puzzle && S.puzzle.mode === 'rush' && !S.puzzle.over && !S.puzzle.busy) {
          S.puzzle.attempted++;
          nextPuzzle();
        }
        break;

      default:
        break; // 'flip-board' is wired up where the board is drawn
    }
  });

  // One gentle heartbeat for all the clocks (online, local, puzzles).
  setInterval(function () {
    // If the first connection never completes (server still waking,
    // or it accepted the socket but never answered), say so after ~90s
    // instead of spinning forever.
    var o = S.online;
    if (S.screen === 'online' && o.wantConnected && !o.joined &&
        !o.connectFailedShown && o.connectDeadline &&
        Date.now() > o.connectDeadline) {
      o.connectFailedShown = true;
      if (o.ws) { try { o.ws.close(); } catch (e) { /* ignore */ } }
      showConnectFailed();
    }
    updateOnlineClocks();
    updateLocalClocks();
    updatePuzzleClock();
  }, 250);

  // One-time reopen (Jaylen, 2026-12-26): he solved today's Daily
  // before the leaderboard existed, so no time was recorded. This
  // link clears today's local result so he can run it timed. Date-
  // locked to 2026-12-26; inert on any other day.
  try {
    var resetDay = new URLSearchParams(window.location.search)
      .get('reset-daily');
    if (resetDay === '2026-12-26' && todayKey() === resetDay) {
      var rec = loadDailyRecord();
      delete rec.solved[resetDay];
      delete rec.startedAt[resetDay];
      delete rec.progress[resetDay];
      if (rec.pendingResult && rec.pendingResult.date === resetDay) {
        rec.pendingResult = null;
      }
      saveDailyRecord(rec);
      history.replaceState(null, '', window.location.pathname);
      setTimeout(function () {
        toast('Today\'s Daily Puzzle is reopened — your timed try is ready.');
      }, 300);
    }
  } catch (e) { /* no reset */ }

  renderHome();
})();
