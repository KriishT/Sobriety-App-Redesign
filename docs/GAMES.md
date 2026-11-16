# The 9 Tests ("games")

Files live in `app/(tabs)/(games)/<Name>/<Name>.tsx`. Keys below are the identifiers used in Firestore, `GAME_ROUTES`, and the exports.

## Shared template

Every game screen has the same phases and wiring:

1. **Intro screen** — instruction image from `assets/ins_images/*.png` (the older `assets/inst_images/*.jpg` set is commented out), optional Lottie demo (`<Game>Demo.tsx` exists for DSST, Choice Reaction, Trail Task, Visual Pursuit), "Start" button.
2. **`<Countdown onComplete>`** (`components/Countdown.tsx`): overlay "Ready, 3, 2, 1, Go!", ~4.6 s total.
3. **Play** — many use `<GameTimer time={n} onTimeUp>` (`components/GameTimer.tsx`; 1-s interval, calls `onTimeUp` when it hits 0, `paused` supported).
4. **Finish** (`handleGameOver`/`finishGame`): build `metricsPayload`, then
   ```ts
   if (sessionMode === 'full_session') {
     completeGame('<key>', metricsPayload, startTimeDate);
     isLastGame() ? router.replace('/session-results') : router.replace('/session-transition');
   } else {
     saveGameResult('<key>', EMPATICA_PARTICIPANT.fullId, start, end, metricsPayload);
   }
   ```
5. **Results screen** (individual mode only) with `<ScoreTrendCard>` (current vs. history from Firestore via `fetchGameHistoryFull` / `fetchSessionGameHistory`).
6. **Back button** → `handleBackToDashboard`: in full-session mode `savePartialSession(); resetSession();` then `router.replace('/(tabs)/dashboard')`.

State is tracked in `useRef`s alongside `useState` so timer callbacks see current values. Metrics always include only plain JSON-able values (Firestore).

Dashboard card "time" labels (`app/(tabs)/dashboard.tsx`) are rough and **don't match actual timers** — actual durations are in the table below.

## Overview

| Key | Display name | Category | Actual play length | Input | Needs network | Empatica |
|---|---|---|---|---|---|---|
| `visual_pursuit` | Visual Pursuit | Ocular | 8 s pupil test + 4 rounds × (2 round-trips of ball) | front camera video | **Yes** (video upload + gaze API) | no |
| `dsst` | DSST | Cognitive | 60 s | touch pattern-draw on 3×3 dots | no | no |
| `tongue_twister` | Tongue Twisters | Linguistic | 30 s timer (phrases cycle) | microphone | **Yes** (audio API + upload) | no |
| `choice_reaction` | Choice Reaction | Cognitive | user stops when they *feel* 30 s passed | touch hold/release on 4 squares | no | no |
| `stroop_naming` | Stroop Naming | Cognitive | 30 s | tap one of 3 color-name buttons | no | no |
| `trail_task` | Trail Task | Cognitive | up to 60 s | touch/drag connecting circles | no | no |
| `typing_game` | Typing Challenge | Motor | 60 s | keyboard | no | no |
| `single_leg_stand` | Single Leg Stand | Balance | 2 × 10 s (right leg, then left) | gyroscope | no (watch data later) | **yes** |
| `walk_and_turn` | Walk and Turn | Gait | user-paced, 3 phases (5 steps, turn, 5 steps back) | gyroscope + text-to-speech | no (watch data later) | **yes** |

## Per-game detail

### Visual Pursuit — `VisualPursuit/VisualPursuit.tsx` (1,824 lines, the most complex file)
Gaze-tracking / nystagmus screening (analogous to the HGN field test).
- **Phases** (`TestPhase`): `intro → pupil-test` (screen-brightness animation for 8 s) → for each round `align-<round>` (calibration ovals; user fills the oval with the tested eye) → `test-<round>` → `analyzing` → `complete`.
- **Rounds** (`ROUND_ORDER`): `vertical_left, vertical_right, horizontal_left, horizontal_right`. Horizontal rounds are done with the phone physically rotated; the UI is drawn rotated accordingly.
- A ball (36 px, speed 5 px / 30 ms tick, 15-frame pauses at ends) sweeps up-down (vertical: from bottom rest position up and back) or top-down (horizontal) — **2 round-trips** per round. `expo-camera` `CameraView.recordAsync({maxDuration:300})` records each round to a separate file; files are copied from cache to `documentDirectory` (`vp_<round>_<ts>.mp4`).
- **Analysis** (`analyzeAll`, after all 4 rounds): sequentially per round → `uploadVideo` to Firebase Storage (failure → `enqueueUpload`), then `analyzeVideo` → `POST {API_BASE}/predict/video?sample_rate=4&overlay=0` (multipart field `video`, 120 s cap) which returns `{n_total_frames, n_pupil_detected, n_iris_detected, fps, duration_s, csv_url, json_url}`; then `computeNystagmus` downloads `json_url` frames and derives metrics from `gaze_offset_px`.
- **Nystagmus metrics** per round: `gazeFrames, xAmplitudePx, yAmplitudePx, xJitterPx, yJitterPx, avgGazeOffsetX/Y, xDirectionChanges, yDirectionChanges, xNystagmusScore (HAN proxy), yNystagmusScore (VAN proxy)` where score = `jitter × (directionChanges / durationSeconds)`; needs ≥ 3 gaze frames.
- **Saved metrics**: `{ videoUrls:{round:url|null}, rounds:{round:{videoUrl, localUri(if upload failed), apiSuccess, totalFrames, pupilDetected, irisDetected, fps, durationSeconds, csvUrl, jsonUrl, nystagmus}}, roundTimes:{round:ISO}, apiSuccess:bool }`.
- **Full-session**: calls `completeGame('visual_pursuit', {apiSuccess:null}, start)` (raced vs 4 s), navigates immediately, then a background job (registered with `addPendingJob`) uploads/analyzes, then `updateGameResult` + `updateSessionGameResult(sessionDocId, …)`. If the partial doc id isn't known yet it polls `getPartialSessionId()` for up to 10 s. `sessionAbortedRef` stops a late job from navigating if the user backed out.
- **Individual**: shows an "analyzing" screen, then `saveGameResult(…,'individual')` and a results card (pupil-detect %, nystagmus).
- Permission: camera (`useCameraPermissions`).

### DSST (Digit Symbol Substitution) — `DSST/DSST.tsx`
- 60 s. A digit 0–9 is shown (no immediate repeat, `getNextDigit`); the user must draw the symbol mapped to that digit on a 3×3 dot "pattern lock" grid (PanResponder). Each session picks 10 of 20 shapes at random (`shuffle(0..19).slice(0,10)`) as the digit→symbol key.
- Recognition: converts strokes to an **edge set** (long edges through a collinear middle dot are split) and compares with canonical shapes by **Jaccard distance**; order/direction/stroke count don't matter. 20 canonical symbols (`CANONICAL_SEQS`: `> ✕ Z L U ◇ N W / T + 7 Λ V Π Γ ⊓ < = H`).
- Metrics: `{ score, totalAttempts, accuracy(%), itemTimes:[ms per item], itemInitiationTimes:[ms per item] }`.
- **Per-item timing** (both clocks start the instant the digit/symbol appears on screen, and restart when the next one appears after the 700 ms feedback):
  - `itemInitiationTimes[i]` — symbol appearance → participant's **first touch** on the drawing canvas (drawing initiation). Not reset by *Clear*.
  - `itemTimes[i]` — symbol appearance → **Submit** press (drawing completion). Same meaning as before the change.
  - `itemInitiationTimes` is absent on sessions recorded before this field existed. Index `i` lines up across both arrays; an item still on screen when the 60 s timer ends is not recorded.
- On-screen pass rule (`isPassed`, display only, not stored): attempts < 12 → fail; 12–15 → 0 wrong; 16–18 → ≤ 1 wrong; > 18 → ≤ 2 wrong.
- Note: in individual mode the save happens inside the `setInterval` callback of `startGame`'s `useCallback` (deps don't include `sessionMode`).

### Tongue Twisters — `TongueTwister/TongueTwister.tsx`
- 10 fixed phrases, shuffled. `GameTimer time=30` (paused while analyzing). Recording starts at game start; the **Next** button stops the recording, copies it to `documentDirectory/tt_phrase_<ts>.m4a`, analyzes it, shows the next phrase and starts a new recording. When the timer ends, the last in-progress phrase is recorded/analyzed too.
- API (`https://tongue-twister-game-api.ngrok.io`): `GET /health` (5 s timeout, required before each analysis) and `POST /analyze` (multipart `reference_text` + `audio_file`, 25 s timeout). Response fields used: `word_transcription, phoneme_transcription, is_correct_reading, speaking_rate_word_per_sec, pauses_by_sec, pause_avg_by_sec, f0_mean, f0_sd, jitter, shimmer, vowel_articulation_index, phoneme_error_rate`.
- `calculateClarityScore / ArticulationScore / SpeedScore` (0–100; thresholds in comments: sober PER ~0.05, impaired ~0.40; jitter 0.010→0.050; shimmer 0.060→0.150; ideal 3.0 words/s) are computed per phrase but **only logged/displayed**, not persisted.
- Metrics saved (`buildMetrics`): `{ phrasesCompleted, correctReadings, avgJitter, avgShimmer, avgPhonemeErrorRate, avgSpeakingRate, audioUrls:[...] }` (averages are `null` if no valid numbers).
- Audio upload: `uploadAudio` → `audio/<fullId>/tongue_twister/<idx>_<phrase>_<ts>.m4a` (sequential; failures → `enqueueUpload` type `'audio'`).
- **Full-session**: `completeGame` with responses so far (raced 4 s), navigate, background job analyzes the last phrase + uploads all audio, then `updateGameResult`. **Individual**: waits for last analysis, uploads, `saveGameResult`.
- Permission: microphone (`expo-audio`).

### Choice Reaction — `ChoiceReaction/ChoiceReaction.tsx`
- Four black squares. After a random 0.5–2.0 s delay one turns **blue**; user must **press and hold** it (missed if not pressed within 2 s → error). After holding 0.5–1.5 s it turns **red**; user must **release** → release reaction time. Then next round. Wrong square / early release / second press = error.
- The user taps **STOP** when they *believe* 30 s have elapsed (time-perception measure): `perceivedDurationSeconds` and `timeDeltaSeconds = perceived − 30`.
- Metrics: `{ avgPressReactionTimeMs, avgReleaseReactionTimeMs, totalRounds (=#press RTs), errors, perceivedDurationSeconds, timeDeltaSeconds, roundTimes:[{press,release}], roundsAttempted, missedTimeouts, wrongSquarePresses, earlyReleases }` (the last four are diagnostic counters added in the current uncommitted work).
- On-screen "passing" heuristic: avg press < 800 ms, avg release < 800 ms, errors < 5.

### Stroop Naming — `StroopNaming/StroopNaming.tsx`
- 30 s (`GameTimer`). A color *word* is shown in a different ink color (`logic/StroopGameGen.tsx`: 8 colors Red/Orange/Yellow/Green/Blue/Purple/Black/Brown; 3 shuffled options: the true ink color + 2 others). The user taps the **ink color** name. "brown" is rendered `#8B4513` (CSS brown looked purple).
- Metrics: `{ score, totalAttempts, accuracy(%), avgReactionTimeMs }`.

### Trail Task — `TrailTask/TrailTask.tsx`
- Connect circles alternating letter/number in order, e.g. `F, 1, G, 2, H, 3 …` (7–8 letters; start letter random but never `A`; numbers always count from 1; no Z wrap). Circles are placed randomly with collision rejection on a `width-40 × 500` SVG canvas (grid fallback).
- Wrong touches turn that circle yellow and are counted silently as errors (can't be tapped again; the sequence skips them). **60 s limit** — on timeout `passed:false`.
- Metrics: `{ completionTimeSeconds, passed, circlesCompleted, totalCircles, errorCount, segmentTimes:[ms between correct circles] }`.

### Typing Challenge — `TypingGame/TypingGame.tsx`
- 60 s (`GameTimer`). Random sentence from `logic/Sentences.tsx` (30 familiar sentences); submit with Enter or the Submit button, then the next sentence appears after 400 ms. Correct characters are counted by **position match** vs. the target.
- Metrics: `{ wpm = round((correctChars/5)/1min), accuracy = correctChars/totalChars %, efficiency = correctChars/totalKeystrokes %, correctSentences, totalSentences, correctCharacters, totalCharacters, totalKeystrokes, backspaceCount, errorKeystrokes }`.
- Keystroke and backspace counters are now ref-backed (uncommitted fix so `handleGameOver` reads current values).

### Single Leg Stand — `SingleLegStand/SingleLegStand.tsx`
- Phase 1 (10 s, right leg) → intermission → 3-2-1 countdown → Phase 2 (10 s, left leg). Gyroscope sampled at 100 ms (`expo-sensors`); sums `|x|,|y|,|z|`.
- `stabilityScore = clamp(0..100, 100 − (avgX+avgY+avgZ)·100)` (higher = steadier); haptics on completion.
- Metrics: `{ stabilityScore, averageGyro:{x,y,z}, sampleCount }`.
- After finishing it **also** calls `fetchSingleLegResults(start, end)` (client S3 read, see below) to show watch data on the results screen; this is display-only and not saved by the client.
- **Empatica**: needs `pulse-rate, accelerometers-std, activity-intensity, body-position` (`body-position` has left/right columns).

### Walk and Turn — `WalkAndTurn/WalkAndTurn.tsx`
- Text-to-speech instructions (`expo-speech`): "Walk straight for 5 steps, then tap Done" → turn → "Walk 5 steps back" → "Task finished". The user taps **Done** to advance (phases `walk-forward → turn → walk-back → finished`). Gyroscope (100 ms) is collected during walk phases only.
- `stabilityScore = round(clamp(0..100, 100 − avgMovement·30))` where `avgMovement = (Σ|x|+|y|+|z|)/totalSamples`.
- Metrics: `{ stabilityScore, forwardGyroAvg, backGyroAvg, totalSamples }`.
- After finishing it shows a "fetching watch data" screen while `fetchWalkTurnResults` runs (client S3 read).
- **Empatica**: `pulse-rate, accelerometers-std, step-counts, activity-intensity`.

## Empatica integration summary (SLS + WAT only)

- Individual mode: `saveGameResult` adds `empaticaStatus:'pending'`, `empaticaStartTime/EndTime`, and the org/site/participant/device/subject IDs to the `game_results` doc.
- Full-session mode: `saveSession` marks `games.<g>.empaticaStatus` (`'pending'` if the game has a start time else `'unavailable'`), `empaticaData:null`, and top-level `empaticaSessionStatus`.
- The Cloud Function `fetchEmpaticaData` later fills `empaticaData` (see [BACKEND.md](BACKEND.md) and [DATA_MODEL.md](DATA_MODEL.md)).
- Client-side direct S3 reads (`lib/empaticaS3.ts`) exist only for the immediate results screen. They fetch each CSV through the authenticated `getEmpaticaCsv` Cloud Function; only if that call fails *and* `EXPO_PUBLIC_AWS_*` keys are still in the build do they fall back to presigning GET requests in pure JS (own SHA-256/HMAC implementation).

## Adding a new game — checklist

1. Create `app/(tabs)/(games)/<Name>/<Name>.tsx` following the shared template (refs mirror state; `completeGame` / `saveGameResult` fork; back handler).
2. Register: `GAME_ROUTES`, `GAME_NAMES`, `DEFAULT_GAME_METRICS`, `ALL_GAMES` in `lib/SessionContext.tsx`.
3. `GameType` union, `GAME_METRIC_LABEL`, `extractPrimaryScore` in `lib/firestore.ts`.
4. Dashboard `games` array; Statistics `GAMES` + `SESSION_METRIC_KEYS`; `GAME_ICONS` / `GAME_KEY_METRICS` in `app/session-results.tsx`; `GAME_METRICS` in `components/ScoreTrendCard.tsx`.
5. If it needs watch data: add to `EMPATICA_GAME_TYPES` (`firestore.ts`), `EMPATICA_GAMES` (`saveSession.ts`), `METRICS_BY_GAME` (`functions/src/index.ts` and `scripts/refetch-empatica.js`).
6. Add a CSV builder in `scripts/export-sessions-csv.js`.
7. The session text "All 9 Games Complete!" and "Complete all 9 tests" are hardcoded strings.
