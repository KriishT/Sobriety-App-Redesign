export const GAZE_API_BASE = 'https://esc-lab-gaze-api-ingress.chuhuili.workers.dev';

// Only static messages and HTTP status codes belong here: never keys, URLs,
// identifiers, response bodies, or measurements.
export function logGazeDiagnostic(message: string): void {
  if (__DEV__) console.log(`[VP] ${message}`);
}

// Opt in only on the local server used for the developer's controlled test.
// Whitelist counts so no identifiers, response bodies, or gaze coordinates log.
export function logGazeTestCounts(counts: {
  totalFrames?: unknown;
  pupilDetected?: unknown;
  irisDetected?: unknown;
  gazeFrames?: unknown;
}): void {
  if (!__DEV__ || process.env.EXPO_PUBLIC_GAZE_TEST_DIAGNOSTICS !== '1') return;
  for (const name of ['totalFrames', 'pupilDetected', 'irisDetected', 'gazeFrames'] as const) {
    const value = counts[name];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      console.log(`[VP] Controlled test ${name}: ${value}`);
    }
  }
}

// EXPO_PUBLIC_* is bundled into the client. This is for local testing only;
// production distribution requires server-side authentication.
export function getGazeHeaders(url: string = GAZE_API_BASE): Record<string, string> {
  const target = new URL(url);
  if (target.origin !== GAZE_API_BASE || target.username || target.password) {
    logGazeDiagnostic('Blocked Gaze request to an untrusted origin.');
    throw new Error('Gaze credentials may only be sent to the configured Gaze API origin.');
  }

  const accessKey = process.env.EXPO_PUBLIC_GAZE_ACCESS_KEY?.trim();
  if (!accessKey) {
    logGazeDiagnostic('Missing API credentials. Set EXPO_PUBLIC_GAZE_ACCESS_KEY in .env.local and restart Expo.');
    throw new Error('Missing Gaze API credentials: set EXPO_PUBLIC_GAZE_ACCESS_KEY in .env.local and restart Expo.');
  }

  return { 'X-Gaze-Access-Key': accessKey };
}
