# Architecture

How the app is wired: routing, global state, auth, the Full Session state machine, and the offline queues.
Companion docs: [GAMES.md](GAMES.md) (per-test detail), [DATA_MODEL.md](DATA_MODEL.md) (stored shapes), [BACKEND.md](BACKEND.md).

## 1. Provider tree and routing

`app/_layout.tsx`:

```
<ParticipantProvider>        lib/ParticipantContext.tsx  — loads participant config from AsyncStorage
  <SessionProvider>          lib/SessionContext.tsx      — Full Session state machine
    <AuthGate>               auth redirects, queue flushing, Android back-button interception
      <Stack headerShown=false>  (tabs) (auth) index setup session-transition session-results session-start modal
```

Route tree (expo-router, typed routes on):

```
/                              index.tsx          landing → "Get Started" → /(auth)/signin
/(auth)/signin, /signup                           email-only
/setup                                            participant ID + watch serial (forced if config missing)
/(tabs)/dashboard  (tab "HUB")                    mode toggle, game grid, full-session launcher, resume card, ID-verify modal
/(tabs)/statistics (tab "STATISTICS")             history charts: Individual vs Full Session
/(tabs)/profile    (tab "PROFILE")                email, Empatica config editor, sign out
/(tabs)/game-details                              hidden tab, static "Protocol Details" template (mostly unused)
/(tabs)/(games)/<Game>/<Game>                     hidden tab group (tab bar hidden), Stack with slide_from_right
/session-start                                    spinner; replaces to getCurrentGame()'s route
/session-transition                               3 s progress bar, then replaces to next game route
/session-results                                  summary + final save
/modal                                            Expo template leftover
```

`GAME_ROUTES` / `GAME_NAMES` (exported from `lib/SessionContext.tsx`) map game keys → route paths / display names. The dashboard has a separate hardcoded `games` array (name, category, est. time, icon, route) — **two places to update when adding a game** (plus `ALL_GAMES`, `DEFAULT_GAME_METRICS`, `GameType` in `lib/firestore.ts`, `GAMES` in `statistics.tsx`, `GAME_KEY_METRICS`/`GAME_ICONS` in `session-results.tsx`, and the CSV exporter).

### AuthGate responsibilities (`app/_layout.tsx`)

1. **Auth redirect**: unauthenticated and not in `(auth)` → `/(auth)/signin`. Authenticated in `(auth)` → `/setup` if no participant config else `/(tabs)/dashboard`. Authenticated, no config, not in `setup` → `/setup`. Shows a spinner until Firebase auth state and participant config are both resolved.
2. **Queue flushing** (`processSessionQueue()` then `processQueue()`):
   - 1 s after login (auth state change with a user),
   - 3 s after NetInfo reports a connectivity *transition* to connected (uses `isConnected` only — `isInternetReachable` is unreliable on Android),
   - 1 s after `sessionMode` returns to `'individual'` (a session just ended).
   - The **session** queue is skipped while `sessionMode === 'full_session'` (replaying it mid-session would create a duplicate Firestore doc racing `savePartialSession`). The **upload** queue always runs.
3. **Android hardware back**: on `session-results` → dashboard; inside any `(games)` route → `savePartialSession()` (if full session) then `router.replace('/(tabs)/dashboard')`. Note it does *not* call `resetSession()` (the in-game back buttons do).
4. Hides the Android navigation bar app-wide (`expo-navigation-bar`, overlay-swipe).

## 2. Authentication

`lib/auth.ts` — **email-only, no real password**:

- All accounts use the same fixed password constant (`DEFAULT_PASSWORD`, mirrored as `APP_PASSWORD` in `functions/src/index.ts`).
- `loginUser(email)`: `signInWithEmailAndPassword`; on `user-not-found | invalid-credential | wrong-password` it calls the `ensureUserWithEmail` callable (creates the user, or resets their password to the default), then signs in again. `registerUser` tries `createUserWithEmailAndPassword` first, falls back to `loginUser` if the email exists.
- `signup.tsx` collects a "full name" field that is **not stored anywhere**.
- Auth persistence: `initializeAuth(..., getReactNativePersistence(AsyncStorage))` in `lib/firebase.ts`.
- `wasVerificationShown / markVerificationShown / resetVerificationShown`: module-scope flag so the dashboard's "Confirm Your Assigned Info" modal (participant ID + serial) appears once per login, not on every dashboard remount (e.g. after a session). Reset on login/logout.
- Firestore docs carry `userUid` + `userEmail`; **all reads filter by `userUid == auth.currentUser.uid`**.

## 3. Participant config and Empatica identifiers

`lib/participantConfig.ts` `parseParticipantConfig(fullId, serial)`:

| Input | Derived |
|---|---|
| `fullId = "2872-1-1-1"` (needs ≥4 dash parts) | `orgId="2872"`, `siteId="1"`, `participantId="1"` (3rd segment), `subjectId="1-1-1"` (`parts.slice(1).join('-')`), `deviceId="1-<SERIAL>"` (last segment + `-` + uppercased serial) |
| `fullId = "2872-1-1-05"` (zero-padded) | `subjectId="1-1-05"`, `deviceId="05-<SERIAL>"` |

These form the S3 key: `v2/{orgId}/{siteId}/{participantId}/participant_data/{YYYY-MM-DD}/{deviceId}/digital_biomarkers/aggregated_per_minute/{subjectId}_{YYYY-MM-DD}_{metric}.csv`.

`ParticipantProvider.refresh()` loads the config, calls `setActiveParticipant()` (sets the module-level values behind `EMPATICA_PARTICIPANT` in `lib/empaticaConfig.ts`) and exposes `{config, loading, refresh}`. `EMPATICA_PARTICIPANT` is read **synchronously everywhere** (game files, saveSession, firestore) — it is empty strings until config loads, so nothing should write before `AuthGate` finishes loading.

## 4. Full Session state machine (`lib/SessionContext.tsx`)

State is stored twice: React state (for rendering) **and** refs (for closures/timers). Every mutator updates the ref *first*, then state. Getter helpers read refs.

| Field (ref + state) | Meaning |
|---|---|
| `sessionMode` | `'individual'` \| `'full_session'` (dashboard toggle; `startSession`/`resumeSession` force full) |
| `gameQueue` | shuffled array of 9 game keys (`shuffleSessionQueue`: Fisher-Yates, then if `visual_pursuit` is first/last swap it with a random middle slot — its long background upload needs games on both sides) |
| `currentGameIndex` | number of games completed = index of the next game |
| `sessionResults` | `{ [gameKey]: metrics }` |
| `sessionGameTimes` | `{ [gameKey]: ISO start time }` — presence of a key == "game was played" |
| `sessionStartTime` | `Date` |
| `partialSessionId` | Firestore doc id of this session's `sessions` doc (once first saved) |
| pending jobs | `Promise<void>[]` of background uploads (VP video, TT audio) |

Lifecycle:

```
Dashboard "Start Full Session" ──► startSession()   (queue, clear results, new sessionId, mode=full)
                                   router.replace('/session-start')
session-start ─► getCurrentGame() ─► router.replace(GAME_ROUTES[game])
  game finishes ─► completeGame(key, metrics, startTime)
        │   refs updated; currentGameIndex++
        │   if full_session: savePartialSession()  ──► saveSession(... 'partial', queue, partialSessionIdRef)
        ▼
  isLastGame() ? '/session-results' : '/session-transition'
session-transition (3 s) ─► router.replace(GAME_ROUTES[getNextGame()]) ─► next game …
session-results:
   captures refs, awaits pending jobs (≤ 20 s), saveSession(... 'complete', existing partial id)
   unmount cleanup / "Return" button → resetSession() → mode back to 'individual' → AuthGate flushes queues
```

- `savePartialSession()` pads `results` for every queued game with `DEFAULT_GAME_METRICS[game]` (`played:false`) so unplayed games exist in the doc, returns a promise, and stores the returned doc id into `partialSessionIdRef`. Callers that need the id (VP, TT) await `completeGame` (raced against 4 s) then read `getPartialSessionId()`.
- `updateGameResult(game, patch)`: merges extra fields into a game's in-memory result and triggers another `savePartialSession()` — used by background jobs.
- **Resume**: dashboard calls `fetchLatestPartialSession()` (latest doc with `status==='partial'`), `resumeSession(partial)` rebuilds refs from the doc (`gamesCompleted = Object.keys(gameTimes).length`). If the partial is **older than 15 min** (`RESUME_STALE_THRESHOLD_MS`) the session clock is restarted so `durationSeconds` doesn't include idle time. "Dismiss" → `abandonPartialSession` (`status:'abandoned'`). Note: resume continues from `gamesCompleted`; a game that was started but not finished is replayed from its start.
- Back out mid-game (in-game back button): `savePartialSession(); resetSession();` → the partial doc remains and shows up as a resumable session on the dashboard.
- `AuthGate` flips behavior on `sessionMode`, which is why `startSession`/`resetSession` set it synchronously.

## 5. Persistence layer (`lib/`)

| File | Role |
|---|---|
| `firebase.ts` | `initializeApp` (hardcoded config), `db` (Firestore with `memoryLocalCache()` — no offline persistence), `auth` (RN persistence), `storage`, `functions` |
| `firestore.ts` | Types (`GameType`), `saveGameResult`, history readers (`fetchGameHistory`, `fetchGameHistoryFull`, `fetchSessionGameHistory`, `fetchAllSessions`), partial-session helpers, targeted patchers (`updateSessionGameResult`, `patchSessionVideoUrl`, `patchSessionAudioUrl`), `extractPrimaryScore` |
| `saveSession.ts` | Builds + writes the `sessions` doc (create or dot-notation update). On failure enqueues into `sessionQueue` unless `_isRetry` |
| `sessionQueue.ts` | Failed session saves in AsyncStorage |
| `uploadQueue.ts` | Failed video/audio uploads in AsyncStorage |
| `firebaseStorage.ts` | `uploadVideo`, `uploadAudio` via native streaming upload to the Storage REST API |
| `empaticaConfig.ts`, `empaticaS3.ts` | Participant globals; client-side S3 presigning + CSV fetch for the watch |
| `retry.ts` | `retryAsync(fn, attempts=3, delayMs=1500)` — linear backoff (`delay*(i+1)`) |
| `scale.ts` | responsive sizing helpers (390×844 baseline) |

### Retry/queue behavior in detail

- `saveGameResult` (individual): `retryAsync(addDoc, 3, 2000)`; on total failure logs and returns `null` — **nothing is queued**.
- `saveSession`: `retryAsync(…, 1, 500)` (single fast attempt so the results screen doesn't spin). On failure → `enqueueSession` writes `@pending_session_<participantId>_<startMs>` (idempotent overwrite per session; no shared array → no races). On success it calls `clearSessionFromQueue` so a replay can't duplicate.
- `processSessionQueue()`: guarded by a module-level `_processing` flag; replays each pending session with `_isRetry=true`; on success removes the key and calls `linkSessionToUploads()` which stamps `sessionDocId` onto queued uploads recorded between (session start − 1 min) and (session end + 8 min) for the same participant.
- `uploadQueue` (`@vp_upload_queue`, a single JSON array): `enqueueUpload` is **read-modify-write** (hence TT uploads enqueue sequentially — concurrent calls would overwrite each other). `processQueue()` retries each item once per call; drops entries whose local file no longer exists; on success patches Firestore (`patchSessionVideoUrl` / `patchSessionAudioUrl` using the item's `sessionDocId`, if known) then deletes the local file.
- `uploadVideo/uploadAudio` use `FileSystem.uploadAsync` BINARY_CONTENT straight to `firebasestorage.googleapis.com` with `Authorization: Firebase <idToken>`, raced against a 60 s timeout, wrapped in `retryAsync(3, 2000)`, then `getDownloadURL`. (JS `fetch`/Blob fails for large Android videos.)

### Why background jobs exist (VP & TT)

Both games finish gameplay quickly but need long network work (video upload + ML analysis; audio upload + last-phrase analysis). In full-session mode they call `completeGame` immediately with a minimal payload, navigate on, and run an async job registered via `addPendingJob`. The job patches results through `updateGameResult` (in-memory + partial save) **and**, for VP, `updateSessionGameResult` directly (works even after `resetSession`). `session-results` waits up to 20 s for `awaitAllPendingJobs()` before writing the final `'complete'` doc; anything unfinished is completed later by the upload queue / direct patch.
