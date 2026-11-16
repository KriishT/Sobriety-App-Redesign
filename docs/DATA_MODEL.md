# Data Model

Everything the app stores and where. Field names are exactly as written by the code (camelCase in Firestore; the CSV exports use snake_case).

## Firestore (project `sobreity-test`)

Two collections. **Every read in the app filters `where('userUid','==',uid)`** and does the rest client-side (no composite indexes exist or are needed).

### `sessions` — one doc per Full Session (written by `lib/saveSession.ts`)

| Field | Notes |
|---|---|
| `participantId` | `EMPATICA_PARTICIPANT.fullId`, e.g. `"2872-1-1-05"` |
| `userUid`, `userEmail` | from Firebase Auth |
| `mode` | always `'full_session'` |
| `status` | `'partial'` (autosaved after each game) → `'complete'` (session-results). Also `'abandoned'` (dashboard "Dismiss") |
| `startTime`, `endTime` | ISO strings. `endTime` is "now" at each save, so partial docs have a moving end |
| `durationSeconds` | `endTime − startTime` (start is reset on a stale resume, >15 min) |
| `games` | `{ [gameKey]: metrics }` for **all 9 queued games**; unplayed ones are `DEFAULT_GAME_METRICS` with `played:false` |
| `gameTimes` | `{ [gameKey]: ISO start }` — only played games. Used for resume (`gamesCompleted = #keys`) and for Empatica windows |
| `gameQueue` | the shuffled order |
| `empaticaSessionStatus` | `'pending' \| 'partial' \| 'fetched' \| 'unavailable'` (see state machine below) |
| `empaticaOrgId, empaticaSiteId, empaticaParticipantId, empaticaDeviceId, empaticaSubjectId` | S3 path components, copied at save time |
| `createdAt` | `serverTimestamp()` on create only |
| `empaticaFetchedAt` | set by the HTTP refetch function / scripts |

For `walk_and_turn` / `single_leg_stand` entries `saveSession` adds `empaticaStatus` (`'pending'` if `gameTimes[game]` exists else `'unavailable'`) and `empaticaData: null`; the Cloud Function later replaces `empaticaData`.

**Update semantics**: when `existingDocId` is known, `saveSession` does `updateDoc` with **dot-notation per game** (`games.dsst`, …) plus the top-level fields. This means a later partial save never overwrites a background patch landing on a *different* game; but it *does* overwrite the whole `games.<game>` object of any game present in `results` (so `updateGameResult` must merge into memory first — it does).

### `game_results` — one doc per individual-mode game (written by `saveGameResult`)

`gameType`, `participantId`, `userUid`, `userEmail`, `sessionType` (`'individual'` default), `startTime`, `endTime`, `durationSeconds`, `metrics`, `createdAt`; for SLS/WAT additionally `empaticaStatus:'pending'`, `empaticaStartTime`, `empaticaEndTime`, `empatica{OrgId,SiteId,ParticipantId,DeviceId,SubjectId}` (the function fills `empaticaData`, `empaticaFirstFetchAt`, `empaticaFetchedAt`).

Readers treat docs without `sessionType` as legacy individual. In practice the games never pass `'full_session'` here — full-session data lives only in `sessions`.

### Per-game `metrics` shapes

See [GAMES.md](GAMES.md) for each game's metrics. Defaults for unplayed games (`DEFAULT_GAME_METRICS` in `SessionContext.tsx`):

```
visual_pursuit  {apiSuccess:false, played:false}
dsst            {score:0, accuracy:0, totalAttempts:0, played:false}
tongue_twister  {phrasesCompleted:0, correctReadings:0, avgJitter:0, avgShimmer:0, avgPhonemeErrorRate:0, avgSpeakingRate:0, played:false}
choice_reaction {avgPressReactionTimeMs:0, avgReleaseReactionTimeMs:0, timeDeltaSeconds:0, played:false}
stroop_naming   {score:0, accuracy:0, totalAttempts:0, avgReactionTimeMs:0, timeDeltaSeconds:0, played:false}
trail_task      {completionTimeSeconds:0, errorCount:0, played:false}
typing_game     {wpm:0, accuracy:0, efficiency:0, played:false}
single_leg_stand{stabilityScore:0, sampleCount:0, averageGyro:{x:0,y:0,z:0}, played:false}
walk_and_turn   {stabilityScore:0, forwardGyroAvg:0, backGyroAvg:0, totalSamples:0, played:false}
```

Note: **played games do not carry `played:true`** — "played" is `metrics.played !== false` (and `skipped` is treated as not played in readers/exports). A game that appears in `gameTimes` was played.

Primary score per game used for trend cards (`extractPrimaryScore`): dsst/stroop → `accuracy`; typing → `wpm`; SLS/WAT → `stabilityScore`; choice_reaction → `avgPressReactionTimeMs`; trail_task → `completionTimeSeconds`; tongue_twister → `phrasesCompleted`; visual_pursuit → none (handled via `vpAvgPupilPct` in Statistics).

### Empatica fields on a game (`empaticaData`)

Keys are the metric name with `-` → `_`:

```
pulse_rate, accelerometers_std, step_counts (WAT only), activity_intensity,
body_position (SLS only)
```

Row shapes: numeric metrics (`pulse_rate`, `accelerometers_std`, `step_counts`): `{timestamp(ms), datetime, value:number}`; categorical (`activity_intensity`): `{…, value:string}`; dual-categorical (`body_position`): `{timestamp, datetime, valueLeft:string|null, valueRight:string|null}`.

Source CSV columns (per-minute files): col0 = unix ms timestamp, col1 = datetime, col3 = value (col4 = right value for body-position). Rows with an empty value are skipped. A "fix-empatica-parsing" change (commit `f7ce860`) added the categorical handling — older docs may have mis-parsed `activity_intensity` / `body_position`; `scripts/refetch-empatica.js` re-fetches them.

### Empatica status state machine

Per game (`empaticaStatus`) and per session (`empaticaSessionStatus` — derived from its Empatica games):

```
pending ──(now ≥ first boundary AND data found)──► partial ──(now ≥ second boundary)──► fetched
   │                (no data yet → stays pending, retried each 5-min run)
   └──────── game older than 3 h without success ──► unavailable
```

`first = next 10-min wall-clock mark after game start + 2 min`; `second = first + 10 min`. (The watch uploads to S3 about every 10 minutes; the second fetch overwrites with more complete data.) Session status: all Empatica games `fetched|unavailable` → `fetched`; any `partial` → `partial`; else `pending`. The HTTP `refetchSession` function ignores the 3 h limit and forces `fetched`/`unavailable`.

## Firebase Storage (bucket `sobreity-test.firebasestorage.app`)

| Path | Content |
|---|---|
| `videos/<subjectId>/visual_pursuit/<subjectId>_<epochMs>_<side>_<orientation>.mp4` | one per VP round (`vertical_left` → `…_left_vertical.mp4`) |
| `audio/<participantFullId>/tongue_twister/<idx>_<phrase-sanitized-30ch>_<epochMs>.m4a` | one per recorded phrase |

Uploads go direct to the REST endpoint with the user's ID token (so Storage rules must allow authenticated writes). Download URLs (`getDownloadURL`) are what's stored in Firestore.

## Empatica S3 (read-only, external)

Bucket `empatica-us-east-1-prod-data` (us-east-1). Key:

```
v2/{orgId}/{siteId}/{participantId}/participant_data/{YYYY-MM-DD}/{deviceId}/digital_biomarkers/aggregated_per_minute/{subjectId}_{YYYY-MM-DD}_{metric}.csv
metric ∈ pulse-rate | accelerometers-std | step-counts | activity-intensity | body-position
```

`{YYYY-MM-DD}` is the **UTC** date of the game start (`toISOString().slice(0,10)`) — be careful with sessions that straddle UTC midnight. Time filtering: client keeps rows within `[start−60s, end+60s]`; the Cloud Function keeps `[floor(start to minute), end]` (individual) or `[floor(start), floor(start)+60s]` (session games — a **1-minute window only**, so a Walk-and-Turn that spans >1 minute loses later minutes).

## Local device storage (AsyncStorage keys)

| Key | Owner | Content |
|---|---|---|
| `@participant_config` | `participantConfig.ts` | `ParticipantConfig` JSON |
| `@pending_session_<participantId>_<startMs>` | `sessionQueue.ts` | `PendingSession` (args for `saveSession`) |
| `@vp_upload_queue` | `uploadQueue.ts` | JSON array of `PendingUpload` (video or audio) |
| Firebase Auth persistence keys | firebase | auth session |

Files on disk: VP/TT recordings in `FileSystem.documentDirectory` until uploaded (then deleted).

## CSV exports (checked into the working tree, untracked)

`scripts/export-sessions-csv.js` writes a folder per date range: `01_session_overview.csv`, `02_dsst.csv`, `03_stroop_naming.csv`, `04_typing_game.csv`, `05_choice_reaction.csv`, `06_trail_task.csv`, `07_tongue_twister.csv`, `08_single_leg_stand.csv`, `09_walk_and_turn.csv`, `10_visual_pursuit.csv`. Join key: `session_id` (+ `participant_id`, `user_email`). Arrays are flattened to numbered columns (`item_time_ms.0` = DSST symbol appearance → Submit, `item_initiation_time_ms.0` = appearance → first touch, `round.0.press`, `pulse_rate.3.value`, …). The existing `june*` exports pre-date `item_initiation_time_ms`. Existing folders: `june20-21/` (45 sessions), `june28-29/` (35 sessions). The older `sessions_june*.csv` are an earlier flat export format (camelCase headers, `gameTimes` as a JSON-ish column too). The date ranges are hard-coded in the script's `RANGES`.

Study notes: for June 28–29 several participants had the wrong ID entered; `scripts/fix-participant-ids.js` corrected `participantId`, `empaticaSubjectId`, `empaticaParticipantId`, `empaticaDeviceId` for 4 users (mapping in the script), after which `refetch-empatica.js` re-pulled watch data.
