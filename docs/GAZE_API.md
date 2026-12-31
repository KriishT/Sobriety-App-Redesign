# Gaze API: local development and verification

Visual Pursuit uses `https://esc-lab-gaze-api-ingress.chuhuili.workers.dev`.
Endpoints and response fields are unchanged. The native multipart POST to
`/predict/video?sample_rate=4&overlay=0` and the subsequent `frames.json` GET
both use `getGazeHeaders()` from `lib/gazeApi.ts`. CSV URLs are stored, not
downloaded by the app. The helper restricts credentials to the configured
HTTPS origin. Firebase uploads continue to use Firebase authentication only.

## Local setup (PowerShell, repository root)

1. Enter the supplied access key after `EXPO_PUBLIC_GAZE_ACCESS_KEY=` in the
   root `.env.local`. The empty placeholder is already present. Preserve other
   local variables. Never put the key in tracked files, URLs, logs, or screenshots.
2. Use a connected Android device with USB debugging or an Android emulator.
   Local native builds require the Android SDK and JDK configured for this project.
3. Install dependencies and build/run the native development client:

   ```powershell
   npm ci
   npm run android
   ```

4. For subsequent starts, or after changing the key, stop Metro and run:

   ```powershell
   npx expo start --dev-client --clear
   ```

   Press `a` to open the installed Android development client. Use the development
   client; the repository's native modules require it. No backend deployment is
   part of this migration.

5. Confirm `.env.local` remains ignored without printing its contents:

   ```powershell
   git check-ignore -v .env.local
   ```

Missing/blank credentials skip Gaze analysis gracefully and produce a descriptive
development diagnostic. Firebase video uploads and result persistence still run;
eye measurements will be absent until valid credentials and service connectivity
are available. Restart Metro after updating the key.

## Controlled physical-device test server

For the developer's own controlled test, start Metro with:

```powershell
node scripts/start-gaze-device-test.cjs
```

This reads `.env.local` without printing the key, starts a development-client LAN
server on port 8081 with a cleared Metro cache, and enables the temporary
`EXPO_PUBLIC_GAZE_TEST_DIAGNOSTICS=1` flag in the server process only. It does not
modify `.env.local`. Do not run another Metro server on that port simultaneously.
Stop the server when the controlled test ends; ordinary Expo starts leave count
diagnostics disabled unless that flag is explicitly enabled.

In a separate **VS Code PowerShell terminal**, monitor the sanitized log:

```powershell
Get-Content -LiteralPath .expo/gaze-device-test.log -Tail 80 -Wait
```

The monitor includes Visual Pursuit recording, Storage, request-start, HTTP-status,
JSON-download, calculation, and persistence messages. Only this opt-in test server
shows `totalFrames`, `pupilDetected`, `irisDetected`, and `gazeFrames` counts.
It filters unrelated app logs and never saves raw Metro output. Use only your own
approved test session while this server is active; the flag does not identify
participants. Existing broader application logging is outside this monitor.

A local debug client is generated in the ignored `android/` directory. For this
test its debug application ID has the `.gazetest` suffix and its display name is
**Sobriety Gaze Dev**, allowing installation beside the study APK without deleting
the existing app or its data. `app.json`, `eas.json`, release configuration, and
Firebase configuration remain unchanged. A fresh prebuild can regenerate the
ignored native files and remove those local debug customizations.

Native APK builds must run with `EXPO_NO_DOTENV=1` and the Gaze key removed from
the build process environment. The debug APK skips JavaScript bundling; the key
is supplied later through the local Metro development bundle. Never distribute
an APK that contains the key. A release/preview APK does not receive local source
changes automatically; a compatible development client can load them from Metro.

For Wi-Fi, enter `http://<laptop Wi-Fi IPv4>:8081` in the development launcher;
both devices must share a reachable Wi-Fi network. If Windows prompts, allow
Node.js access on the private network. For USB, authorize USB debugging and use
`adb reverse tcp:8081 tcp:8081`, then connect the launcher to
`http://127.0.0.1:8081`; shared Wi-Fi is unnecessary in that mode.

## Offline validation

```powershell
npx tsc --noEmit
npm run lint
node --test tests/gaze-api.test.cjs
```

The dependency-free Node tests use the installed TypeScript compiler to execute
the actual Gaze helper and selected Visual Pursuit functions in an isolated VM.
Networking, native files, timers, Storage and Firestore calls are mocked. They
do not load local environment files, contact services, or read participant videos.
They exercise authentication, failures/timeouts, calculations, four-round metric
mapping, individual saves, background session patches, and queued video uploads.
They cannot prove native device behavior or live server/Firebase availability.

## Four-round verification in Firebase

Perform this manually with an approved test account and newly recorded test data.
Running Visual Pursuit sends those recordings to Firebase and the Gaze service.

1. Sign in and configure the approved test participant. Select **Individual**
   mode and start Visual Pursuit. Grant camera/microphone permissions as prompted.
2. Complete the pupil test and all rounds in their existing order:
   `vertical_left`, `vertical_right`, `horizontal_left`, `horizontal_right`.
   Follow the alignment/orientation instructions and keep the target eye visible.
3. Keep the app running and connected while it analyzes all four recordings.
   Development logs distinguish missing credentials, 401/403 responses, upload
   failures, 120-second upload timeouts, 30-second JSON timeouts, JSON failures,
   insufficient valid frames, successful calculation, and persistence failures.
   Messages contain no keys or measurements.
4. In Firebase Console, project **`sobreity-test`**, open **Firestore Database →
   Data → game_results**. Identify the new document by test account, start time,
   `gameType: visual_pursuit`, and `sessionType: individual`.
5. Expand `metrics.rounds`. Verify **all four round keys**, with the following
   numeric fields under **each** `metrics.rounds.<round>`:

   | API summary | Location |
   |---|---|
   | `totalFrames`, `pupilDetected`, `irisDetected`, `fps`, `durationSeconds` | directly inside the round |
   | `gazeFrames`, `xAmplitudePx`, `yAmplitudePx`, `xJitterPx`, `yJitterPx`, `avgGazeOffsetX`, `avgGazeOffsetY`, `xDirectionChanges`, `yDirectionChanges`, `xNystagmusScore`, `yNystagmusScore` | round's `nystagmus` map |

   Also verify each round has `apiSuccess: true`, a Firebase `videoUrl`, and the
   Cloudflare `jsonUrl`/`csvUrl` when returned by the API. Check `metrics.videoUrls`
   includes each round. Zero-valued measurements can be valid. The existing
   filter requires at least three two-element gaze offsets to produce `nystagmus`.
6. Open **Storage → Files → videos → <test subject ID> → visual_pursuit** and
   confirm four newly timestamped `.mp4` objects, one per orientation/eye.
7. Repeat using **Full Session**. Complete Visual Pursuit, continue normally, and
   keep the app running until background processing finishes. At session results,
   wait for pending jobs/final save. In **sessions → <new session document>**,
   repeat the checks under **`games.visual_pursuit`**, rather than `metrics`.
   Confirm `rounds`, `videoUrls`, `roundTimes`, and `gameTimes.visual_pursuit` are
   present, and the completed session has `status: complete`. This exercises
   `completeGame`, in-memory `updateGameResult`, and the direct
   `updateSessionGameResult` patch after navigation.
8. Reopen the session document after completion to ensure the saved measurements
   remain present. Do not treat the top-level `apiSuccess` flag or saved videos
   alone as proof that all measurements were recorded: its existing meaning is
   **at least one API analysis succeeded**; a round can lack `nystagmus` when JSON
   retrieval fails or valid frames are insufficient.

## Remaining operational limits

- The empty access key intentionally prevents live analysis until populated.
  Service access, artifact retention, native networking, Firebase authentication,
  and deployed Firebase rules must be verified on a device.
- Native upload/JSON timeout limits, sampling, filtering, formulas, database
  schema, and success criteria are unchanged. The existing native upload timeout
  races the request; it does not cancel the underlying upload.
- Failed Firebase videos enter the existing upload queue; that queue does not
  retry Gaze analysis or reconstruct missing eye measurements. After a successful
  Firebase upload, the existing pipeline deletes the local video even if Gaze
  analysis failed. Correct the failure and perform a new approved test recording.
- Individual Firestore writes retry but have no durable offline queue. Full-session
  jobs need a session document ID for a direct patch; if unavailable after the
  existing wait, persistence relies on a later session save. The migration adds
  diagnostics without changing those behaviors.
- Existing TypeScript/lint problems outside this migration can prevent a clean
  repository-wide check; see the implementation report for the observed results.

## Before distributing an APK

`EXPO_PUBLIC_*` values are inlined in the JavaScript bundle and can be extracted
from an APK. `.gitignore` protects the local file from Git, **not** the bundled key.
This shared access-key configuration is for local testing only. A server-side
authentication solution is required before production APK distribution: keep the
Gaze secret on a server and authorize client access there. No backend is added here.

Keep the ingress under trusted control and configure it to serve uploads/artifacts
without cross-origin redirects. Native networking redirect behavior must be checked
on the target device; JavaScript `fetch` redirect options are not a universal native
security boundary. Do not move the header into shared Firebase/network helpers.
Rotate any key included in a distributed build. Review the existing study-data,
authentication, Firebase rules, and logging concerns in `KNOWN_ISSUES.md` before
distribution; this migration does not change the project's wider security model.
