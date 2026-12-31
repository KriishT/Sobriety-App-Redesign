/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

// Execute actual source functions without loading React Native, Expo, Firebase,
// personal environment files, or videos. All external effects are mocks.
const root = path.resolve(__dirname, '..');
const screenPath = 'app/(tabs)/(games)/VisualPursuit/VisualPursuit.tsx';
const screen = ts.createSourceFile(screenPath, fs.readFileSync(path.join(root, screenPath), 'utf8'),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const helper = fs.readFileSync(path.join(root, 'lib/gazeApi.ts'), 'utf8');
const rounds = ['vertical_left', 'vertical_right', 'horizontal_left', 'horizontal_right'];
const syntheticKey = 'synthetic-test-value';
const summary = {
  n_total_frames: 4, n_pupil_detected: 3, n_iris_detected: 3, fps: 4, duration_s: 1,
  csv_url: '/results/synthetic/frames.csv', json_url: '/results/synthetic/frames.json',
};
const frameData = { fps: 4, frames: [
  { gaze_offset_px: [0, 0] }, { gaze_offset_px: [2, -2] },
  { gaze_offset_px: null }, { gaze_offset_px: [0, 0] },
] };
const expectedNystagmus = {
  gazeFrames: 3, xAmplitudePx: 2, yAmplitudePx: 2, xJitterPx: 0.9, yJitterPx: 0.9,
  avgGazeOffsetX: 0.7, avgGazeOffsetY: -0.7, xDirectionChanges: 1, yDirectionChanges: 1,
  xNystagmusScore: 0.9, yNystagmusScore: 0.9,
};
const plain = value => JSON.parse(JSON.stringify(value));
const compile = source => ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

function initializer(name) {
  let result;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(screen) === name) result = node.initializer;
    ts.forEachChild(node, visit);
  }
  visit(screen);
  assert.ok(result, `Source function ${name} must exist`);
  return result.getText(screen);
}

function loadLibraryFunction(relativePath, name, context) {
  const file = ts.createSourceFile(relativePath, fs.readFileSync(path.join(root, relativePath), 'utf8'),
    ts.ScriptTarget.Latest, true);
  const declaration = file.statements.find(node => ts.isFunctionDeclaration(node) && node.name.text === name);
  assert.ok(declaration, `Library function ${name} must exist`);
  return vm.runInContext(compile(`(${declaration.getText(file).replace(/^export\s+/, '')})`), context);
}

function harness({ key = syntheticKey, dev = true } = {}) {
  const calls = { logs: [], uploads: [], downloads: [], copies: [], deletes: [], storage: [],
    queued: [], saves: [], patches: [], updates: [], jobs: [], navigation: [], phases: [] };
  const timers = new Map();
  let timerId = 0;
  const context = vm.createContext({
    exports: {}, URL, Error, AbortController, __DEV__: dev,
    process: { env: { EXPO_PUBLIC_GAZE_ACCESS_KEY: key } },
    console: { log: (...args) => calls.logs.push(args.join(' ')) },
    setTimeout: (callback, delay) => { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
    clearTimeout: id => timers.delete(id),
    EMPATICA_PARTICIPANT: { subjectId: 'synthetic-subject', fullId: 'synthetic-participant' },
    FileSystem: {
      documentDirectory: 'file:///synthetic/', FileSystemUploadType: { MULTIPART: 1 },
      copyAsync: async args => { calls.copies.push(args); },
      deleteAsync: async (...args) => { calls.deletes.push(args); },
      uploadAsync: async (...args) => { calls.uploads.push(args); return { status: 200, body: JSON.stringify(summary) }; },
    },
    fetch: async (...args) => { calls.downloads.push(args); return { ok: true, status: 200, json: async () => frameData }; },
    ROUND_ORDER: rounds,
    isRunningRef: { current: true }, roundUrisRef: { current: Object.fromEntries(rounds.map(r => [r, `file:///synthetic/${r}.mp4`])) },
    gameStartTimeRef: { current: new Date('2026-01-01T00:00:00Z') },
    roundStartTimesRef: { current: Object.fromEntries(rounds.map(r => [r, new Date('2026-01-01T00:00:00Z')])) },
    sessionAbortedRef: { current: false }, sessionMode: 'individual',
    uploadVideo: async (...args) => { calls.storage.push(args); return 'https://firebasestorage.googleapis.com/synthetic.mp4'; },
    enqueueUpload: async item => { calls.queued.push(item); },
    saveGameResult: async (...args) => { calls.saves.push(args); return 'synthetic-document'; },
    completeGame: async () => {}, getPartialSessionId: () => 'synthetic-session', isLastGame: () => false,
    router: { replace: route => calls.navigation.push(route) },
    updateGameResult: (...args) => { calls.updates.push(args); },
    updateSessionGameResult: async (...args) => { calls.patches.push(args); },
    addPendingJob: job => calls.jobs.push(job),
    setPhase: phase => calls.phases.push(phase), setRoundResults: () => {},
  });
  vm.runInContext(compile(helper), context);
  Object.assign(context, context.exports, { API_BASE: context.exports.GAZE_API_BASE });
  const load = name => vm.runInContext(compile(`(${initializer(name)})`), context);
  context.analyzeVideo = load('analyzeVideo');
  return { context, calls, timers, load };
}

test('headers read the environment at call time, reject blank credentials, and stay origin scoped', () => {
  const { context, calls } = harness();
  const base = context.API_BASE;
  assert.equal(base, 'https://esc-lab-gaze-api-ingress.chuhuili.workers.dev');
  assert.deepEqual(plain(context.getGazeHeaders()), { 'X-Gaze-Access-Key': syntheticKey });
  for (const url of ['https://unrelated.example/frames.json', 'https://firebasestorage.googleapis.com/file',
    'http://esc-lab-gaze-api-ingress.chuhuili.workers.dev/file', `${base}.evil.example/file`]) {
    assert.throws(() => context.getGazeHeaders(url), /configured Gaze API origin/);
  }
  for (const missing of [undefined, '', '   ']) {
    context.process.env.EXPO_PUBLIC_GAZE_ACCESS_KEY = missing;
    assert.throws(() => context.getGazeHeaders(), /EXPO_PUBLIC_GAZE_ACCESS_KEY in .env.local/);
  }
  assert.ok(calls.logs.some(s => s.includes('Missing API credentials')));
  assert.ok(calls.logs.every(s => !s.includes(syntheticKey)));
});

test('native upload preserves multipart contract, authentication, result parsing, and cleanup', async () => {
  const { context, calls, timers } = harness();
  assert.deepEqual(plain(await context.analyzeVideo('file:///synthetic/input.mp4', rounds[0])), summary);
  const [url, uri, options] = calls.uploads[0];
  assert.equal(url, `${context.API_BASE}/predict/video?sample_rate=4&overlay=0`);
  assert.equal(options.httpMethod, 'POST');
  assert.equal(options.uploadType, context.FileSystem.FileSystemUploadType.MULTIPART);
  assert.equal(options.fieldName, 'video');
  assert.equal(options.mimeType, 'video/mp4');
  assert.deepEqual(plain(options.headers), { 'X-Gaze-Access-Key': syntheticKey });
  assert.equal(calls.copies[0].to, uri);
  assert.equal(calls.deletes[0][0], uri);
  assert.ok([...timers.values()].some(t => t.delay === 120000));
});

test('missing key prevents Gaze uploads while leaving the pipeline graceful', async () => {
  const { context, calls } = harness({ key: '' });
  assert.equal(await context.analyzeVideo('file:///synthetic/input.mp4', rounds[0]), null);
  assert.equal(calls.uploads.length, 0);
  assert.equal(calls.copies.length, 0);
});

test('upload HTTP, malformed response, and network failures are sanitized', async () => {
  for (const status of [401, 403, 500, 200, 'network']) {
    const { context, calls } = harness();
    context.FileSystem.uploadAsync = async () => {
      if (status === 'network') throw new Error('synthetic-subject sensitive-response');
      return { status, body: 'sensitive-response' };
    };
    assert.equal(await context.analyzeVideo('file:///synthetic/input.mp4', rounds[0]), null);
    assert.ok(calls.logs.some(s => s.includes(status === 401 || status === 403 ? 'authentication failed' : 'upload failed')));
    assert.ok(calls.logs.every(s => !/sensitive-response|synthetic-subject/.test(s)));
    // Malformed JSON reaches both the success cleanup and catch cleanup;
    // existing deletion is idempotent.
    assert.ok(calls.deletes.length >= 1);
    assert.ok(calls.deletes.every(([uri, options]) => uri.includes('/api_') && options.idempotent));
  }
});

test('upload timeout is diagnosed and retains existing cleanup', async () => {
  const { context, calls } = harness();
  context.FileSystem.uploadAsync = () => new Promise(() => {});
  context.setTimeout = callback => { queueMicrotask(callback); return 1; };
  assert.equal(await context.analyzeVideo('file:///synthetic/input.mp4', rounds[0]), null);
  assert.ok(calls.logs.some(s => s.includes('timed out (120 seconds)')));
  assert.equal(calls.deletes.length, 1);
});

test('authenticated frame download preserves filtering and every measurement formula', async () => {
  const { context, calls, timers, load } = harness();
  const metrics = await load('computeNystagmus')(`${context.API_BASE}${summary.json_url}`);
  assert.deepEqual(plain(metrics), expectedNystagmus);
  const [, options] = calls.downloads[0];
  assert.deepEqual(plain(options.headers), { 'X-Gaze-Access-Key': syntheticKey });
  assert.ok(options.signal instanceof AbortSignal);
  assert.equal(options.redirect, 'error');
  assert.equal(timers.size, 0);
  assert.ok(calls.logs.some(s => s.includes('calculation succeeded')));
});

test('JSON failures and insufficient frames leave metrics absent with safe diagnostics', async () => {
  for (const scenario of [401, 403, 500, 'parse', 'network', 'timeout', 'insufficient']) {
    const { context, calls, timers, load } = harness();
    context.fetch = async () => {
      if (scenario === 'network') throw new Error('sensitive-response');
      if (scenario === 'timeout') { const error = new Error('synthetic'); error.name = 'AbortError'; throw error; }
      return {
        ok: typeof scenario !== 'number', status: scenario,
        json: async () => {
          if (scenario === 'parse') throw new Error('sensitive-response');
          return { frames: [{ gaze_offset_px: [1, 2] }, { gaze_offset_px: null }] };
        },
      };
    };
    assert.equal(await load('computeNystagmus')(`${context.API_BASE}${summary.json_url}`), null);
    const expected = scenario === 401 || scenario === 403 ? 'authentication failed'
      : scenario === 'timeout' ? 'timed out (30 seconds)'
      : scenario === 'insufficient' ? 'Insufficient valid gaze frames' : 'JSON download failed';
    assert.ok(calls.logs.some(s => s.includes(expected)));
    assert.ok(calls.logs.every(s => !s.includes('sensitive-response')));
    assert.equal(timers.size, 0);
  }
});

test('JSON AbortController retains its 30-second timeout and rejects untrusted downloads', async () => {
  const { context, calls, load } = harness();
  const delays = [];
  context.setTimeout = (callback, delay) => { delays.push(delay); queueMicrotask(callback); return 1; };
  context.fetch = (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => { const error = new Error('synthetic'); error.name = 'AbortError'; reject(error); });
  });
  assert.equal(await load('computeNystagmus')(`${context.API_BASE}${summary.json_url}`), null);
  assert.deepEqual(delays, [30000]);
  assert.ok(calls.logs.some(s => s.includes('timed out')));
  context.fetch = async () => { throw new Error('Untrusted request must never run'); };
  assert.equal(await load('computeNystagmus')('https://unrelated.example/frames.json'), null);
  assert.ok(calls.logs.some(s => s.includes('untrusted origin')));
});

function checkMetrics(metrics) {
  assert.deepEqual(Object.keys(metrics.rounds), rounds);
  assert.equal(metrics.apiSuccess, true);
  for (const round of rounds) {
    const result = metrics.rounds[round];
    assert.equal(result.apiSuccess, true);
    for (const [field, source] of Object.entries({ totalFrames: 'n_total_frames', pupilDetected: 'n_pupil_detected',
      irisDetected: 'n_iris_detected', fps: 'fps', durationSeconds: 'duration_s' })) {
      assert.equal(result[field], summary[source]);
    }
    assert.deepEqual(plain(result.nystagmus), expectedNystagmus);
    assert.equal(result.localUri, null);
    assert.equal(metrics.videoUrls[round], result.videoUrl);
    assert.ok(result.jsonUrl.endsWith(summary.json_url));
    assert.ok(result.csvUrl.endsWith(summary.csv_url));
  }
}

test('all four rounds reach individual Firestore save without leaking headers to Storage', async () => {
  const { calls, load } = harness();
  await load('analyzeAll')();
  assert.equal(calls.saves.length, 1);
  assert.equal(calls.saves[0][0], 'visual_pursuit');
  assert.equal(calls.saves[0][5], 'individual');
  checkMetrics(calls.saves[0][4]);
  assert.equal(calls.storage.length, 4);
  assert.ok(calls.storage.every(args => args.length === 4 && !JSON.stringify(args).includes(syntheticKey)));
  assert.equal(calls.uploads.length, 4);
  assert.equal(calls.downloads.length, 4);
});

test('background full-session job preserves context update and direct session patch', async () => {
  const { context, calls, load } = harness();
  context.sessionMode = 'full_session';
  await load('analyzeAll')();
  assert.deepEqual(calls.navigation, ['/session-transition']);
  assert.equal(calls.jobs.length, 1);
  await Promise.all(calls.jobs);
  assert.equal(calls.updates[0][0], 'visual_pursuit');
  assert.deepEqual(calls.patches[0].slice(0, 2), ['synthetic-session', 'visual_pursuit']);
  checkMetrics(calls.patches[0][2]);
});

test('failed Storage uploads remain queued for each round while Gaze measurements are saved', async () => {
  const { context, calls, load } = harness();
  context.uploadVideo = async () => null;
  await load('analyzeAll')();
  assert.deepEqual(calls.queued.map(item => item.round), rounds);
  assert.ok(calls.queued.every(item => item.gameType === 'visual_pursuit' && item.sessionDocId === null));
  assert.ok(calls.deletes.every(([uri]) => uri.includes('/api_')));
  for (const round of rounds) assert.deepEqual(plain(calls.saves[0][4].rounds[round].nystagmus), expectedNystagmus);
});

test('missing credentials still allow Firebase videos and failure metrics for all rounds', async () => {
  const { calls, load } = harness({ key: '' });
  await load('analyzeAll')();
  assert.equal(calls.storage.length, 4);
  assert.equal(calls.uploads.length, 0);
  assert.equal(calls.downloads.length, 0);
  assert.equal(calls.saves[0][4].apiSuccess, false);
  assert.deepEqual(Object.keys(calls.saves[0][4].rounds), rounds);
});

test('actual Firestore helpers diagnose write failures after retries without exposing document data', async () => {
  const { context, calls } = harness();
  context.EMPATICA_GAME_TYPES = new Set();
  context.retryAsync = async (_work, attempts, delay) => {
    assert.equal(attempts, 3);
    assert.equal(delay, 2000);
    throw new Error('sensitive-response synthetic-participant');
  };
  const save = loadLibraryFunction('lib/firestore.ts', 'saveGameResult', context);
  const patch = loadLibraryFunction('lib/firestore.ts', 'updateSessionGameResult', context);
  assert.equal(await save('visual_pursuit', 'synthetic-participant', new Date(), new Date(), {}), null);
  await patch('synthetic-session', 'visual_pursuit', {});
  assert.ok(calls.logs.some(s => s.includes('Firestore individual measurement persistence failed after retries')));
  assert.ok(calls.logs.some(s => s.includes('Firestore session measurement persistence failed after retries')));
  assert.ok(calls.logs.every(s => !/synthetic-subject|synthetic-participant|sensitive-response/.test(s)));
});

test('actual session helper preserves games.visual_pursuit patch and successful write diagnostics', async () => {
  const { context, calls } = harness();
  const writes = [];
  context.db = {};
  context.doc = (_db, collection, id) => ({ collection, id });
  context.updateDoc = async (...args) => { writes.push(args); };
  context.retryAsync = async work => work();
  const patch = loadLibraryFunction('lib/firestore.ts', 'updateSessionGameResult', context);
  const metrics = { rounds: { vertical_left: { nystagmus: expectedNystagmus } } };
  await patch('synthetic-session', 'visual_pursuit', metrics);
  assert.deepEqual(plain(writes), [[{ collection: 'sessions', id: 'synthetic-session' }, { 'games.visual_pursuit': metrics }]]);
  assert.ok(calls.logs.some(s => s.includes('Firestore session measurements saved')));
  assert.ok(calls.logs.every(s => !s.includes('synthetic-session')));
});

test('actual Firebase native uploader sends Firebase authentication without the Gaze key', async () => {
  const { context, calls } = harness();
  context.auth = { currentUser: { getIdToken: async () => 'synthetic-firebase-token' } };
  context.FileSystem.FileSystemUploadType.BINARY_CONTENT = 0;
  context.ref = (_storage, storagePath) => storagePath;
  context.storage = {};
  context.BUCKET = 'synthetic-bucket';
  context.getDownloadURL = async () => 'https://firebasestorage.googleapis.com/synthetic.mp4';
  const upload = loadLibraryFunction('lib/firebaseStorage.ts', 'nativeUpload', context);
  await upload('file:///synthetic/input.mp4', 'videos/synthetic.mp4', 'video/mp4');
  const [url, , options] = calls.uploads[0];
  assert.ok(url.startsWith('https://firebasestorage.googleapis.com/'));
  assert.deepEqual(plain(options.headers), { Authorization: 'Firebase synthetic-firebase-token', 'Content-Type': 'video/mp4' });
  assert.ok(!JSON.stringify(calls.uploads).includes(syntheticKey));
});

test('Gaze diagnostics are disabled outside development', async () => {
  const { calls, context } = harness({ dev: false, key: '' });
  await context.analyzeVideo('file:///synthetic/input.mp4', rounds[0]);
  assert.deepEqual(calls.logs, []);
});

test('controlled frame counts require explicit opt-in and whitelist numeric counts', () => {
  const { context, calls } = harness();
  const counts = { totalFrames: 4, pupilDetected: 3, irisDetected: 3, gazeFrames: 3, participantId: 'must-not-log' };
  context.logGazeTestCounts(counts);
  assert.deepEqual(calls.logs, []);
  context.process.env.EXPO_PUBLIC_GAZE_TEST_DIAGNOSTICS = '1';
  context.logGazeTestCounts(counts);
  assert.deepEqual(calls.logs, ['[VP] Controlled test totalFrames: 4', '[VP] Controlled test pupilDetected: 3',
    '[VP] Controlled test irisDetected: 3', '[VP] Controlled test gazeFrames: 3']);
  context.logGazeTestCounts({ totalFrames: 'must-not-log', pupilDetected: NaN, irisDetected: -1, gazeFrames: Infinity });
  assert.equal(calls.logs.length, 4);
  const production = harness({ dev: false });
  production.context.process.env.EXPO_PUBLIC_GAZE_TEST_DIAGNOSTICS = '1';
  production.context.logGazeTestCounts(counts);
  assert.deepEqual(production.calls.logs, []);
});

test('controlled test monitor reports all four round counts and HTTP statuses without identifiers', async () => {
  const { context, calls, load } = harness();
  context.process.env.EXPO_PUBLIC_GAZE_TEST_DIAGNOSTICS = '1';
  await load('analyzeAll')();
  for (const name of ['totalFrames', 'pupilDetected', 'irisDetected', 'gazeFrames']) {
    assert.equal(calls.logs.filter(line => line.includes(`Controlled test ${name}:`)).length, 4);
  }
  assert.equal(calls.logs.filter(line => line.includes('Gaze video upload HTTP status: 200')).length, 4);
  assert.equal(calls.logs.filter(line => line.includes('Gaze JSON download HTTP status: 200')).length, 4);
  assert.ok(calls.logs.every(line => !/synthetic-subject|synthetic-participant|synthetic-test-value/.test(line)));
});
