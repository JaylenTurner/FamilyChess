'use strict';

/*
 * Central record book (Neon Postgres, free tier).
 *
 * Enabled only when DATABASE_URL is set; without it every function is a
 * no-op and the club runs exactly as before (on-device profiles).
 * Players never sign up: identity is the permanent per-device ID the
 * browser minted. Names are labels that update as people type new ones.
 * Each player also gets a short profile code so their history can move
 * to a new device.
 */

let sql = null;
if (process.env.DATABASE_URL) {
  try {
    const { neon } = require('@neondatabase/serverless');
    sql = neon(process.env.DATABASE_URL);
  } catch (err) {
    console.error('db: failed to init Neon client:', err.message);
    sql = null;
  }
}

let schemaReady = null;
function ensureSchema() {
  if (!sql) return Promise.resolve(false);
  if (!schemaReady) {
    schemaReady = (async () => {
      await sql`
        CREATE TABLE IF NOT EXISTS players (
          device_id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          profile_code TEXT UNIQUE NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )`;
      await sql`
        CREATE TABLE IF NOT EXISTS games (
          id BIGSERIAL PRIMARY KEY,
          game_uid TEXT UNIQUE NOT NULL,
          room_code TEXT,
          mode TEXT,
          white_device TEXT,
          black_device TEXT,
          white_name TEXT,
          black_name TEXT,
          winner_device TEXT,
          result TEXT,
          reason TEXT,
          moves JSONB,
          played_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )`;
      await sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS start_fen TEXT`;
      // Daily Puzzle leaderboard (Jaylen, 2026-12-26): one row per
      // player per day — the primary key IS the first-try rule.
      await sql`
        CREATE TABLE IF NOT EXISTS daily_results (
          puzzle_date DATE NOT NULL,
          device_id TEXT NOT NULL,
          name TEXT NOT NULL,
          time_ms INT NOT NULL,
          attempts INT NOT NULL,
          hint_used BOOLEAN NOT NULL DEFAULT FALSE,
          solved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          PRIMARY KEY (puzzle_date, device_id)
        )`;
      await sql`
        CREATE INDEX IF NOT EXISTS daily_results_date_time_idx
          ON daily_results (puzzle_date, time_ms, solved_at)`;
      return true;
    })().catch((err) => {
      console.error('db: schema init failed:', err.message);
      schemaReady = null; // retry on next call
      return false;
    });
  }
  return schemaReady;
}

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function genProfileCode() {
  let out = '';
  for (let i = 0; i < 8; i++) {
    out += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    if (i === 3) out += '-';
  }
  return out; // e.g. K7QX-9M2P
}

// Upsert a player row; returns the row (with profile_code) or null.
async function upsertPlayer(deviceId, name) {
  if (!sql || !deviceId) return null;
  if (!(await ensureSchema())) return null;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const rows = await sql`
        INSERT INTO players (device_id, name, profile_code)
        VALUES (${deviceId}, ${name || 'Player'}, ${genProfileCode()})
        ON CONFLICT (device_id) DO UPDATE
          SET name = EXCLUDED.name, last_seen_at = now()
        RETURNING device_id, name, profile_code`;
      return rows[0] || null;
    } catch (err) {
      // profile_code collision: mint another and retry
      if (String(err.message || '').includes('profile_code')) continue;
      console.error('db: upsertPlayer failed:', err.message);
      return null;
    }
  }
  return null;
}

// Record one finished game. Fire-and-forget from the game server;
// a DB hiccup must never break a live game.
// Computer wins never count (Jaylen, 2026-12-26): vs-Computer is
// local-only and must never enter the record book or leaderboards.
function isRecordableGame(rec) {
  if (!rec) return false;
  const mode = String(rec.mode || '').toLowerCase();
  if (mode === 'computer' || mode === 'local') return false;
  const names = [rec.whiteName, rec.blackName].map(
    (n) => String(n || '').trim().toLowerCase());
  return !names.includes('computer');
}

async function recordGame(rec) {
  if (!isRecordableGame(rec)) return false;
  if (!sql) return false;
  try {
    if (!(await ensureSchema())) return false;
    if (rec.whiteDevice) await upsertPlayer(rec.whiteDevice, rec.whiteName);
    if (rec.blackDevice) await upsertPlayer(rec.blackDevice, rec.blackName);
    await sql`
      INSERT INTO games (game_uid, room_code, mode, white_device, black_device,
                         white_name, black_name, winner_device, result, reason, moves,
                         start_fen)
      VALUES (${rec.gameUid}, ${rec.roomCode}, ${rec.mode}, ${rec.whiteDevice},
              ${rec.blackDevice}, ${rec.whiteName}, ${rec.blackName},
              ${rec.winnerDevice}, ${rec.result}, ${rec.reason},
              ${JSON.stringify(rec.moves || [])}::jsonb, ${rec.startFen || null})
      ON CONFLICT (game_uid) DO NOTHING`;
    return true;
  } catch (err) {
    console.error('db: recordGame failed:', err.message);
    return false;
  }
}

// Everyone's totals + the head-to-head matrix + recent games.
async function leaderboard() {
  if (!sql) return null;
  if (!(await ensureSchema())) return null;
  const players = await sql`
    SELECT p.device_id, p.name,
      COUNT(g.id) FILTER (WHERE g.winner_device = p.device_id) AS wins,
      COUNT(g.id) FILTER (WHERE g.winner_device IS NOT NULL
                            AND g.winner_device <> p.device_id) AS losses,
      COUNT(g.id) FILTER (WHERE g.winner_device IS NULL) AS draws,
      COUNT(g.id) AS games
    FROM players p
    LEFT JOIN games g
      ON (g.white_device = p.device_id OR g.black_device = p.device_id)
     AND g.mode <> 'computer'
     AND lower(g.white_name) <> 'computer'
     AND lower(g.black_name) <> 'computer'
    GROUP BY p.device_id, p.name
    ORDER BY wins DESC, games DESC`;
  const headToHead = await sql`
    SELECT white_device, black_device, winner_device, COUNT(*) AS n
    FROM games
    WHERE white_device IS NOT NULL AND black_device IS NOT NULL
      AND mode <> 'computer'
      AND lower(white_name) <> 'computer'
      AND lower(black_name) <> 'computer'
    GROUP BY white_device, black_device, winner_device`;
  const recent = await sql`
    SELECT id, white_name, black_name, winner_device, white_device, black_device,
           result, reason, mode, played_at
    FROM games
    WHERE mode <> 'computer'
      AND lower(white_name) <> 'computer'
      AND lower(black_name) <> 'computer'
    ORDER BY played_at DESC LIMIT 15`;
  // Additive (2026-12-15): per-player record in each game mode
  // (duel/koth/tournament/roundrobin), so the leaderboard dropdown can
  // show who has won how many of each. Older clients ignore it.
  let modeStats = [];
  try {
    const rows = await sql`
      SELECT p.device_id, g.mode,
        COUNT(g.id) FILTER (WHERE g.winner_device = p.device_id) AS wins,
        COUNT(g.id) FILTER (WHERE g.winner_device IS NOT NULL
                              AND g.winner_device <> p.device_id) AS losses,
        COUNT(g.id) FILTER (WHERE g.winner_device IS NULL) AS draws,
        COUNT(g.id) AS games
      FROM players p
      JOIN games g
        ON (g.white_device = p.device_id OR g.black_device = p.device_id)
       AND g.mode <> 'computer'
       AND lower(g.white_name) <> 'computer'
       AND lower(g.black_name) <> 'computer'
      GROUP BY p.device_id, g.mode`;
    modeStats = rows.map((r) => ({
      deviceId: r.device_id, mode: r.mode,
      wins: Number(r.wins), losses: Number(r.losses),
      draws: Number(r.draws), games: Number(r.games),
    }));
  } catch (err) {
    console.error('db: modeStats failed:', err.message);
  }
  return {
    players: players.map((p) => ({
      deviceId: p.device_id, name: p.name,
      wins: Number(p.wins), losses: Number(p.losses),
      draws: Number(p.draws), games: Number(p.games),
    })),
    headToHead: headToHead.map((r) => ({
      white: r.white_device, black: r.black_device,
      winner: r.winner_device, n: Number(r.n),
    })),
    modeStats,
    recent: recent.map((g) => ({
      id: Number(g.id),
      whiteName: g.white_name, blackName: g.black_name,
      winnerDevice: g.winner_device, whiteDevice: g.white_device,
      blackDevice: g.black_device, result: g.result, reason: g.reason,
      mode: g.mode, playedAt: g.played_at,
    })),
  };
}

async function profileFor(deviceId, name) {
  if (!sql || !deviceId) return null;
  const me = await upsertPlayer(deviceId, name);
  if (!me) return null;
  const board = await leaderboard();
  // Additive (2026-12-14): my own game-by-game history, newest first,
  // for profile analytics (recent form, streaks, by colour/mode/week).
  // Older clients ignore it. Capped — a family record book is small.
  let myGames = [];
  try {
    const rows = await sql`
      SELECT id, white_device, black_device, white_name, black_name,
             winner_device, result, reason, mode, played_at,
             COALESCE(jsonb_array_length(moves), 0) AS move_count
      FROM games
      WHERE (white_device = ${deviceId} OR black_device = ${deviceId})
        AND mode <> 'computer'
        AND lower(white_name) <> 'computer'
        AND lower(black_name) <> 'computer'
      ORDER BY played_at DESC, id DESC
      LIMIT 500`;
    myGames = rows.map((g) => ({
      id: Number(g.id),
      whiteDevice: g.white_device, blackDevice: g.black_device,
      whiteName: g.white_name, blackName: g.black_name,
      winnerDevice: g.winner_device, result: g.result, reason: g.reason,
      mode: g.mode, playedAt: g.played_at,
      moveCount: Number(g.move_count) || 0,
    }));
  } catch (err) {
    console.error('db: myGames failed:', err.message);
  }
  return { profileCode: me.profile_code, name: me.name, board, myGames };
}

// Move a profile to a new device: games + identity follow the code.
// The old device row is removed; the new device adopts the history.
async function claimProfile(code, newDeviceId, name) {
  if (!sql || !code || !newDeviceId) return { ok: false, error: 'missing code' };
  if (!(await ensureSchema())) return { ok: false, error: 'database unavailable' };
  const clean = String(code).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const formatted = clean.length === 8 ? clean.slice(0, 4) + '-' + clean.slice(4) : clean;
  const rows = await sql`
    SELECT device_id, name FROM players WHERE profile_code = ${formatted}`;
  if (!rows.length) return { ok: false, error: 'code not found' };
  const old = rows[0];
  if (old.device_id === newDeviceId) return { ok: true, name: old.name, already: true };
  // Make sure the new device has a row, then re-point history and merge.
  await upsertPlayer(newDeviceId, name || old.name);
  await sql`UPDATE games SET white_device = ${newDeviceId} WHERE white_device = ${old.device_id}`;
  await sql`UPDATE games SET black_device = ${newDeviceId} WHERE black_device = ${old.device_id}`;
  await sql`UPDATE games SET winner_device = ${newDeviceId} WHERE winner_device = ${old.device_id}`;
  // Daily Puzzle results follow too; if both devices solved the same
  // day, the new device's row wins (first-try key would collide).
  try {
    await sql`
      DELETE FROM daily_results old
      WHERE old.device_id = ${old.device_id}
        AND EXISTS (SELECT 1 FROM daily_results cur
                    WHERE cur.device_id = ${newDeviceId}
                      AND cur.puzzle_date = old.puzzle_date)`;
    await sql`UPDATE daily_results SET device_id = ${newDeviceId} WHERE device_id = ${old.device_id}`;
  } catch (err) {
    console.error('db: claim daily_results merge failed:', err.message);
  }
  // Keep the original profile code on the merged identity.
  await sql`DELETE FROM players WHERE device_id = ${old.device_id}`;
  await sql`UPDATE players SET profile_code = ${formatted},
              name = ${name || old.name}, last_seen_at = now()
            WHERE device_id = ${newDeviceId}`;
  return { ok: true, name: name || old.name };
}

// One finished game with its full move list, for the replay screen.
async function gameById(id) {
  if (!sql || !id) return null;
  if (!(await ensureSchema())) return null;
  const rows = await sql`
    SELECT id, mode, white_name, black_name, winner_device, white_device,
           black_device, result, reason, moves, start_fen, played_at
    FROM games WHERE id = ${id}`;
  if (!rows.length) return null;
  const g = rows[0];
  return {
    id: Number(g.id), mode: g.mode,
    whiteName: g.white_name, blackName: g.black_name,
    winnerDevice: g.winner_device, whiteDevice: g.white_device,
    blackDevice: g.black_device, result: g.result, reason: g.reason,
    moves: Array.isArray(g.moves) ? g.moves : [],
    startFen: g.start_fen || null, playedAt: g.played_at,
  };
}

// ---- Daily Puzzle leaderboard -------------------------------------------
// Rows returned here still carry device_id so the server can flag the
// caller's own row; server.js strips ids before anything is sent out.

async function dailyBoardRows(date) {
  return sql`
    SELECT device_id, name, time_ms, attempts, hint_used, solved_at
    FROM daily_results
    WHERE puzzle_date = ${date}
    ORDER BY time_ms ASC, solved_at ASC`;
}

async function dailyTotalsRows(deviceId) {
  // Grouped by NAME (Jaylen, 2026-12-26): family members re-enter
  // their name on a new browser/device and must not split into two
  // leaderboard rows. Best time per name per day counts for places.
  return sql`
    WITH best AS (
      SELECT DISTINCT ON (puzzle_date, lower(trim(name)))
        puzzle_date, lower(trim(name)) AS name_key, name, device_id,
        time_ms, solved_at
      FROM daily_results
      ORDER BY puzzle_date, lower(trim(name)), time_ms ASC, solved_at ASC
    ),
    ranked AS (
      SELECT name_key, time_ms,
        ROW_NUMBER() OVER (
          PARTITION BY puzzle_date
          ORDER BY time_ms ASC, solved_at ASC
        ) AS place
      FROM best
    ),
    agg AS (
      SELECT name_key,
        COUNT(*) FILTER (WHERE place = 1) AS firsts,
        COUNT(*) FILTER (WHERE place = 2) AS seconds,
        COUNT(*) FILTER (WHERE place = 3) AS thirds,
        COUNT(*) AS solves,
        MIN(time_ms) AS best_time_ms
      FROM ranked
      GROUP BY name_key
    ),
    latest AS (
      SELECT DISTINCT ON (lower(trim(name)))
        lower(trim(name)) AS name_key, name
      FROM daily_results
      ORDER BY lower(trim(name)), solved_at DESC
    ),
    mine AS (
      SELECT DISTINCT lower(trim(name)) AS name_key
      FROM daily_results
      WHERE device_id = ${deviceId || ''}
    )
    SELECT agg.name_key AS device_id, latest.name, agg.firsts,
           agg.seconds, agg.thirds, agg.solves, agg.best_time_ms,
           (mine.name_key IS NOT NULL) AS is_you
    FROM agg
    JOIN latest ON latest.name_key = agg.name_key
    LEFT JOIN mine ON mine.name_key = agg.name_key
    ORDER BY agg.firsts DESC, agg.seconds DESC, agg.thirds DESC,
             agg.solves DESC, agg.best_time_ms ASC`;
}

// Record a first-try Daily solve. ON CONFLICT DO NOTHING is the
// enforcement: a second submission for the same day/device is ignored
// and reported as recorded:false. Returns null when DB is unavailable.
async function recordDailyResult(rec) {
  if (!sql) return null;
  if (!(await ensureSchema())) return null;
  await upsertPlayer(rec.deviceId, rec.name);
  const inserted = await sql`
    INSERT INTO daily_results
      (puzzle_date, device_id, name, time_ms, attempts, hint_used)
    VALUES (${rec.date}, ${rec.deviceId}, ${rec.name},
            ${rec.timeMs}, ${rec.attempts}, ${!!rec.hintUsed})
    ON CONFLICT (puzzle_date, device_id) DO NOTHING
    RETURNING device_id`;
  const boardRows = await dailyBoardRows(rec.date);
  const totalsRows = await dailyTotalsRows(rec.deviceId);
  return { recorded: inserted.length > 0, boardRows, totalsRows };
}

async function dailyLeaderboard(date, deviceId) {
  if (!sql) return null;
  if (!(await ensureSchema())) return null;
  const boardRows = await dailyBoardRows(date);
  const totalsRows = await dailyTotalsRows(deviceId);
  return { boardRows, totalsRows };
}

module.exports = {
  enabled: () => !!sql,
  ensureSchema,
  upsertPlayer,
  recordGame,
  isRecordableGame,
  leaderboard,
  profileFor,
  claimProfile,
  gameById,
  recordDailyResult,
  dailyLeaderboard,
};
