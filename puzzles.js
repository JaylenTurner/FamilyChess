'use strict';
/*
 * Family Chess puzzles — handcrafted beginner mate-in-1 / mate-in-2
 * positions. UMD: window.PUZZLES in the browser, module.exports in Node.
 * Side to move (White in every puzzle) mates in `mateIn` moves.
 * Every puzzle is verified by tests/engine.test.js.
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
      mateIn: 1,
      title: 'Back-Rank Rook',
      hint: 'The king is trapped behind its own pawns. Send the rook to the back rank.'
    },
    {
      fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 1',
      mateIn: 1,
      title: "Scholar's Mate",
      hint: 'The queen and bishop both aim at the same weak pawn next to the king.'
    },
    {
      fen: '7k/8/6QK/8/8/8/8/8 w - - 0 1',
      mateIn: 1,
      title: 'Queen in the Corner',
      hint: 'Your king guards the queen. Step her right next to the enemy king.'
    },
    {
      fen: '6rk/6pp/8/4N3/8/8/8/7K w - - 0 1',
      mateIn: 1,
      title: 'Smothered Knight',
      hint: 'The king cannot move at all — its own pieces box it in. Knights jump over walls.'
    },
    {
      fen: '7k/5K1p/6P1/8/8/8/8/8 w - - 0 1',
      mateIn: 1,
      title: 'Little Pawn, Big Finish',
      hint: 'Push the pawn one square. Pawns give check diagonally!'
    },
    {
      fen: '7k/5P2/6K1/8/8/8/8/8 w - - 0 1',
      mateIn: 1,
      title: 'Promotion Party',
      hint: 'The pawn is one step from becoming a queen — and that new queen ends the game.'
    },
    {
      fen: '3rkr2/3p1p2/8/8/8/8/8/Q5K1 w - - 0 1',
      mateIn: 1,
      title: 'Epaulette Mate',
      hint: 'The rooks and pawns block every escape. Bring the queen onto the king\'s file.'
    },
    {
      fen: '7k/4N1pp/6P1/8/8/8/8/4K2R w - - 0 1',
      mateIn: 1,
      title: 'Anastasia\'s Mate',
      hint: 'The knight covers the escape square. Now the rook can crash through on the edge.'
    },

    // ------------------------------------------------------ mate in 2 --
    {
      fen: 'r5k1/5ppp/8/8/8/8/3Q1PPP/3R2K1 w - - 0 1',
      mateIn: 2,
      title: 'Queen Sacrifice on the Back Rank',
      hint: 'Offer the queen on the back rank. When the rook takes her, your rook finishes the job.'
    },
    {
      fen: 'r5k1/4Pppp/8/8/8/8/8/4R1K1 w - - 0 1',
      mateIn: 2,
      title: 'Promote and Punish',
      hint: 'Make a new queen on the back rank. The rook has to take her — then your rook recaptures.'
    },
    {
      fen: '7k/8/8/8/8/8/8/RR5K w - - 0 1',
      mateIn: 2,
      title: 'The Ladder',
      hint: 'Use one rook to fence the king in, then the other rook delivers mate. Like climbing a ladder!'
    },
    {
      fen: 'k7/8/2K5/8/8/8/8/3Q4 w - - 0 1',
      mateIn: 2,
      title: 'Queen and King Teamwork',
      hint: 'Threaten mate on b7. The king has only one square to run to — then the queen finishes beside it.'
    },
    {
      fen: '6k1/5ppp/5P2/7Q/2B5/8/8/6K1 w - - 0 1',
      mateIn: 2,
      title: 'The Pawn Guards the Mate',
      hint: 'Capture the pawn in front of the king with check. When he sidesteps, your little pawn guards the final blow.'
    },
    {
      fen: '3r3k/4N1pp/8/5P2/Q7/8/8/4K2R w - - 0 1',
      mateIn: 2,
      title: 'Rook Sacrifice, Queen Finish',
      hint: 'Smash the rook into the pawn shield. When the king captures, the queen slides across with mate.'
    }
  ];
});
