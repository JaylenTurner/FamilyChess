'use strict';
/*
 * Family Chess puzzles — beginner-friendly positions, White to move.
 * UMD: window.PUZZLES in the browser, module.exports in Node.
 * Every puzzle is machine-verified by tests/verify-puzzles.js
 * (also run from tests/engine.test.js). Run it before adding puzzles:
 *   node tests/verify-puzzles.js
 *
 * Entry format (the morning puzzle job adds 3 of these a day):
 * {
 *   fen: '... w - - 0 1',          // required, White to move, legal position
 *   type: 'mate1' | 'mate2' | 'mate3' | 'win-material',   // required
 *   phase: 'opening' | 'middlegame' | 'endgame',          // required
 *   title: 'The Knight Fork',      // required, short and friendly
 *   hint: 'One plain sentence...', // required, helps without giving it away
 *   mateIn: 1 | 2 | 3,             // mate types only (kept for compatibility)
 *   goal: 'Win the rook',          // win-material only, shown to the player
 *   gain: 5,                       // win-material only: material points the
 *                                  // solution wins (P=1 N=3 B=3 R=5 Q=9)
 *   solution: [                    // required for mate3 + win-material;
 *     { from: 'b5', to: 'c7' },    //   optional for mate1/mate2.
 *     { from: 'e8', to: 'd8' },    //   Alternates White, Black, White...
 *     { from: 'c7', to: 'a8' }     //   and ends on a White move.
 *   ],                             //   Promotion: add promotion: 'q'.
 *   daily: '2026-12-26'            // optional: this is that day's Daily
 * }                                //   Puzzle (at most one per date).
 *
 * Rules the verifier enforces:
 * - Legal position, White to move, Black not already in check.
 * - mate1: a mating move exists. mate2: no mate-in-1, forced mate in 2.
 * - mate3: solution line is legal and mates, no mate-in-2 exists,
 *   and mate is forced in 3 against every reply to the solution's
 *   first move (so a blocking defense cannot delay it to mate-in-4).
 * - win-material: solution line is legal and wins at least `gain` points.
 * - daily tags are real dates, unique, at most one puzzle per date.
 * In the app, mate1/mate2 accept any correct move (engine-checked);
 * mate3/win-material accept the solution move (plus any immediate mate),
 * and Black replies with the scripted solution move.
 */
(function (root, factory) {
  var puzzles = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = puzzles;
  } else {
    root.PUZZLES = puzzles;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  return [
    // ------------------------------------------------------ mate in 1 --
    {
      fen: '6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1',
      type: 'mate1', mateIn: 1, phase: 'endgame',
      title: 'Back-Rank Rook',
      hint: 'The king is trapped behind its own pawns. Send the rook to the back rank.'
    },
    {
      fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 1',
      type: 'mate1', mateIn: 1, phase: 'opening',
      title: "Scholar's Mate",
      hint: 'The queen and bishop both aim at the same weak pawn next to the king.'
    },
    {
      fen: '7k/8/6QK/8/8/8/8/8 w - - 0 1',
      type: 'mate1', mateIn: 1, phase: 'endgame',
      title: 'Queen in the Corner',
      hint: 'Your king guards the queen. Step her right next to the enemy king.'
    },
    {
      fen: '6rk/6pp/8/4N3/8/8/8/7K w - - 0 1',
      type: 'mate1', mateIn: 1, phase: 'endgame',
      title: 'Smothered Knight',
      hint: 'The king cannot move at all — its own pieces box it in. Knights jump over walls.'
    },
    {
      fen: '7k/5K1p/6P1/8/8/8/8/8 w - - 0 1',
      type: 'mate1', mateIn: 1, phase: 'endgame',
      title: 'Little Pawn, Big Finish',
      hint: 'Push the pawn one square. Pawns give check diagonally!'
    },
    {
      fen: '7k/5P2/6K1/8/8/8/8/8 w - - 0 1',
      type: 'mate1', mateIn: 1, phase: 'endgame',
      title: 'Promotion Party',
      hint: 'The pawn is one step from becoming a queen — and that new queen ends the game.'
    },
    {
      fen: '3rkr2/3p1p2/8/8/8/8/8/Q5K1 w - - 0 1',
      type: 'mate1', mateIn: 1, phase: 'middlegame',
      title: 'Epaulette Mate',
      hint: 'The rooks and pawns block every escape. Bring the queen onto the king\'s file.'
    },
    {
      fen: '7k/4N1pp/6P1/8/8/8/8/4K2R w - - 0 1',
      type: 'mate1', mateIn: 1, phase: 'endgame',
      title: 'Anastasia\'s Mate',
      hint: 'The knight covers the escape square. Now the rook can crash through on the edge.'
    },
    {
      fen: '1k6/ppp5/8/8/8/8/8/6KR w - - 0 1',
      type: 'mate1', mateIn: 1, phase: 'endgame',
      title: 'Rook Across the Top',
      hint: 'The king hides behind its pawns on the left. Your rook can sweep the whole top row.'
    },
    {
      fen: 'k7/8/1QK5/8/8/8/8/8 w - - 0 1',
      type: 'mate1', mateIn: 1, phase: 'endgame',
      title: 'Queen in the Other Corner',
      hint: 'Your king stands guard. Step the queen right beside the enemy king.'
    },
    {
      fen: 'k7/p1P5/2K5/8/8/8/8/8 w - - 0 1',
      type: 'mate1', mateIn: 1, phase: 'endgame',
      title: 'Crown on the Left',
      hint: 'Promote the pawn. The new queen covers every escape.'
    },
    {
      fen: '2rkr3/2p1p3/8/8/8/8/8/6KQ w - - 0 1',
      type: 'mate1', mateIn: 1, phase: 'middlegame',
      title: 'Epaulette on the Left',
      hint: 'The rooks and pawns block every escape. Bring the queen onto the king\'s file.'
    },
    {
      fen: 'k7/pp1N4/1P6/8/8/8/8/R3K3 w - - 0 1',
      type: 'mate1', mateIn: 1, phase: 'endgame',
      title: 'Anastasia on the Left',
      hint: 'The knight covers the escape square and your pawn guards the rook. Crash through!'
    },
    {
      fen: '7k/7p/6R1/8/8/8/8/1R5K w - - 0 1',
      type: 'mate1', mateIn: 1, phase: 'endgame',
      title: 'Rook Ladder Finish',
      hint: 'One rook already fences the king in. The other rook delivers mate on the top row.'
    },
    {
      fen: '6rk/5Ppp/4B3/8/8/8/8/7K w - - 0 1',
      type: 'mate1', mateIn: 1, phase: 'endgame',
      title: 'Capture and Crown',
      hint: 'Take the rook and promote. Your bishop guards the new queen.'
    },
    {
      fen: '2kr4/1pp2ppp/8/6B1/8/8/8/3R2K1 w - - 0 1',
      type: 'mate1', mateIn: 1, phase: 'middlegame',
      title: 'Opera Mate',
      hint: 'Your bishop guards the back rank. Trade rooks and it is checkmate.'
    },
    {
      fen: '7k/6pp/8/8/8/2B5/6Q1/7K w - - 0 1',
      type: 'mate1', mateIn: 1, phase: 'middlegame',
      title: 'Bishop Guards the Queen',
      hint: 'The bishop watches the pawn next to the king. The queen can take it safely.'
    },
    {
      fen: 'rn1q1bnr/ppp1kB1p/3p2p1/4N3/4P3/2N5/PPPP1PPP/R1BbK2R w KQ - 0 1',
      type: 'mate1', mateIn: 1, phase: 'opening',
      title: "Legal's Mate",
      hint: 'The bishop already guards the king. A knight jump finishes the trap.'
    },
    {
      fen: '2k5/1p6/B1P5/8/5B2/8/8/3RK3 w - - 0 1',
      type: 'mate1', mateIn: 1, phase: 'middlegame',
      title: "Boden's Mate",
      hint: 'Two bishops criss-cross. Take the pawn beside the king — every escape is covered.'
    },

    {
      fen: '7k/6pp/4B1P1/8/8/8/8/6KR w - - 0 1',
      type: 'mate1', mateIn: 1, phase: 'endgame',
      title: "Greco's Mate",
      hint: 'Your bishop covers the escape square and your pawn guards the corner. Send the rook straight up the edge.'
    },
    {
      fen: '7k/7p/6P1/8/8/8/8/4K2Q w - - 0 1',
      type: 'mate1', mateIn: 1, phase: 'middlegame',
      title: "Damiano's Mate",
      hint: 'Your pawn guards the square beside the king. The queen can safely take the pawn there.'
    },

    {
      fen: 'k7/8/2N5/8/8/8/8/1R4K1 w - - 0 1',
      type: 'mate1', mateIn: 1, phase: 'endgame',
      title: 'Arabian Mate',
      hint: 'Your knight guards both escape squares. Bring the rook right beside the king.'
    },

    // ------------------------------------------------------ mate in 2 --
    {
      fen: 'r5k1/5ppp/8/8/8/8/3Q1PPP/3R2K1 w - - 0 1',
      type: 'mate2', mateIn: 2, phase: 'middlegame',
      title: 'Queen Sacrifice on the Back Rank',
      hint: 'Offer the queen on the back rank. When the rook takes her, your rook finishes the job.'
    },
    {
      fen: 'r5k1/4Pppp/8/8/8/8/8/4R1K1 w - - 0 1',
      type: 'mate2', mateIn: 2, phase: 'endgame',
      title: 'Promote and Punish',
      hint: 'Make a new queen on the back rank. The rook has to take her — then your rook recaptures.'
    },
    {
      fen: '7k/8/8/8/8/8/8/RR5K w - - 0 1',
      type: 'mate2', mateIn: 2, phase: 'endgame',
      title: 'The Ladder',
      hint: 'Use one rook to fence the king in, then the other rook delivers mate. Like climbing a ladder!'
    },
    {
      fen: 'k7/8/2K5/8/8/8/8/3Q4 w - - 0 1',
      type: 'mate2', mateIn: 2, phase: 'endgame',
      title: 'Queen and King Teamwork',
      hint: 'Threaten mate on b7. The king has only one square to run to — then the queen finishes beside it.'
    },
    {
      fen: '6k1/5ppp/5P2/7Q/2B5/8/8/6K1 w - - 0 1',
      type: 'mate2', mateIn: 2, phase: 'middlegame',
      title: 'The Pawn Guards the Mate',
      hint: 'Capture the pawn in front of the king with check. When he sidesteps, your little pawn guards the final blow.'
    },
    {
      fen: '3r3k/4N1pp/8/5P2/Q7/8/8/4K2R w - - 0 1',
      type: 'mate2', mateIn: 2, phase: 'middlegame',
      title: 'Rook Sacrifice, Queen Finish',
      hint: 'Smash the rook into the pawn shield. When the king captures, the queen slides across with mate.'
    },
    {
      fen: '1k5r/ppp5/8/8/8/8/4QPPP/4R1K1 w - - 0 1',
      type: 'mate2', mateIn: 2, phase: 'middlegame',
      title: 'Queen Sacrifice on the Left',
      hint: 'Offer the queen on the back rank. When the rook takes her, your rook finishes the job.'
    },
    {
      fen: '1k5r/pppP4/8/8/8/8/8/3R2K1 w - - 0 1',
      type: 'mate2', mateIn: 2, phase: 'endgame',
      title: 'Promote and Punish on the Left',
      hint: 'Make a new queen on the back rank. The rook has to take her — then your rook recaptures.'
    },
    {
      fen: 'k7/8/8/8/8/8/8/4K1RR w - - 0 1',
      type: 'mate2', mateIn: 2, phase: 'endgame',
      title: 'The Ladder on the Left',
      hint: 'One rook fences the king in, the other rook mates on the top row. Like climbing a ladder!'
    },
    {
      fen: '1k6/ppp5/2P5/Q7/5B2/8/8/6K1 w - - 0 1',
      type: 'mate2', mateIn: 2, phase: 'middlegame',
      title: 'The Pawn Guards the Mate on the Left',
      hint: 'Capture the pawn in front of the king with check. When he sidesteps, your pawn guards the final blow.'
    },
    {
      fen: '6k1/5ppp/8/8/2B5/8/8/5QK1 w - - 0 1',
      type: 'mate2', mateIn: 2, phase: 'middlegame',
      title: 'Bishop and Queen Battery',
      hint: 'The bishop guards the pawn in front of the king. Take it with the queen, then finish on the back rank.',
      daily: '2026-12-26'
    },
    {
      fen: 'k7/8/2K5/8/8/8/8/3R4 w - - 0 1',
      type: 'mate2', mateIn: 2, phase: 'endgame',
      title: 'Rook and King Teamwork',
      hint: 'Your king already covers the escape squares. Drive the king to the corner, then mate with the rook.'
    },
    {
      fen: '5r1k/6pp/7N/3Q4/8/8/8/6K1 w - - 0 1',
      type: 'mate2', mateIn: 2, phase: 'middlegame',
      title: 'The Smothered Finish',
      hint: 'Offer the queen in the corner. When the rook takes her, the knight mates a king boxed in by its own pieces.'
    },

    {
      fen: 'r3k3/p1pp1p2/1P6/7Q/2B5/8/8/4K3 w - - 0 1',
      type: 'mate2', mateIn: 2, phase: 'middlegame',
      title: 'Max Lange Mate',
      hint: 'Take the pawn beside the king with your queen — your bishop guards her. Then send her to the back rank.',
      daily: '2026-12-29'
    },
    {
      fen: '5rk1/5ppp/8/8/6N1/2B5/8/4K1Q1 w - - 0 1',
      type: 'mate2', mateIn: 2, phase: 'middlegame',
      title: 'The Knight Opens the Door',
      hint: 'Check with the knight. However Black answers, the queen lands on g7 next, guarded by the bishop.'
    },

    // ------------------------------------------------------ mate in 3 --
    {
      fen: 'r5k1/5ppp/2b5/8/8/8/3Q1PPP/3RR1K1 w - - 0 1',
      type: 'mate3', mateIn: 3, phase: 'middlegame',
      title: 'The Bishop Blocks the Door',
      hint: 'Sacrifice the queen, then the rook. A bishop will block the door — take it for mate.',
      solution: [
        { from: 'd2', to: 'd8' }, { from: 'a8', to: 'd8' },
        { from: 'd1', to: 'd8' }, { from: 'c6', to: 'e8' },
        { from: 'e1', to: 'e8' }
      ]
    },
    {
      fen: '1k5r/ppp5/5b2/8/8/8/PPP1Q3/1K1RR3 w - - 0 1',
      type: 'mate3', mateIn: 3, phase: 'middlegame',
      title: 'The Bishop Blocks the Other Door',
      hint: 'Sacrifice the queen, then the rook. A bishop will block the door — take it for mate.',
      solution: [
        { from: 'e2', to: 'e8' }, { from: 'h8', to: 'e8' },
        { from: 'e1', to: 'e8' }, { from: 'f6', to: 'd8' },
        { from: 'd1', to: 'd8' }
      ]
    },
    {
      fen: 'r5k1/2n2ppp/8/8/8/8/3Q1PPP/3RR1K1 w - - 0 1',
      type: 'mate3', mateIn: 3, phase: 'middlegame',
      title: 'The Knight Blocks the Door',
      hint: 'Sacrifice the queen, then the rook. A knight will block the door — take it for mate.',
      solution: [
        { from: 'd2', to: 'd8' }, { from: 'a8', to: 'd8' },
        { from: 'd1', to: 'd8' }, { from: 'c7', to: 'e8' },
        { from: 'e1', to: 'e8' }
      ],
      daily: '2026-12-28'
    },
    {
      fen: 'r4rk1/ppp2Npp/4P3/8/8/3B4/PPPP1PP1/3Q1RK1 w - - 0 1',
      type: 'mate3', mateIn: 3, phase: 'middlegame',
      title: 'The Greek Gift',
      hint: 'Sacrifice the bishop by the king. Then the queen chases him back and finishes in the corner.',
      solution: [
        { from: 'd3', to: 'h7' }, { from: 'g8', to: 'h7' },
        { from: 'd1', to: 'h5' }, { from: 'h7', to: 'g8' },
        { from: 'h5', to: 'h8' }
      ]
    },

    {
      fen: '5rk1/pp3Npp/2p5/3Q4/8/1B6/5PPP/6K1 w - - 0 1',
      type: 'mate3', mateIn: 3, phase: 'middlegame',
      title: "Philidor's Legacy",
      hint: 'Jump the knight beside the king — it uncovers the bishop for a double check. Then offer the queen in the corner.',
      solution: [
        { from: 'f7', to: 'h6' }, { from: 'g8', to: 'h8' },
        { from: 'd5', to: 'g8' }, { from: 'f8', to: 'g8' },
        { from: 'h6', to: 'f7' }
      ],
      daily: '2026-12-31'
    },

    // ------------------------------------------------- win material --
    {
      fen: 'r3k3/pp3ppp/8/1N6/8/8/PP3PPP/4K3 w - - 0 1',
      type: 'win-material', phase: 'middlegame',
      title: 'The Knight Fork',
      hint: 'Knights attack two things at once. Check the king and the rook at the same time.',
      goal: 'Win the rook', gain: 5,
      solution: [
        { from: 'b5', to: 'c7' }, { from: 'e8', to: 'd8' },
        { from: 'c7', to: 'a8' }
      ],
      daily: '2026-12-27'
    },
    {
      fen: '4k3/8/2n5/1B6/3P4/8/8/4K3 w - - 0 1',
      type: 'win-material', phase: 'middlegame',
      title: 'The Pin',
      hint: 'The knight cannot move — your bishop pins it to the king. Attack it with the pawn.',
      goal: 'Win the knight', gain: 3,
      solution: [
        { from: 'd4', to: 'd5' }, { from: 'e8', to: 'f7' },
        { from: 'd5', to: 'c6' }
      ]
    },
    {
      fen: '8/1p3ppp/8/4k2q/8/8/1P3PPP/R3K3 w - - 0 1',
      type: 'win-material', phase: 'middlegame',
      title: 'The Skewer',
      hint: 'Check the king along the row. When he steps aside, the queen behind him is yours.',
      goal: 'Win the queen', gain: 9,
      solution: [
        { from: 'a1', to: 'a5' }, { from: 'e5', to: 'd6' },
        { from: 'a5', to: 'h5' }
      ]
    },
    {
      fen: '4q1k1/5ppp/8/8/4N3/8/5PPP/4RK2 w - - 0 1',
      type: 'win-material', phase: 'middlegame',
      title: 'Discovered Attack',
      hint: 'Move the knight with check. It uncovers your rook, which is suddenly aiming at the queen.',
      goal: 'Win the queen', gain: 9,
      solution: [
        { from: 'e4', to: 'f6' }, { from: 'g8', to: 'h8' },
        { from: 'e1', to: 'e8' }
      ]
    },
    {
      fen: 'n3k3/8/1P6/8/8/8/8/R3K3 w - - 0 1',
      type: 'win-material', phase: 'endgame',
      title: 'Trapped Knight',
      hint: 'The knight in the corner has nowhere to go — your pawn covers its escapes.',
      goal: 'Win the knight', gain: 3,
      solution: [
        { from: 'a1', to: 'a8' }
      ]
    },
    {
      fen: '2k4r/1pp5/8/8/Q7/8/5PPP/6K1 w - - 0 1',
      type: 'win-material', phase: 'middlegame',
      title: 'Queen Skewer',
      hint: 'Check along the top row. The king must step aside, and the rook behind him falls.',
      goal: 'Win the rook', gain: 5,
      solution: [
        { from: 'a4', to: 'a8' }, { from: 'c8', to: 'd7' },
        { from: 'a8', to: 'h8' }
      ]
    },
    {
      fen: '6r1/8/8/3k4/8/8/8/1B2K3 w - - 0 1',
      type: 'win-material', phase: 'endgame',
      title: 'Bishop Skewer',
      hint: 'Check the king on the long diagonal. The rook sits right behind him.',
      goal: 'Win the rook', gain: 5,
      solution: [
        { from: 'b1', to: 'a2' }, { from: 'd5', to: 'c6' },
        { from: 'a2', to: 'g8' }
      ]
    },
    {
      fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 1',
      type: 'win-material', phase: 'opening',
      title: 'Knight Raid',
      hint: 'Send the knight toward the weak pawn by the king. Your bishop guards it, so it can fork queen and rook.',
      goal: 'Win the rook and a pawn', gain: 6,
      solution: [
        { from: 'f3', to: 'g5' }, { from: 'h7', to: 'h6' },
        { from: 'g5', to: 'f7' }, { from: 'd8', to: 'e7' },
        { from: 'f7', to: 'h8' }
      ]
    },
    {
      fen: '4k3/8/2n1b3/8/3P4/2N5/8/4K3 w - - 0 1',
      type: 'win-material', phase: 'endgame',
      title: 'Pawn Fork',
      hint: 'One pawn step can attack two pieces at once. Your knight guards the pawn.',
      goal: 'Win a piece', gain: 3,
      solution: [
        { from: 'd4', to: 'd5' }, { from: 'c6', to: 'b8' },
        { from: 'd5', to: 'e6' }
      ]
    },
    {
      fen: 'r1bqkb1r/pppp1ppp/2n1pn2/6B1/4P3/5N2/PPPP1PPP/RN1QKB1R w KQkq - 0 1',
      type: 'win-material', phase: 'opening',
      title: 'Pin and Push',
      hint: 'Your bishop pins the knight to the queen. Push the pawn at the knight — if it runs, the queen is exposed.',
      goal: 'Win the queen for a bishop', gain: 6,
      solution: [
        { from: 'e4', to: 'e5' }, { from: 'f6', to: 'd5' },
        { from: 'g5', to: 'd8' }
      ]
    },
    {
      fen: 'r1bqkb1r/ppp2ppp/2n5/3np1N1/2B5/8/PPPP1PPP/RNBQK2R w KQkq - 0 1',
      type: 'win-material', phase: 'opening',
      title: 'The Fried Liver',
      hint: 'Sacrifice the knight on f7 to drag the king into the open. Then check with the queen and collect the knight in the centre.',
      goal: 'Win a pawn and attack the king', gain: 1,
      solution: [
        { from: 'g5', to: 'f7' }, { from: 'e8', to: 'f7' },
        { from: 'd1', to: 'f3' }, { from: 'f7', to: 'e6' },
        { from: 'f3', to: 'd5' }
      ]
    },
    {
      fen: '1k6/1P6/B7/8/8/8/8/4K2R w - - 0 1',
      type: 'win-material', phase: 'endgame',
      title: 'The Decoy',
      hint: 'The king is guarding the promotion square. Check him away with the rook, then crown the pawn.',
      goal: 'Promote the pawn', gain: 8,
      solution: [
        { from: 'h1', to: 'h8' }, { from: 'b8', to: 'a7' },
        { from: 'b7', to: 'b8', promotion: 'q' }
      ],
      daily: '2026-12-30'
    },
    {
      fen: 'r1bq1rk1/ppp2ppp/2np1n2/4p3/1bP1P3/2NP1N2/PPB2PPP/R1BQ1RK1 w - - 0 1',
      type: 'win-material', phase: 'opening',
      title: "Noah's Ark Trap",
      hint: 'Chase the bishop with pawns, one step at a time. The last pawn push leaves it nowhere safe to run.',
      goal: 'Trap and win the bishop', gain: 3,
      solution: [
        { from: 'a2', to: 'a3' }, { from: 'b4', to: 'a5' },
        { from: 'b2', to: 'b4' }, { from: 'a5', to: 'b6' },
        { from: 'c4', to: 'c5' }, { from: 'a7', to: 'a6' },
        { from: 'c5', to: 'b6' }
      ]
    },
    {
      fen: '7k/5ppp/4P3/6N1/8/B2B4/8/4K2R w - - 0 1',
      type: 'mate2', mateIn: 2, phase: 'middlegame',
      title: "Blackburne's Net",
      hint: 'A knight check drives the king out of the corner. Then a bishop lands beside him, guarded by the rook.',
      daily: '2027-01-01'
    },
    {
      fen: '7k/7p/6P1/8/2B5/8/8/4K2R w - - 0 1',
      type: 'mate1', mateIn: 1, phase: 'endgame',
      title: "Anderssen's Mate",
      hint: "Your pawn and bishop cover the king's escapes. The rook can take the pawn in the corner."
    },
    {
      fen: '6k1/5ppp/8/4N2q/6PP/8/3BBP2/6K1 w - - 0 1',
      type: 'win-material', phase: 'middlegame',
      title: 'No Way Out',
      hint: 'The queen is short of squares. Close the last door with your bishop, and every square she can reach is guarded.',
      goal: 'Win the queen', gain: 8,
      solution: [
        { from: 'd2', to: 'g5' }, { from: 'h5', to: 'g4' },
        { from: 'e2', to: 'g4' }
      ]
    }
  ];
});
