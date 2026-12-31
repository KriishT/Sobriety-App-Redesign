/* global __dirname */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

const root = path.resolve(__dirname, '..');
require('@expo/env').load(root, { silent: true });
const key = process.env.EXPO_PUBLIC_GAZE_ACCESS_KEY?.trim();
if (!key) {
  console.error('Gaze key missing. Populate root .env.local before starting this controlled test.');
  process.exit(1);
}

fs.mkdirSync(path.join(root, '.expo'), { recursive: true });
const logFile = path.join(root, '.expo', 'gaze-device-test.log');
function log(line) {
  const sanitized = line.split(key).join('[REDACTED]');
  fs.appendFileSync(logFile, `${sanitized}\n`);
  console.log(sanitized);
}

log('[Test server] Starting controlled Gaze diagnostics. Only use your own approved test recordings.');
log('[Test server] Gaze key loaded without displaying it. Frame-count diagnostics enabled for this server only.');
const server = spawn(process.execPath, [require.resolve('expo/bin/cli'), 'start', '--dev-client', '--clear', '--lan', '--port', '8081'], {
  cwd: root,
  env: { ...process.env, NODE_ENV: 'development', EXPO_PUBLIC_GAZE_TEST_DIAGNOSTICS: '1', FORCE_COLOR: '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
});
fs.writeFileSync(path.join(root, '.expo', 'gaze-device-test-processes.json'), JSON.stringify({ supervisorPid: process.pid, metroPid: server.pid }));

// Keep ordinary app/session logs out of the controlled-test monitor. Existing
// unrelated logging may contain IDs. Never save the raw Metro output here.
function monitor(stream) {
  readline.createInterface({ input: stream }).on('line', raw => {
    const line = raw.replace(/\u001b\[[0-9;]*m/g, '');
    if (/\b(?:LOG|WARN|ERROR|INFO|DEBUG)\s/.test(line)) {
      const index = line.indexOf('[VP]');
      if (index >= 0) log(line.slice(index));
      return;
    }
    if (/^(env:|Starting project|Starting Metro|Waiting on|Logs for|Android (Bundled|Bundling)|warning:|Error:|CommandError:|›|\[VP\])/.test(line)) log(line);
  });
}
monitor(server.stdout);
monitor(server.stderr);
server.on('error', () => { log('[Test server] Metro could not start.'); process.exitCode = 1; });
server.on('exit', code => { log(`[Test server] Metro exited (${code}).`); process.exitCode = code || 0; });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { server.kill(); });
