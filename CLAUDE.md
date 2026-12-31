# CLAUDE.md

Orientation file for AI assistants (and humans). Read this first; it links to deeper docs.

## What this project is

**ImpairMate** (repo/package name "Sobriety-Test" / `Sobriety-App-Redesign`) is a React Native (Expo) research app that runs a battery of **9 sobriety/impairment field tests** ("games") on a participant's phone and stores the results in Firebase. For the balance/gait tests it also correlates data from an **Empatica** wrist watch (pulled from Empatica's AWS S3 bucket). It is used in an in-person study: participants sign in with an email, enter an Empatica participant ID + watch serial, then play games individually or as a randomized **Full Session**.

- Platform: Android is the primary target (dev client / `expo run:android`); iOS config exists; web is not a real target.
- Stack: Expo SDK 55, React Native 0.83, React 19, expo-router 55 (file-based routing, `typedRoutes`), React Compiler enabled, New Architecture on, TypeScript strict.
- Backend: Firebase project **`sobreity-test`** (sic — the typo is the real project id): Auth, Firestore, Storage, Cloud Functions (`functions/`). External analysis APIs use Cloudflare (Gaze) and ngrok (speech); see [docs/BACKEND.md](docs/BACKEND.md).
- Repo: `github.com/KriishT/Sobriety-App-Redesign`, default branch `master`. Contributors: Kriish Tiwari, Shengnan Chen.

## Doc map

| File | Read it when you need… |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Routing, providers, auth gate, session state machine, offline queues, navigation flow |
| [docs/GAMES.md](docs/GAMES.md) | What each of the 9 tests does, its metrics payload, scoring, timing, save path |
| [docs/DATA_MODEL.md](docs/DATA_MODEL.md) | Firestore collections/fields, Storage paths, Empatica S3 layout, status state machines, CSV exports |
| [docs/BACKEND.md](docs/BACKEND.md) | Cloud Functions, external APIs, admin scripts, deploy/build, env vars |
| [docs/KNOWN_ISSUES.md](docs/KNOWN_ISSUES.md) | **Security problems, gotchas, tech debt, dead code.** Skim before changing auth/config/data code |

## Commands

```bash
npm install
npx expo start               # Metro / dev server (needs a dev client build, not Expo Go — uses native modules)
npm run android              # expo run:android  (native build; /android is gitignored & generated)
npm run ios                  # expo run:ios
npm run lint                 # expo lint (eslint-config-expo flat config)
npx tsc --noEmit             # type-check (strict)
node --test tests/gaze-api.test.cjs  # offline Gaze migration regression tests

# Cloud Functions (separate package in functions/, Node 20)
cd functions && npm install && npm run build      # tsc -> functions/lib
firebase deploy --only functions --project sobreity-test

# Admin scripts (need a Firebase service-account JSON; see docs/BACKEND.md)
node scripts/export-sessions-csv.js <service-account.json>
node scripts/fix-participant-ids.js <service-account.json> [--dry-run]
node scripts/refetch-empatica.js    <service-account.json> [--dry-run]
```

EAS builds: `eas.json` has `development` (dev client, internal), `preview` (internal APK), `production` (auto-increment). `appVersionSource: remote`.

> **Do NOT run `npm run reset-project`.** It moves `app/`, `components/`, `hooks/`, `constants/`, `scripts/` into `app-example/` and generates a blank app. It is leftover Expo boilerplate.

## Repo layout

```
app/                         expo-router routes
  _layout.tsx                providers + AuthGate (auth redirect, queue flushing, Android back handler)
  index.tsx                  splash/landing ("Get Started")
  setup.tsx                  first-run participant config (Empatica full ID + watch serial)
  session-start.tsx          redirects to first/next game of a Full Session
  session-transition.tsx     3-second "Game N complete — up next" interstitial
  session-results.tsx        end-of-session summary + final 'complete' save
  modal.tsx                  Expo template leftover (unused)
  (auth)/signin.tsx, signup.tsx     email-only auth
  (tabs)/                    bottom tabs: dashboard (HUB), statistics, profile; game-details is hidden
    (games)/<Game>/<Game>.tsx       one folder per test (+ <Game>Demo.tsx Lottie demo for DSST, ChoiceReaction, TrailTask, VisualPursuit)
lib/                         all non-UI logic (Firebase, session state, Empatica, queues)
components/                  Countdown, GameTimer, charts (ScoreTrendCard, SessionLineChart, TongueTwisterHistoryChart), StroopBricks, + Expo template leftovers (themed-*, parallax-*, hello-wave, external-link, haptic-tab, ui/*)
logic/                       tiny pure helpers: Sentences (typing prompts), StroopGameGen, SymbolMap
functions/                   Firebase Cloud Functions (TypeScript) — Empatica poller + email auth helper
scripts/                     one-off admin/data scripts (Node, use firebase-admin from functions/node_modules)
assets/                      icons, instruction images (ins_images = in use; inst_images = older set), Lottie demos (animation/)
june20-21/, june28-29/       exported study-data CSVs (untracked; contain participant emails — see KNOWN_ISSUES)
sessions_june*.csv           older flat exports (untracked)
```

Path alias: `@/*` → repo root (e.g. `@/lib/SessionContext`).

## Core concepts (30-second version)

1. **Participant config** (`lib/participantConfig.ts`, AsyncStorage `@participant_config`): user enters Empatica *full ID* (`2872-1-1-1`) + *watch serial*; we derive `orgId, siteId, participantId, subjectId, deviceId`. Mirrored into module-level getters `EMPATICA_PARTICIPANT` (`lib/empaticaConfig.ts`). Every Firestore write uses `EMPATICA_PARTICIPANT.fullId` as `participantId`.
2. **Two play modes**, toggled on the dashboard:
   - **Individual** — each game calls `saveGameResult()` → one doc in Firestore `game_results`.
   - **Full Session** — `SessionContext` shuffles all 9 games (Visual Pursuit never first/last), each game calls `completeGame()` which auto-saves a `status:'partial'` doc in `sessions` after every game; `session-results` finalizes it as `'complete'`. Interrupted sessions can be resumed.
3. **Every game follows the same template**: intro screen → `<Countdown>` (≈4.6 s) → play → compute `metricsPayload` → `if (sessionMode === 'full_session') completeGame(...) + router.replace(isLastGame() ? '/session-results' : '/session-transition') else saveGameResult(...)`. Back button: `savePartialSession(); resetSession(); router.replace('/(tabs)/dashboard')` in full-session mode.
4. **Offline resilience**: `retryAsync` + two AsyncStorage queues (`sessionQueue` for session docs, `uploadQueue` for video/audio files) flushed on login, on reconnect (NetInfo), and when a session ends. Individual-mode `game_results` writes are **not** queued (lost if offline after retries).
5. **Empatica data** only for `single_leg_stand` and `walk_and_turn`. A scheduled Cloud Function (`fetchEmpaticaData`, every 5 min) fills `empaticaData` into Firestore docs after the watch uploads to S3 (watch uploads every ~10 min). Screens also fetch S3 directly from the client for an immediate preview.

## Conventions & style in this codebase

- **Refs mirror state** for anything read inside timers/async closures (`fooRef.current` alongside `useState`). Preserve this pattern — stale closures were the source of past bugs (see comments in `SessionContext`, `TypingGame`, `ChoiceReaction`). `SessionContext` getters (`getCurrentGame`, `getSessionResults`, `isLastGame`, …) read refs on purpose.
- Styling: plain `StyleSheet.create` at the bottom of each file; palette is indigo `#6366F1`/`#4F46E5`, dark slate `#1F2937`, gray `#6B7280/#9CA3AF`, bg `#FAFAFA`, green `#10B981`, red `#EF4444`. `lib/scale.ts` (`scale`, `vs`, `ms`) scales by a 390×844 baseline — use for new sizes. `constants/theme.ts` + `themed-*` components are Expo template leftovers and mostly unused by the real screens.
- Icons: `Ionicons` from `@expo/vector-icons`; SVGs import as components via `react-native-svg-transformer` (`metro.config.js`, `declarations.d.ts`).
- File saves/uploads use `expo-file-system/legacy` (not the new API).
- Logging is `console.log('[Tag] …')` with tags like `[Session]`, `[SessionQueue]`, `[UploadQueue]`, `[Storage]`, `[Firestore]`, `[S3]`, `[VP]`, `[TT]`.
- Firestore queries are intentionally **single-field** (`where('userUid','==',uid)`) with client-side filtering to avoid composite indexes. Keep it that way unless you also add indexes.
- Duplicate-doc prevention is a recurring theme: session docs are keyed by `partialSessionIdRef`, updates use **dot-notation** (`games.<game>`) so background patches (VP video URLs, TT audio URLs) are never clobbered.
- Gaze migration tests: `node --test tests/gaze-api.test.cjs` (mocked external effects). No broader test suite or CI. Also verify with `npx tsc --noEmit`, `npm run lint`, and a device.

## Things to be careful about (details in docs/KNOWN_ISSUES.md)

- **Secrets**: Firebase config is hardcoded in `lib/firebase.ts` (ignores `.env`; fine — web keys are public). The app reads Empatica S3 data via the authenticated `getEmpaticaCsv` Cloud Function; the old `EXPO_PUBLIC_AWS_*` env vars are only a legacy fallback and should be removed from `.env` once that function is deployed (they'd be inlined in the bundle). `scripts/refetch-empatica.js` takes AWS creds from env vars. All users still share one fixed password and `ensureUserWithEmail` is an unauthenticated callable (known, accepted for now). `firestore.rules` / `storage.rules` exist but are not deployed. Never print/commit secret values. See [docs/KNOWN_ISSUES.md](docs/KNOWN_ISSUES.md) §1 for status.
- **Study data**: `june20-21/`, `june28-29/`, `sessions_*.csv` are real study data (emails, participant IDs). They're gitignored now — keep it that way.
- Visual Pursuit uses the authenticated Cloudflare Gaze ingress (local setup: [docs/GAZE_API.md](docs/GAZE_API.md)); Tongue Twister retains its ngrok endpoint. Service downtime yields `apiSuccess:false` / missing metrics.
- Game durations shown on the dashboard cards don't match actual timers (see docs/GAMES.md).
- The working tree usually has uncommitted in-progress changes; check `git status`/`git diff` before assuming `HEAD` is what's running.
