/**
 * Exports session data into organised CSV files — one file per game type.
 *
 * Output structure (one folder per date range):
 *
 *   june20-21/
 *     01_session_overview.csv
 *     02_dsst.csv
 *     03_stroop_naming.csv
 *     04_typing_game.csv
 *     05_choice_reaction.csv
 *     06_trail_task.csv
 *     07_tongue_twister.csv
 *     08_single_leg_stand.csv   ← includes all empatica minute-samples
 *     09_walk_and_turn.csv      ← includes all empatica minute-samples
 *     10_visual_pursuit.csv
 *
 * Every file shares session_id + participant_id + user_email as join keys.
 * All arrays are expanded into numbered columns (no JSON blobs).
 * No data is lost.
 *
 * Usage:
 *   node scripts/export-sessions-csv.js <path-to-service-account.json>
 */

const admin = require('../functions/node_modules/firebase-admin');
const fs    = require('fs');
const path  = require('path');

const saPath = process.argv[2];
if (!saPath) {
  console.error('Usage: node scripts/export-sessions-csv.js <service-account.json>');
  process.exit(1);
}

admin.initializeApp({
  credential: admin.credential.cert(require(path.resolve(saPath))),
  projectId:  'sobreity-test',
});

const db = admin.firestore();

const RANGES = [
  {
    label: 'june20-21',
    from:  '2026-06-19T18:00:00.000Z',
    to:    '2026-06-21T06:00:00.000Z',
  },
  {
    label: 'june28-29',
    from:  '2026-06-27T23:30:00.000Z',
    to:    '2026-06-29T06:30:00.000Z',
  },
];

// ─── Helpers ──────────────────────────────────────────────────────────────────
function ts(val) {
  if (!val) return '';
  if (typeof val.toDate === 'function') return val.toDate().toISOString();
  return String(val);
}

function v(val) {
  return (val === null || val === undefined) ? '' : val;
}

function csvCell(val) {
  if (val === null || val === undefined) return '';
  const s = String(val);
  return (s.includes(',') || s.includes('"') || s.includes('\n'))
    ? `"${s.replace(/"/g, '""')}"` : s;
}

// Flatten an array of objects into indexed columns: prefix.0.field, prefix.1.field …
// or an array of primitives: prefix.0, prefix.1 …
function expandArray(arr, prefix, out) {
  if (!Array.isArray(arr) || arr.length === 0) return;
  arr.forEach((item, i) => {
    if (item && typeof item === 'object') {
      Object.entries(item).forEach(([k, val]) => { out[`${prefix}.${i}.${k}`] = v(val); });
    } else {
      out[`${prefix}.${i}`] = v(item);
    }
  });
}

// Write rows to CSV — auto-detects columns from union of all row keys,
// then sorts them with the provided priority list first.
function writeCsv(filepath, rows, priorityCols = []) {
  if (!rows.length) { console.log(`  (empty) ${path.basename(filepath)}`); return; }

  const allKeys = new Set();
  rows.forEach(r => Object.keys(r).forEach(k => allKeys.add(k)));

  // Put priority columns first (in order), then remaining keys naturally sorted
  const rest = [...allKeys].filter(k => !priorityCols.includes(k))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  const cols = [...priorityCols.filter(c => allKeys.has(c)), ...rest];

  const lines = [cols.join(','), ...rows.map(r => cols.map(c => csvCell(r[c])).join(','))];
  fs.writeFileSync(filepath, lines.join('\r\n'), 'utf8');
  console.log(`  ✓  ${path.basename(filepath).padEnd(35)} ${rows.length} rows × ${cols.length} cols`);
}

// ─── Common session header ────────────────────────────────────────────────────
const HDR = ['session_id', 'participant_id', 'user_email', 'game_start_time', 'played'];

function hdr(id, d, gameType) {
  const gt = d.gameTimes?.[gameType];
  const g  = d.games?.[gameType];
  return {
    session_id:      id,
    participant_id:  d.participantId ?? '',
    user_email:      d.userEmail     ?? '',
    game_start_time: gt ?? '',
    played:          (!g || g.played === false || g.skipped) ? 'no' : 'yes',
  };
}

// ─── 01  Session overview ─────────────────────────────────────────────────────
function buildSessionOverview(docs) {
  return docs.map(doc => {
    const d   = doc.data();
    const out = {
      session_id:              doc.id,
      participant_id:          v(d.participantId),
      user_email:              v(d.userEmail),
      mode:                    v(d.mode),
      status:                  v(d.status),
      start_time:              v(d.startTime),
      end_time:                v(d.endTime),
      duration_seconds:        v(d.durationSeconds),
      empatica_session_status: v(d.empaticaSessionStatus),
      empatica_org_id:         v(d.empaticaOrgId),
      empatica_site_id:        v(d.empaticaSiteId),
      empatica_participant_id: v(d.empaticaParticipantId),
      empatica_subject_id:     v(d.empaticaSubjectId),
      empatica_device_id:      v(d.empaticaDeviceId),
      empatica_fetched_at:     ts(d.empaticaFetchedAt),
      created_at:              ts(d.createdAt),
    };
    // Game queue — expand array
    expandArray(d.gameQueue, 'game_queue', out);
    // Game times — each game's start time
    Object.entries(d.gameTimes ?? {}).forEach(([gt, t]) => { out[`game_time.${gt}`] = v(t); });
    return out;
  });
}

// ─── 02  DSST ─────────────────────────────────────────────────────────────────
function buildDSST(docs) {
  return docs.map(doc => {
    const d = doc.data();
    const g = d.games?.dsst ?? {};
    const out = { ...hdr(doc.id, d, 'dsst'), score: v(g.score), accuracy: v(g.accuracy), total_attempts: v(g.totalAttempts) };
    // item_time_ms            = symbol appearance → Submit press (drawing completion)
    // item_initiation_time_ms = symbol appearance → first touch   (drawing initiation); absent on older sessions
    expandArray(g.itemTimes, 'item_time_ms', out);
    expandArray(g.itemInitiationTimes, 'item_initiation_time_ms', out);
    return out;
  });
}

// ─── 03  Stroop Naming ────────────────────────────────────────────────────────
function buildStroop(docs) {
  return docs.map(doc => {
    const d = doc.data();
    const g = d.games?.stroop_naming ?? {};
    return {
      ...hdr(doc.id, d, 'stroop_naming'),
      score:               v(g.score),
      accuracy:            v(g.accuracy),
      total_attempts:      v(g.totalAttempts),
      avg_reaction_time_ms:v(g.avgReactionTimeMs),
    };
  });
}

// ─── 04  Typing Game ──────────────────────────────────────────────────────────
function buildTyping(docs) {
  return docs.map(doc => {
    const d = doc.data();
    const g = d.games?.typing_game ?? {};
    return {
      ...hdr(doc.id, d, 'typing_game'),
      wpm:                v(g.wpm),
      accuracy:           v(g.accuracy),
      correct_characters: v(g.correctCharacters),
      total_characters:   v(g.totalCharacters),
      correct_sentences:  v(g.correctSentences),
      total_sentences:    v(g.totalSentences),
      error_keystrokes:   v(g.errorKeystrokes),
      backspace_count:    v(g.backspaceCount),
      efficiency:         v(g.efficiency),
      total_keystrokes:   v(g.totalKeystrokes),
    };
  });
}

// ─── 05  Choice Reaction ──────────────────────────────────────────────────────
function buildChoiceReaction(docs) {
  return docs.map(doc => {
    const d = doc.data();
    const g = d.games?.choice_reaction ?? {};
    const out = {
      ...hdr(doc.id, d, 'choice_reaction'),
      avg_press_reaction_ms:    v(g.avgPressReactionTimeMs),
      avg_release_reaction_ms:  v(g.avgReleaseReactionTimeMs),
      errors:                   v(g.errors),
      total_rounds:             v(g.totalRounds),
      perceived_duration_seconds: v(g.perceivedDurationSeconds),
      time_delta_seconds:       v(g.timeDeltaSeconds),
    };
    // Expand each round: round.0.press, round.0.release …
    expandArray(g.roundTimes, 'round', out);
    return out;
  });
}

// ─── 06  Trail Task ───────────────────────────────────────────────────────────
function buildTrailTask(docs) {
  return docs.map(doc => {
    const d = doc.data();
    const g = d.games?.trail_task ?? {};
    const out = {
      ...hdr(doc.id, d, 'trail_task'),
      completion_time_seconds: v(g.completionTimeSeconds),
      error_count:             v(g.errorCount),
      passed:                  v(g.passed),
      circles_completed:       v(g.circlesCompleted),
      total_circles:           v(g.totalCircles),
    };
    expandArray(g.segmentTimes, 'segment_time_ms', out);
    return out;
  });
}

// ─── 07  Tongue Twister ───────────────────────────────────────────────────────
function buildTongueTwister(docs) {
  return docs.map(doc => {
    const d = doc.data();
    const g = d.games?.tongue_twister ?? {};
    const out = {
      ...hdr(doc.id, d, 'tongue_twister'),
      phrases_completed:      v(g.phrasesCompleted),
      correct_readings:       v(g.correctReadings),
      avg_jitter:             v(g.avgJitter),
      avg_shimmer:            v(g.avgShimmer),
      avg_speaking_rate:      v(g.avgSpeakingRate),
      avg_phoneme_error_rate: v(g.avgPhonemeErrorRate),
    };
    expandArray(g.audioUrls, 'audio_url', out);
    return out;
  });
}

// ─── Empatica expansion (shared by SLS + WAT) ─────────────────────────────────
function expandEmpatica(eData, out) {
  if (!eData || typeof eData !== 'object') return;
  Object.entries(eData).forEach(([metric, samples]) => {
    if (!Array.isArray(samples)) return;
    samples.forEach((s, i) => {
      out[`${metric}.${i}.timestamp`]  = v(s.timestamp);
      out[`${metric}.${i}.datetime`]   = v(s.datetime);
      if (s.valueLeft !== undefined || s.valueRight !== undefined) {
        out[`${metric}.${i}.value_left`]  = v(s.valueLeft);
        out[`${metric}.${i}.value_right`] = v(s.valueRight);
      } else {
        out[`${metric}.${i}.value`] = v(s.value);
      }
    });
  });
}

// ─── 08  Single Leg Stand ─────────────────────────────────────────────────────
function buildSLS(docs) {
  return docs.map(doc => {
    const d = doc.data();
    const g = d.games?.single_leg_stand ?? {};
    const out = {
      ...hdr(doc.id, d, 'single_leg_stand'),
      stability_score:  v(g.stabilityScore),
      sample_count:     v(g.sampleCount),
      avg_gyro_x:       v(g.averageGyro?.x),
      avg_gyro_y:       v(g.averageGyro?.y),
      avg_gyro_z:       v(g.averageGyro?.z),
      empatica_status:  v(g.empaticaStatus),
    };
    expandEmpatica(g.empaticaData, out);
    return out;
  });
}

// ─── 09  Walk and Turn ────────────────────────────────────────────────────────
function buildWAT(docs) {
  return docs.map(doc => {
    const d = doc.data();
    const g = d.games?.walk_and_turn ?? {};
    const out = {
      ...hdr(doc.id, d, 'walk_and_turn'),
      stability_score:   v(g.stabilityScore),
      total_samples:     v(g.totalSamples),
      forward_gyro_avg:  v(g.forwardGyroAvg),
      back_gyro_avg:     v(g.backGyroAvg),
      empatica_status:   v(g.empaticaStatus),
    };
    expandEmpatica(g.empaticaData, out);
    return out;
  });
}

// ─── 10  Visual Pursuit ───────────────────────────────────────────────────────
const VP_ROUNDS = ['horizontal_left', 'horizontal_right', 'vertical_left', 'vertical_right'];

function buildVP(docs) {
  return docs.map(doc => {
    const d   = doc.data();
    const g   = d.games?.visual_pursuit ?? {};
    const out = { ...hdr(doc.id, d, 'visual_pursuit'), api_success: v(g.apiSuccess) };
    VP_ROUNDS.forEach(r => {
      out[`${r}.start_time`]  = v(g.roundTimes?.[r]);
      out[`${r}.api_success`] = v(g.rounds?.[r]?.apiSuccess);
      out[`${r}.video_url`]   = v(g.rounds?.[r]?.videoUrl);
      out[`${r}.local_uri`]   = v(g.rounds?.[r]?.localUri);
    });
    return out;
  });
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log('\n=== Export Sessions → CSV ===\n');

  const snap = await db.collection('sessions').get();
  console.log(`Total sessions in Firestore: ${snap.size}\n`);

  for (const range of RANGES) {
    console.log(`── ${range.label}`);

    const docs = snap.docs
      .filter(d => {
        const st = d.data().startTime ?? '';
        return st >= range.from && st < range.to;
      })
      .sort((a, b) => a.data().startTime.localeCompare(b.data().startTime));

    console.log(`   ${docs.length} session(s) found`);
    if (!docs.length) { console.log(); continue; }

    const dir = path.resolve(range.label);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    const FILES = [
      ['01_session_overview.csv', buildSessionOverview(docs), ['session_id','participant_id','user_email','mode','status','start_time','end_time','duration_seconds']],
      ['02_dsst.csv',             buildDSST(docs),            HDR],
      ['03_stroop_naming.csv',    buildStroop(docs),          HDR],
      ['04_typing_game.csv',      buildTyping(docs),          HDR],
      ['05_choice_reaction.csv',  buildChoiceReaction(docs),  HDR],
      ['06_trail_task.csv',       buildTrailTask(docs),       HDR],
      ['07_tongue_twister.csv',   buildTongueTwister(docs),   HDR],
      ['08_single_leg_stand.csv', buildSLS(docs),             HDR],
      ['09_walk_and_turn.csv',    buildWAT(docs),             HDR],
      ['10_visual_pursuit.csv',   buildVP(docs),              HDR],
    ];

    for (const [filename, rows, priority] of FILES) {
      writeCsv(path.join(dir, filename), rows, priority);
    }

    console.log();
  }

  console.log('Done.\n');
}

main().catch(err => {
  console.error('Fatal:', err.message ?? err);
  process.exit(1);
});
