# Known Issues, Gotchas & Tech Debt

Observed while reading the code (as of the last doc update; `master` @ `66db23b` plus uncommitted work). Ordered by importance. None of these have been fixed by the documentation pass — they are findings, not changes.

## 1. Security / privacy

### Status after the security pass

| # | Finding | Status |
|---|---|---|
| 1 | AWS key pair hardcoded in `scripts/refetch-empatica.js` | **Fixed in code** — script now reads `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` from the environment. **You must still rotate that key**: it was in a plaintext file and has appeared in tool output. |
| 2 | AWS secret shipped in the app bundle (`EXPO_PUBLIC_AWS_*`) | **Fixed in code, needs deploy + `.env` cleanup.** The app now reads Empatica CSVs through the authenticated `getEmpaticaCsv` Cloud Function. Until that function is deployed the app silently falls back to the old direct-S3 path *if* the keys are still in `.env`. After deploying: delete both `EXPO_PUBLIC_AWS_*` lines from `.env`, rebuild the app, then rotate the key (old APKs still contain it). |
| 3 | Shared password + `ensureUserWithEmail` takeover | **Intentionally unchanged** (shared password is out of scope). Only added input validation to the function. Still: anyone who knows a participant's email can sign in as them. |
| 4 | `refetchSession` unauthenticated | **Fixed** — requires `Authorization: Bearer <Firebase ID token>`; caller must own the session or have the `admin: true` custom claim. Needs deploy. |
| 5 | Firebase config hardcoded | Not a vulnerability (web API keys are public by design); left as is. |
| 6 | Study data not gitignored | **Fixed** — `june*/`, `sessions_*.csv`, `study-data/` ignored (none were ever tracked). |
| 7 | No security rules in repo | **Added, not deployed** — `firestore.rules`, `storage.rules`. Deliberately not wired into `firebase.json`; see [BACKEND.md](BACKEND.md#security-rules). The live rules are still unknown from the code. |
| 8 | Service-account JSON not ignored | **Fixed** — `.gitignore` now covers `*service-account*.json`, `*serviceAccount*.json`, `*firebase-adminsdk*.json`, `*-credentials.json`, and `.env.*` (except `.env.example`). |

### Original findings (for context)

1. **AWS credentials in a committed-able script.** `scripts/refetch-empatica.js` hardcoded an AWS access key id + secret in an untracked, un-ignored file.
2. **AWS secret ships inside the app.** `EXPO_PUBLIC_*` is inlined into the JS bundle, so anyone with the APK can extract credentials to the Empatica bucket. Any build made *before* the `.env` cleanup above still contains them.
3. **Single shared password + unauthenticated account takeover.** All users sign in with one constant password embedded in both client (`lib/auth.ts`) and function source. `ensureUserWithEmail` (callable, no auth/App Check) **resets any existing user's password** to that constant for any caller who supplies the email, and then the client can sign in as them. Since Firestore reads are scoped by `userUid`, anyone who knows a participant's email can read that participant's data. Acceptable only for a closed pilot. → Real auth (email link / OTP / invite codes) and App Check would close it.
4. **`getEmpaticaCsv` residual risk.** It requires sign-in but, because of the shared password, "signed in" is weak. It can only read the five biomarker CSV types for IDs the caller supplies — far narrower than the leaked key, but not per-participant access control.
5. **Storage rules can't be per-user.** Upload paths are keyed by participant ID, not uid, so `storage.rules` can only require sign-in, media type and size.

## 2. Data-integrity gotchas

- **Individual mode is not offline-safe.** `saveGameResult` retries 3× (2 s, 4 s backoff) then gives up and returns `null` — no queue, no user-visible error. Firestore uses `memoryLocalCache`, so there is no offline write buffer either. (Session mode *is* queued.)
- **Walk-and-Turn Empatica window.** For session games the Cloud Function only reads `[floor(start to minute), +60 s]`. A WAT run (user-paced, can exceed a minute) loses data after the first minute. Individual docs use the real end time. Also the S3 date folder is the **UTC** date of start.
- **Hardware back button** (AuthGate) calls `savePartialSession()` but not `resetSession()`, unlike the in-game back buttons — `sessionMode` stays `'full_session'` and the in-memory session lingers until something resets it.
- `savePartialSession` rewrites every game in `results` with dot-notation each time; a background patch for game X can be overwritten if a later partial save still carries X's *older* in-memory data. `updateGameResult` merges into memory first to avoid this; keep that invariant.
- VP in full-session mode: if the partial doc id never becomes available within ~14 s (4 s race + 10 s poll), `updateSessionGameResult` is skipped and results rely on `updateGameResult` + a later `savePartialSession`; the video upload queue entries have `sessionDocId:null` until `linkSessionToUploads` matches them by time window (−1 min / +8 min).
- `uploadQueue.enqueueUpload` is a non-atomic read-modify-write on one AsyncStorage key; never call it concurrently (the TT code deliberately awaits sequentially).
- `"played"` is inferred (`metrics.played !== false`), not stored as `true`. A completed game lacks the field.
- Resuming a session replays any *started-but-unfinished* game from scratch; resumed `sessionStartTime` resets if the partial is older than 15 min (so `durationSeconds` ≠ wall-clock start→end for resumed sessions).
- `signup.tsx` collects a Full Name that is never saved.
- Participant ID parsing: `participantId` is the **third** dash segment but `deviceId` uses the **last**; IDs shorter than 4 parts are rejected. Zero-padded IDs (`2872-1-1-05`) are valid and produce `deviceId "05-<SERIAL>"`.

## 3. Behavior mismatches / UX details

- Dashboard cards advertise durations ("2 min", "1 min", "30 sec") that differ from real timers (DSST 60 s, Typing 60 s, Tongue Twister 30 s, SLS 20 s, Stroop 30 s, Trail ≤ 60 s, Choice Reaction ~30 s). `game-details.tsx` is a static template (hardcoded description/requirements, route `/(tabs)/game-details` is hidden and effectively unused).
- Strings hardcoded to "9 games": `session-results.tsx` ("All 9 Games Complete!") and the dashboard Full Session blurb. The results header says "All 9 Games Complete" even if games were skipped.
- Tongue Twister: the per-phrase clarity/articulation/speed scores are computed and thrown away; also each phrase triggers a `/health` probe that fails the whole analysis with an alert if the ngrok API is down (the recording is still kept/uploaded, but no metrics for that phrase).
- Visual Pursuit downloads authenticated `json_url` data through the Cloudflare Gaze ingress and computes nystagmus scores client-side from `frames.json` *during* the session. Stored `csvUrl/jsonUrl` require authentication and depend on API artifact retention; they are not permanent public download links. See [GAZE_API.md](GAZE_API.md).
- Individual-mode Trail Task/other screens show results with `ScoreTrendCard`, which makes Firestore reads on mount (needs network).
- `profile.tsx` "Go to Settings" param: dashboard passes `expandConfig=<timestamp>` so the config section auto-expands; the verify modal's Confirm button is disabled when ID/serial is missing.

## 4. Dead code / leftovers

- Expo template files: `app/modal.tsx`, `components/{hello-wave,parallax-scroll-view,themed-text,themed-view,external-link,haptic-tab}.tsx`, `components/ui/*`, `hooks/use-*`, `constants/theme.ts`, `scripts/reset-project.js`, `assets/images/react-logo*`/`partial-react-logo.png`. Only `README.md` boilerplate was replaced.
- `lib/empaticaS3.ts`: `findDeviceId` and `presignedList` are unused (device id comes from config); large commented-out old `fetchMetric` / `fetchSingleLegResults` blocks; mixed-language comment ("保持原逻辑").
- `functions/src/index.ts`: commented-out old `parseCSV`/`MinuteRow`.
- `logic/SymbolMap.tsx` (`getSymbol`) — imported nowhere; DSST defines its own symbol set.
- `app/(tabs)/dashboard.tsx` profile icon button is inert.
- `assets/inst_images/*.jpg` (old instruction images, referenced only in comments) vs `assets/ins_images/*.png` (in use). Two near-identically named folders.
- `expo-av`, `expo-media-library`, `react-native-reanimated`, `react-native-worklets`, `expo-web-browser` are installed but not used by any real screen (some only by template components). `@aws-sdk/client-s3` is a root dependency but only used in `functions/`.
- `dist/` and `expo-env.d.ts` are generated/ignored; `functions/lib/` (compiled JS) **is** committed.

## 5. Process gaps

- Gaze migration now has offline regression tests (`node --test tests/gaze-api.test.cjs`); no broader automated suite, CI, or pre-commit checks. README was the stock Expo template (replaced).
- Line endings: git warns that LF will become CRLF on Windows for edited files (`core.autocrlf`) — consider a `.gitattributes`.
- Typo'd Firebase project id `sobreity-test` is real — don't "fix" it in code.
- Working tree frequently contains uncommitted in-flight changes (at the time of writing: Choice Reaction diagnostic counters, Typing Game ref-backed counters, stale-resume clock reset in `SessionContext`, and pending-job waiting in `session-results`). Check `git status` first.
