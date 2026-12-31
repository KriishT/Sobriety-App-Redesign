# ImpairMate — Sobriety Field Tests

A React Native (Expo) app that administers a battery of nine impairment/sobriety field tests on a smartphone, stores results in Firebase, and correlates balance/gait tests with data from an Empatica wrist watch. Built for an in-person research study.

| Test | Measures |
|---|---|
| Visual Pursuit | eye tracking / nystagmus (front-camera video → analysis API) |
| DSST | digit-symbol substitution (processing speed) |
| Tongue Twisters | speech clarity/articulation (audio → analysis API) |
| Choice Reaction | press/release reaction time + time perception |
| Stroop Naming | selective attention |
| Trail Task | visual search / sequencing |
| Typing Challenge | fine-motor accuracy and speed |
| Single Leg Stand | balance (gyroscope + watch) |
| Walk and Turn | gait (gyroscope + watch) |

Run them individually, or as a randomized **Full Session** that autosaves after each test and can be resumed.

## Quick start

```bash
npm install
npx expo start              # needs a development build — Expo Go can't load the native modules
npm run android             # build & run on a connected Android device/emulator
npm run lint
npx tsc --noEmit
```

Empatica watch data is read through the `getEmpaticaCsv` Cloud Function (deploy `functions/` first), so no AWS keys are needed in the app. Firebase config is hardcoded in `lib/firebase.ts`.
First launch: sign in with an email, then enter the Empatica **participant full ID** (e.g. `2872-1-1-1`) and **watch serial**.

Cloud Functions live in `functions/` (`npm run build`, `firebase deploy --only functions --project sobreity-test`).

## Documentation

Start with **[CLAUDE.md](CLAUDE.md)** (also a good human overview), then:

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — routing, state, auth, session flow, offline queues
- [docs/GAMES.md](docs/GAMES.md) — each test's rules, metrics, and scoring
- [docs/DATA_MODEL.md](docs/DATA_MODEL.md) — Firestore / Storage / S3 shapes and status machines
- [docs/BACKEND.md](docs/BACKEND.md) — Cloud Functions, external APIs, scripts, build & deploy
- [docs/GAZE_API.md](docs/GAZE_API.md) — local Gaze access key, offline checks, and four-round Firebase verification
- [docs/KNOWN_ISSUES.md](docs/KNOWN_ISSUES.md) — security findings, gotchas, dead code

> Do not run `npm run reset-project` — it's Expo boilerplate that relocates `app/`.
