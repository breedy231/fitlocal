import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';
import { classifyEquipment } from './lib/equipment-classifier.js';
import { CARDIO_PATTERN, kgToLbs } from 'fitlocal-shared';
import { localDate } from './lib/dates.js';
import { performedSetSql } from './lib/performed-sets.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Honor DATABASE_PATH so scratch mode (npm run dev:api:scratch) and prod both
// migrate the SAME file db.ts opens. Without this, migrations always hit the
// real fitlocal.db even when the server is pointed at a scratch copy — harmless
// for idempotent ALTERs, but a data-writing migration (e.g. #63) could mutate
// real workout data during "isolated" write-testing.
const dbPath = process.env.DATABASE_PATH ?? path.join(__dirname, '../../../fitlocal.db');
const sqlite = new Database(dbPath);
sqlite.pragma('journal_mode = WAL');
sqlite.pragma('foreign_keys = ON');

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS workouts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    location_profile TEXT,
    notes TEXT
  );

  CREATE TABLE IF NOT EXISTS exercises (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    primary_muscles TEXT DEFAULT '[]',
    secondary_muscles TEXT DEFAULT '[]',
    equipment TEXT DEFAULT '[]',
    movement_type TEXT
  );

  CREATE TABLE IF NOT EXISTS workout_exercises (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workout_id INTEGER NOT NULL REFERENCES workouts(id) ON DELETE CASCADE,
    exercise_id INTEGER NOT NULL REFERENCES exercises(id),
    display_order INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS sets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workout_exercise_id INTEGER NOT NULL REFERENCES workout_exercises(id) ON DELETE CASCADE,
    reps INTEGER,
    weight_kg REAL,
    is_warmup INTEGER DEFAULT 0,
    rpe REAL,
    multiplier REAL DEFAULT 1.0
  );

  CREATE TABLE IF NOT EXISTS muscle_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE
  );

  CREATE TABLE IF NOT EXISTS equipment_profiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    available_equipment TEXT DEFAULT '[]'
  );

  CREATE TABLE IF NOT EXISTS health_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    resting_hr INTEGER,
    hrv INTEGER,
    sleep_hours REAL,
    calories INTEGER,
    protein_g REAL
  );
`);

// Make equipment_profiles.name unique (needed for INSERT OR IGNORE seed below)
sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_ep_name ON equipment_profiles(name)`);

// Seed default equipment profiles (idempotent — skips if names already exist)
sqlite.exec(`
  INSERT OR IGNORE INTO equipment_profiles (name, available_equipment)
  VALUES ('Full Gym', '[]');
`);
sqlite.exec(`
  INSERT OR IGNORE INTO equipment_profiles (name, available_equipment)
  VALUES ('Travel', '["dumbbell","bodyweight","band","trx","cardio"]');
`);

// Add multiplier column if not present (Phase 2 migration)
try {
  sqlite.exec(`ALTER TABLE sets ADD COLUMN multiplier REAL DEFAULT 1.0`);
} catch {
  // Column already exists
}

// Add exercise detail columns (exercise detail feature)
for (const col of [
  'ALTER TABLE exercises ADD COLUMN description TEXT',
  'ALTER TABLE exercises ADD COLUMN image_url TEXT',
  'ALTER TABLE exercises ADD COLUMN wger_id INTEGER',
]) {
  try { sqlite.exec(col); } catch { /* Column already exists */ }
}

// Add rest_seconds column (rest timer feature)
try { sqlite.exec('ALTER TABLE exercises ADD COLUMN rest_seconds INTEGER DEFAULT 60'); } catch { /* exists */ }

// Add steps and body_weight_kg to health_snapshots
for (const col of [
  'ALTER TABLE health_snapshots ADD COLUMN steps INTEGER',
  'ALTER TABLE health_snapshots ADD COLUMN body_weight_kg REAL',
]) {
  try { sqlite.exec(col); } catch { /* Column already exists */ }
}

// Migration tracking table
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS migrations (
    key TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Set rest_seconds defaults by exercise classification (runs once)
const restMigrationApplied = sqlite.prepare("SELECT 1 FROM migrations WHERE key = 'rest_defaults_v4'").get();
if (!restMigrationApplied) {
  function classifyForRest(name: string): number {
    const n = name.toLowerCase();
    if (/treadmill|elliptical|cycling|rowing\s*machine|stationary/i.test(n)) return 0;
    if (/crunch|plank|dead.?bug|russian.?twist|windshield|knee.?raise|toe.?toucher|ab\s|v.?up/i.test(n)) return 45;
    if (/barbell|squat\s*\(|bench\s*press|deadlift|pendlay|back\s*squat|front\s*squat|overhead\s*press/i.test(n)) return 120;
    if (/dumbbell\s*(press|row|lunge|bench|squat|shoulder)|arnold\s*press/i.test(n)) return 90;
    if (/pull.?up|chin.?up|dip(?!.*cable)/i.test(n)) return 90;
    if (/pulldown|lat\s*pull|leg\s*press|hack\s*squat|smith/i.test(n)) return 90;
    return 60; // accessories: TRX, cable, curls, raises, extensions, etc.
  }

  const exercises = sqlite.prepare('SELECT id, name, rest_seconds FROM exercises').all() as { id: number; name: string; rest_seconds: number | null }[];
  const updateStmt = sqlite.prepare('UPDATE exercises SET rest_seconds = ? WHERE id = ?');

  const txn = sqlite.transaction(() => {
    for (const ex of exercises) {
      const rest = classifyForRest(ex.name);
      updateStmt.run(rest, ex.id);
    }
    sqlite.prepare("INSERT INTO migrations (key) VALUES ('rest_defaults_v4')").run();
  });
  txn();
}

// Backfill structured equipment tags from exercise names (runs once). Exercises
// were imported from Fitbod with no equipment metadata; the generator can now
// match a location profile's available equipment against these tags instead of
// the exercise name. See packages/api/src/lib/equipment-classifier.ts (GitHub #33).
// Only fills rows that are still empty so any manual corrections are preserved.
const equipMigrationApplied = sqlite.prepare("SELECT 1 FROM migrations WHERE key = 'equipment_tags_v1'").get();
if (!equipMigrationApplied) {
  const rows = sqlite.prepare("SELECT id, name, equipment FROM exercises").all() as { id: number; name: string; equipment: string | null }[];
  const updateEquip = sqlite.prepare('UPDATE exercises SET equipment = ? WHERE id = ?');

  const txn = sqlite.transaction(() => {
    for (const ex of rows) {
      const current = ex.equipment ? JSON.parse(ex.equipment) : [];
      if (Array.isArray(current) && current.length > 0) continue; // keep manual edits
      updateEquip.run(JSON.stringify(classifyEquipment(ex.name)), ex.id);
    }
    sqlite.prepare("INSERT INTO migrations (key) VALUES ('equipment_tags_v1')").run();
  });
  txn();
}

// Add superset_group column to workout_exercises
try { sqlite.exec('ALTER TABLE workout_exercises ADD COLUMN superset_group INTEGER'); } catch { /* exists */ }

// Program / routine template tables
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS programs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT,
    days_per_week INTEGER,
    duration_weeks INTEGER,
    source TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS program_days (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    program_id INTEGER NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    day_order INTEGER NOT NULL,
    muscles_focus TEXT
  );

  CREATE TABLE IF NOT EXISTS program_exercises (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    program_day_id INTEGER NOT NULL REFERENCES program_days(id) ON DELETE CASCADE,
    exercise_name TEXT NOT NULL,
    exercise_id INTEGER REFERENCES exercises(id),
    display_order INTEGER NOT NULL DEFAULT 0,
    target_sets INTEGER,
    target_reps TEXT,
    rest_seconds INTEGER,
    notes TEXT
  );

  CREATE TABLE IF NOT EXISTS active_program (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    program_id INTEGER NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    start_date TEXT NOT NULL,
    current_day_index INTEGER NOT NULL DEFAULT 0
  );
`);

// Add effort_rating to workouts (post-workout RPE, 1-10)
try { sqlite.exec('ALTER TABLE workouts ADD COLUMN effort_rating INTEGER'); } catch { /* exists */ }

// Add started_at / ended_at timestamps to workouts (ISO-8601 TEXT). Prereq for
// HR-zone tracking (#68/#59): maps HR samples to a session window, and gives a
// true session duration on its own. started_at is set on create; ended_at when
// the user finishes or leaves the active-workout page.
for (const col of [
  'ALTER TABLE workouts ADD COLUMN started_at TEXT',
  'ALTER TABLE workouts ADD COLUMN ended_at TEXT',
]) {
  try { sqlite.exec(col); } catch { /* exists */ }
}

// Add cardio_plan JSON column to programs
try { sqlite.exec('ALTER TABLE programs ADD COLUMN cardio_plan TEXT'); } catch { /* exists */ }

// Achievements table
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS achievements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    icon TEXT NOT NULL,
    unlocked_at TEXT
  );
`);

// Monthly challenges table
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS challenges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    month TEXT NOT NULL,
    type TEXT NOT NULL,
    description TEXT NOT NULL,
    target_value REAL NOT NULL,
    unit TEXT NOT NULL,
    completed INTEGER DEFAULT 0,
    completed_at TEXT
  );
`);

// User goals (single-row table for cut/bulk phase tracking)
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS user_goals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    maintenance_calories INTEGER,
    target_calories INTEGER,
    target_protein_g REAL,
    target_weight_kg REAL,
    cut_start_date TEXT,
    cut_end_date TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Configurable max heart rate for HR-zone derivation (#59). Null → fall back to
// an age-based estimate or skip zones. Edited from Settings via user_goals.
try { sqlite.exec('ALTER TABLE user_goals ADD COLUMN max_hr INTEGER'); } catch { /* exists */ }

// Leanness tracking (#132): body-fat % (0-100), lean body mass and waist, from
// Apple Health (BodyFatPercentage, LeanBodyMass, WaistCircumference) or manual entry.
for (const ddl of [
  'ALTER TABLE health_snapshots ADD COLUMN body_fat_pct REAL',
  'ALTER TABLE health_snapshots ADD COLUMN lean_mass_kg REAL',
  'ALTER TABLE health_snapshots ADD COLUMN waist_cm REAL',
]) {
  try { sqlite.exec(ddl); } catch (e) {
    if (!String((e as Error).message).includes('duplicate column name')) throw e;
  }
}

// Goal mode (#132): 'leanout' = lose fat while keeping muscle. Replaces the
// dated cut window for that goal; goal_mode_start_date lets it switch itself on
// later (e.g. when the re-entry phase ends). Null mode = legacy cut dates apply.
for (const ddl of [
  'ALTER TABLE user_goals ADD COLUMN goal_mode TEXT',
  'ALTER TABLE user_goals ADD COLUMN goal_mode_start_date TEXT',
]) {
  try { sqlite.exec(ddl); } catch (e) {
    if (!String((e as Error).message).includes('duplicate column name')) throw e;
  }
}

// Per-workout heart-rate samples (#59). Apple Watch HR is captured by an iOS
// Shortcut and POSTed to /hr-samples; the server buckets each sample into the
// workout whose [started_at, ended_at] window contains it (so capture needs no
// knowledge of workout IDs), thins to ~1 sample / 10s, and stores it here.
// avg/max + time-in-zone are derived on read. ON DELETE CASCADE so samples die
// with their workout.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS workout_hr_samples (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workout_id INTEGER NOT NULL REFERENCES workouts(id) ON DELETE CASCADE,
    t TEXT NOT NULL,
    bpm INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_workout_hr_samples_workout_id
    ON workout_hr_samples(workout_id);
`);

// Add duration_seconds column to sets (cardio tracking)
try { sqlite.exec('ALTER TABLE sets ADD COLUMN duration_seconds INTEGER'); } catch { /* exists */ }

// Promote cardio distance + resistance to first-class columns.
// Prior to this, the UI overloaded weight_kg for miles and rpe for resistance
// when rendering cardio exercises — which broke PR detection, volume math, and
// any report query that touched those columns. These stay nullable so strength
// sets are unaffected.
for (const col of [
  'ALTER TABLE sets ADD COLUMN distance_meters REAL',
  'ALTER TABLE sets ADD COLUMN resistance REAL',
]) {
  try { sqlite.exec(col); } catch { /* Column already exists */ }
}

// Routines table (lightweight trainer-provided exercise lists)
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS routines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    exercises TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Add completed column to sets (persists set completion state across reloads)
try { sqlite.exec('ALTER TABLE sets ADD COLUMN completed INTEGER DEFAULT 0'); } catch { /* exists */ }

// Performance indexes for JOIN-heavy queries
sqlite.exec(`
  CREATE INDEX IF NOT EXISTS idx_we_workout_id ON workout_exercises(workout_id);
  CREATE INDEX IF NOT EXISTS idx_we_exercise_id ON workout_exercises(exercise_id);
  CREATE INDEX IF NOT EXISTS idx_sets_we_id ON sets(workout_exercise_id);
  CREATE INDEX IF NOT EXISTS idx_workouts_date ON workouts(date);
`);

// Exercise data cleanup: fix German text, 'Is english' artifacts, embedded markup, mismatched descriptions
sqlite.exec(`
  UPDATE exercises SET description = 'Lie face down and place a foam roller under your hip flexors. Roll slowly from the hip crease to just above the knee, pausing on tight areas.'
  WHERE description LIKE '%Is english%' AND lower(name) LIKE '%hip flexor%';

  UPDATE exercises SET description = 'Place a foam roller under your chest near the armpit. Roll slowly across the pec muscles, pausing on tender areas.'
  WHERE id = 14 AND description LIKE '%calves%';

  DELETE FROM exercises WHERE name IN ('10 - 12', '8 - 10')
    AND id NOT IN (SELECT exercise_id FROM workout_exercises);

  UPDATE exercises SET description = 'The cable face pull targets the rear deltoids, rhomboids, and external rotators. Attach a rope to a cable machine at upper-chest height. Grip the rope with both hands, palms facing down, and step back to create tension. Pull the rope toward your face, separating the ends past your ears while squeezing your shoulder blades together. Hold briefly, then return with control. Keep your elbows high throughout the movement.'
  WHERE id = 74 AND name = 'Cable Face Pull';
`);

// Swap reason: log why user swapped an exercise (future training signal)
try { sqlite.exec('ALTER TABLE workout_exercises ADD COLUMN swap_reason TEXT'); } catch { /* exists */ }

// AI assistant (M3): persistent conversations + messages.
// NOTE: nothing maintains updated_at automatically — every message insert must
// explicitly UPDATE assistant_conversations.updated_at, otherwise "most recent
// conversation" ordering breaks.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS assistant_conversations (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS assistant_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL REFERENCES assistant_conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_asst_msgs_conv ON assistant_messages(conversation_id);
`);

// Assistant re-send safety: the web app gives every chat message an id, and a
// re-send of the same id is answered from the stored turn instead of running
// the model (and its tools) a second time. Null for rows from before this.
try {
  sqlite.exec('ALTER TABLE assistant_messages ADD COLUMN client_message_id TEXT');
} catch (e) {
  if (!String((e as Error).message).includes('duplicate column name')) throw e;
}
sqlite.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS idx_asst_msgs_client_id
    ON assistant_messages(client_message_id) WHERE client_message_id IS NOT NULL;
`);

// Backfill legacy cardio distance stranded in weight_kg (GitHub #63).
// Before the dedicated distance_meters column existed, the cardio UI overloaded
// weight_kg to store distance. The only rows that actually hold a real distance
// are rowing sets, where weight_kg is the meter count off the rower (e.g. ~2290).
// Those large meter-scale values copy straight across (no unit conversion).
//
// The small fractional weight_kg values seen on some cardio rows (≈1–11) are NOT
// distances — they're stray resistance/level noise (one even sits next to an
// already-correct distance_meters), so a magnitude threshold separates them out.
// CARDIO_PATTERN is matched in JS to resolve exercise IDs (never redefined in SQL).
// Idempotent: a re-run finds distance_meters already set and updates nothing.
const cardioDistanceMigrationApplied = sqlite
  .prepare("SELECT 1 FROM migrations WHERE key = 'cardio_distance_backfill_v1'")
  .get();
if (!cardioDistanceMigrationApplied) {
  const DISTANCE_MIN_METERS = 100; // floor that excludes resistance/level junk
  const allExercises = sqlite.prepare('SELECT id, name FROM exercises').all() as { id: number; name: string }[];
  const cardioIds = allExercises.filter((e) => CARDIO_PATTERN.test(e.name)).map((e) => e.id);

  const txn = sqlite.transaction(() => {
    let moved = 0;
    if (cardioIds.length > 0) {
      const placeholders = cardioIds.map(() => '?').join(',');
      const updateStmt = sqlite.prepare(`
        UPDATE sets
        SET distance_meters = weight_kg, weight_kg = NULL
        WHERE workout_exercise_id IN (
          SELECT id FROM workout_exercises WHERE exercise_id IN (${placeholders})
        )
          AND distance_meters IS NULL
          AND weight_kg IS NOT NULL
          AND weight_kg >= ?
      `);
      moved = updateStmt.run(...cardioIds, DISTANCE_MIN_METERS).changes;
    }
    sqlite.prepare("INSERT INTO migrations (key) VALUES ('cardio_distance_backfill_v1')").run();
    console.log(`Cardio distance backfill: moved ${moved} row(s) weight_kg → distance_meters`);
  });
  txn();
}

// Web Push subscriptions (#78): store browser push endpoints + ECDH keys
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS push_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    endpoint TEXT UNIQUE NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Apple cardio-session ingest (#93). Cardio isn't a separate entity — it's a
// workout_exercise + sets matching CARDIO_PATTERN inside a workout — so ingestion
// enriches a set in place. These columns tag a set as Apple-sourced and carry the
// measured energy; all nullable so the manual logging flow is untouched (NULL
// source = hand-logged).
//   external_id: Apple HKWorkout UUID, the idempotency key (one Apple session ↔ one set)
//   source:      'apple_health' when measured fields came from Apple, else NULL
//   energy_kcal: Apple-measured active energy for the session
for (const col of [
  'ALTER TABLE sets ADD COLUMN external_id TEXT',
  'ALTER TABLE sets ADD COLUMN source TEXT',
  'ALTER TABLE sets ADD COLUMN energy_kcal REAL',
]) {
  try { sqlite.exec(col); } catch { /* Column already exists */ }
}

// Hard idempotency for Apple ingest: one Apple session maps to exactly one set.
// Partial index so the many manual sets (external_id IS NULL) are exempt.
sqlite.exec(
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_sets_external_id ON sets(external_id) WHERE external_id IS NOT NULL`
);

// workouts.source: 'apple_health' only for standalone workouts created by Apple
// ingest (no overlapping manual workout). Manual workouts stay NULL.
try { sqlite.exec('ALTER TABLE workouts ADD COLUMN source TEXT'); } catch { /* exists */ }

// Per-set running/cycling splits from an Apple cardio session. Cascade-deletes
// with the set so splits die with their cardio set.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS set_splits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    set_id INTEGER NOT NULL REFERENCES sets(id) ON DELETE CASCADE,
    split_index INTEGER NOT NULL,
    distance_meters REAL NOT NULL,
    duration_seconds REAL NOT NULL,
    avg_hr INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_set_splits_set_id ON set_splits(set_id);
`);

// Injury restrictions: one active row (cleared_at IS NULL) whose rules
// hard-remove exercises from generated workouts, program days and swaps.
// JSON list columns; clearing an injury stamps cleared_at so history is kept.
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS injury_restrictions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label TEXT NOT NULL,
    notes TEXT,
    avoid_patterns TEXT NOT NULL DEFAULT '[]',
    avoid_muscles TEXT NOT NULL DEFAULT '[]',
    avoid_exercise_ids TEXT NOT NULL DEFAULT '[]',
    allow_exercise_ids TEXT NOT NULL DEFAULT '[]',
    started_at TEXT NOT NULL DEFAULT (datetime('now')),
    cleared_at TEXT
  );
`);

// Idempotency keys for back-logged workouts (POST /workouts/backlog). The client
// generates one key per form; a retry with the same key returns the workout the
// first attempt created. body_hash tells a retry (same body) from an edit made
// after the save landed (different body: 409). Deleting the workout frees its
// key (ON DELETE CASCADE).
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS backlog_keys (
    client_key TEXT PRIMARY KEY,
    workout_id INTEGER NOT NULL REFERENCES workouts(id) ON DELETE CASCADE,
    body_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// ===========================================================================
// Dec 2026 data migrations (one-shot, keyed). Kept together in this block.
// ===========================================================================

// One health row per day. POST /health-snapshots used to INSERT every time and
// nothing enforced one row per date. Merge any duplicate days first (so the
// index can always be built and a duplicate can never stop the server booting),
// then add the unique index. The oldest row of a day is kept; each column takes
// its newest non-null value, which is what a later sync would have written.
const healthUniqueApplied = sqlite
  .prepare("SELECT 1 FROM migrations WHERE key = 'health_snapshots_unique_date_v1'")
  .get();
if (!healthUniqueApplied) {
  const txn = sqlite.transaction(() => {
    const columns = (sqlite.prepare('PRAGMA table_info(health_snapshots)').all() as { name: string }[])
      .map((c) => c.name)
      .filter((name) => name !== 'id' && name !== 'date');
    const duplicateDates = sqlite
      .prepare('SELECT date FROM health_snapshots GROUP BY date HAVING COUNT(*) > 1')
      .all() as { date: string }[];
    let removed = 0;
    for (const { date } of duplicateDates) {
      const rows = sqlite
        .prepare('SELECT * FROM health_snapshots WHERE date = ? ORDER BY id DESC')
        .all(date) as Record<string, unknown>[]; // newest first
      const keepId = rows[rows.length - 1].id;
      const merged = columns.map((col) => rows.find((r) => r[col] != null)?.[col] ?? null);
      sqlite
        .prepare(`UPDATE health_snapshots SET ${columns.map((c) => `"${c}" = ?`).join(', ')} WHERE id = ?`)
        .run(...merged, keepId);
      removed += sqlite.prepare('DELETE FROM health_snapshots WHERE date = ? AND id != ?').run(date, keepId).changes;
    }
    sqlite.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_health_snapshots_date ON health_snapshots(date)');
    sqlite.prepare("INSERT INTO migrations (key) VALUES ('health_snapshots_unique_date_v1')").run();
    console.log(`Health snapshots: merged ${duplicateDates.length} duplicate day(s), removed ${removed} row(s), unique index on date added`);
  });
  txn();
}

// Past volume challenges. Their target is in lbs but progress was compared in
// kg, so a month only completed at 2.2x its target, and the route completes
// only the current month. Recompute each unfinished past volume month in lbs
// (same sum and rounding as routes/challenges.ts) and complete the ones that
// met the target. completed_at is noon UTC on the workout day the running
// total passed the target, which is that same calendar day in Chicago.
const volumeChallengeApplied = sqlite
  .prepare("SELECT 1 FROM migrations WHERE key = 'volume_challenge_recompute_v1'")
  .get();
if (!volumeChallengeApplied) {
  const txn = sqlite.transaction(() => {
    const currentMonth = localDate().slice(0, 7);
    const open = sqlite
      .prepare("SELECT id, month, target_value FROM challenges WHERE type = 'volume' AND COALESCE(completed, 0) = 0 AND month < ?")
      .all(currentMonth) as { id: number; month: string; target_value: number }[];
    const dailyVolume = sqlite.prepare(`
      SELECT w.date AS date, COALESCE(SUM(s.reps * s.weight_kg * s.multiplier), 0) AS kg
      FROM sets s
      JOIN workout_exercises we ON we.id = s.workout_exercise_id
      JOIN workouts w ON w.id = we.workout_id
      WHERE s.is_warmup = 0 AND ${performedSetSql('s')} AND w.date >= ? AND w.date <= ?
      GROUP BY w.date
      ORDER BY w.date
    `);
    const complete = sqlite.prepare('UPDATE challenges SET completed = 1, completed_at = ? WHERE id = ?');
    let completed = 0;
    for (const challenge of open) {
      const days = dailyVolume.all(`${challenge.month}-01`, `${challenge.month}-31`) as { date: string; kg: number }[];
      let totalKg = 0;
      for (const day of days) {
        totalKg += day.kg;
        if (Math.round(kgToLbs(totalKg)) >= challenge.target_value) {
          complete.run(`${day.date.slice(0, 10)}T12:00:00.000Z`, challenge.id);
          completed++;
          break;
        }
      }
    }
    sqlite.prepare("INSERT INTO migrations (key) VALUES ('volume_challenge_recompute_v1')").run();
    console.log(`Volume challenges: completed ${completed} of ${open.length} unfinished past month(s)`);
  });
  txn();
}

// ===========================================================================
// End of Dec 2026 data migrations.
// ===========================================================================

console.log('Database migrated successfully');
sqlite.close();
