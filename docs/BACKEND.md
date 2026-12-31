# Backend, External Services, Scripts, Build & Deploy

## Services at a glance

| Service | Identifier | Used for |
|---|---|---|
| Firebase project | `sobreity-test` (sic) | Auth, Firestore, Storage, Cloud Functions |
| Cloud Functions region | `us-central1` (set explicitly on the scheduled + HTTP functions; the callable uses the default, also us-central1) | see below |
| AWS S3 (Empatica, read-only) | bucket `empatica-us-east-1-prod-data`, `us-east-1` | watch biomarkers |
| Gaze/nystagmus API | `https://esc-lab-gaze-api-ingress.chuhuili.workers.dev` (`GAZE_API_BASE` in `lib/gazeApi.ts`) | analyze eye videos |
| Speech API | `https://tongue-twister-game-api.ngrok.io` (`API_URL` in `TongueTwister.tsx`) | analyze tongue-twister audio |
| EAS | project id in `app.json` → `extra.eas.projectId` | builds |

The Gaze API (Cloudflare ingress) and speech API (ngrok) are **external services run by the research team** (not in this repo). They must be available during data collection. Gaze uploads and frame downloads require `X-Gaze-Access-Key`; see [local setup and verification](GAZE_API.md). The speech API is unchanged.

## Cloud Functions (`functions/`, Node 20, `firebase-functions` v6 v2-API, `firebase-admin` 13)

Entry: `functions/src/index.ts` → compiled to `functions/lib/index.js` (the compiled output **is committed** — rebuild with `npm run build` before deploying so they agree). Secrets (Firebase Secret Manager): `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`.

### `fetchEmpaticaData` — scheduled, every 5 minutes (`timeoutSeconds: 120`, region us-central1)
1. `processIndividualGames`: query `game_results` where `empaticaStatus in ['pending','partial']`.
2. `processSessionGames`: query `sessions` where `empaticaSessionStatus in ['pending','partial']`; for each played Empatica game (`gameTimes` ∩ `METRICS_BY_GAME`) with a non-terminal `games.<g>.empaticaStatus`.
3. For each, compute upload boundaries from the game start (`getUploadBoundaries`: next 10-min wall-clock mark + 2 min = `first`; + 10 min = `second`), fetch from S3 with `GetObjectCommand` (missing key → `[]`), write `empaticaData`/status per the state machine in [DATA_MODEL.md](DATA_MODEL.md). Gives up (`unavailable`) after 3 h.
4. Session docs are updated with **dot-notation** (`games.<g>.empaticaStatus`, `games.<g>.empaticaData`) and a recomputed `empaticaSessionStatus`.

`METRICS_BY_GAME`: `single_leg_stand` → pulse-rate, accelerometers-std, activity-intensity, body-position; `walk_and_turn` → pulse-rate, accelerometers-std, step-counts, activity-intensity. `parseCSV` handles numeric / categorical / dual-categorical kinds (`METRIC_VALUE_KIND`).

### `refetchSession` — HTTP POST `{ sessionId }` (region us-central1, uses the AWS secrets)
Force re-fetch for one `sessions` doc, ignoring the 3 h cutoff (useful after fixing device/subject IDs). Marks each Empatica game `fetched` (or `unavailable` if no rows) and sets `empaticaSessionStatus` + `empaticaFetchedAt`. Returns `{ok, sessionId, cfg, results}`.
**Requires** header `Authorization: Bearer <Firebase ID token>`; the caller must own the session (`token.uid === session.userUid`) or have the custom claim `admin: true`. Responses: 401 no/invalid token, 403 not owner, 400 bad `sessionId`, 404 unknown session.

### `getEmpaticaCsv` — callable (region us-central1, uses the AWS secrets)
`{orgId, siteId, participantId, deviceId, subjectId, dateStr, metric}` → `{ csv: string | null }` (`null` = file doesn't exist). Requires a signed-in caller; every field is regex-validated and `metric` must be one of the five biomarker types, so the S3 key can only point at those CSVs. This is how the app reads watch data **without AWS keys in the bundle** — `lib/empaticaS3.ts` calls it first and only falls back to direct presigned S3 reads if the call fails *and* `EXPO_PUBLIC_AWS_*` are still configured.

### `ensureUserWithEmail` — callable
`{email}` → validates the email (type, ≤254 chars, basic shape; throws `HttpsError invalid-argument`), then if the user exists **resets their password to the app's fixed default**; else creates the user. Returns `{success:true}`. This is what makes email-only login work. **Unauthenticated** (see [KNOWN_ISSUES.md](KNOWN_ISSUES.md)).

### Deploy
```bash
cd functions && npm install && npm run build
firebase deploy --only functions --project sobreity-test     # `npm run deploy` does build+deploy
firebase functions:log --only fetchEmpaticaData --project sobreity-test   # view logs for a function
```
(`.claude/settings.local.json` still allowlists a log command for a long-gone `getCustomAuthToken` function — ignore it.)
`functions/lib/` is committed, so run `npm run build` after editing `src/index.ts` and commit both. (`functions/tsconfig.json` no longer `extends expo/tsconfig.base` — that line broke the CommonJS build.)

### Security rules
`firestore.rules` and `storage.rules` are in the repo root but **intentionally not referenced from `firebase.json`**, so `firebase deploy` can't push them by accident. They match the app's access pattern (owner-only `sessions` / `game_results`, no client deletes; Storage = signed-in uploads of video/audio under size caps). Before enabling:
1. Paste each into the Firebase console → Rules → **Rules Playground**, or run the emulator, and exercise: session create/update/read, `game_results` create/read, abandon (`status:'abandoned'`), VP video + TT audio upload.
2. Add to `firebase.json`: `"firestore": {"rules": "firestore.rules"}, "storage": {"rules": "storage.rules"}`.
3. `firebase deploy --only firestore:rules,storage --project sobreity-test`.
Cloud Functions use the Admin SDK and bypass rules, so the Empatica pipeline is unaffected. Indexes are still not in the repo (none are needed — queries are single-field).

## Environment variables (`.env`, gitignored; template `.env.example`)

| Var | Actually used? |
|---|---|
| `EXPO_PUBLIC_FIREBASE_*` (6 vars) | **No.** `lib/firebase.ts` hardcodes the config, so these are ignored. (If you want env-driven config, change `firebase.ts` to read `process.env.EXPO_PUBLIC_FIREBASE_*`.) |
| `EXPO_PUBLIC_AWS_ACCESS_KEY_ID`, `EXPO_PUBLIC_AWS_SECRET_ACCESS_KEY` | **Legacy fallback only — remove them.** `lib/empaticaS3.ts` now reads via the `getEmpaticaCsv` function and only uses these for direct S3 presigning if that call fails. `EXPO_PUBLIC_*` values are **inlined into the app bundle**, i.e. extractable from any installed build. Once `getEmpaticaCsv` is deployed, delete both from `.env`, rebuild, and rotate the key. |

Expo reads `.env` at Metro start; restart with cache clear (`npx expo start -c`) after changing it.

## Admin scripts (`scripts/`)

All three take a **service-account JSON path** as the first arg (download from Firebase console → Project settings → Service accounts; keep it out of git — `.gitignore` doesn't cover arbitrary `*.json`), import `firebase-admin` from `functions/node_modules` (run `npm install` in `functions/` first), and target project `sobreity-test`.

| Script | What it does |
|---|---|
| `export-sessions-csv.js <sa.json>` | Reads **all** `sessions`, filters into the hardcoded `RANGES` (June 20–21 and June 28–29, 2026), writes 10 CSVs per range into `./<label>/` (CWD-relative). Edit `RANGES` for new study days. |
| `fix-participant-ids.js <sa.json> [--dry-run]` | One-time migration (June 27–29 2026 window) mapping 4 users' wrongly entered IDs to the right ones (table `CORRECTIONS` keyed by email; updates `sessions` only). Skips docs that don't match the "wrong" value. |
| `refetch-empatica.js <sa.json> [--dry-run]` | Re-pulls Empatica data for those 4 users' sessions in the same window using the categorical-aware parser. Needs `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` in the environment (no longer hardcoded). |
| `reset-project.js` | Expo boilerplate; **do not run** (relocates `app/`). |

## Building the app

- Native modules (camera, audio, sensors, lottie, etc.) mean **Expo Go won't work**; use a dev client: `eas build --profile development --platform android` or local `npm run android` (generates `/android`, which is gitignored; a local `android/` folder may already exist from `expo prebuild`).
- `app.json`: bundle id / package `com.kriisht.SobrietyTest`; permissions: camera, microphone (`RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS`), foreground service (media playback); `newArchEnabled`, `typedRoutes`, `reactCompiler` experiments; portrait only; `edgeToEdgeEnabled` on Android.
- `metro.config.js` enables `.svg` imports as components (`react-native-svg-transformer`).
- EAS profiles in `eas.json`: `development`, `preview` (APK, internal), `production` (autoIncrement).
- ESLint: `eslint-config-expo` flat config; VS Code is set to fix-all/organize-imports on save (`.vscode/settings.json`).

## Third-party libraries worth knowing

`expo-router`, `firebase` (v12 JS SDK; auth/firestore/storage/functions), `@aws-sdk/client-s3` (listed in the **app** package.json but the client uses its own SigV4 implementation in `lib/empaticaS3.ts`; the SDK is actually used only in `functions/`), `expo-camera`, `expo-audio` (recorder), `expo-av` (installed, unused by game code), `expo-sensors` (Gyroscope), `expo-speech`, `expo-haptics`, `expo-file-system/legacy`, `@react-native-community/netinfo`, `lottie-react-native`, `react-native-svg` (Trail Task, DSST, charts — all charts are hand-drawn SVG, no chart library), `react-native-reanimated`/`worklets` (installed; games mostly use `Animated`/`PanResponder`), `@expo/ngrok` (dev tunneling).
