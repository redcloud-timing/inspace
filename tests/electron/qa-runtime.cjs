// Shared helpers for the tracked Electron QA harnesses.
// The harnesses stub ChatGPT with local HTML fixtures and never touch a real
// account, real profile or real learning data.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');

const root = path.resolve(__dirname, '..', '..');

function electronExecutable() {
  if (process.env.QA_ELECTRON_EXECUTABLE) return process.env.QA_ELECTRON_EXECUTABLE;
  try {
    return require('electron');
  } catch (error) {
    throw new Error(
      'Electron runtime not found. Run `pnpm install` (with its postinstall enabled) or set QA_ELECTRON_EXECUTABLE to an Electron executable, e.g. `QA_ELECTRON_EXECUTABLE=/path/to/electron node tests/electron/run.cjs`.'
    );
  }
}

function artifact(name) {
  const dir = process.env.QA_ARTIFACTS_DIR || path.join(os.tmpdir(), 'inspace-qa-artifacts');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, path.basename(name));
}

function launchArgs(script, extraArgs = []) {
  // Electron expects Chromium switches before the app entry. Playwright only
  // adds --no-sandbox itself on Linux, and appends caller args after the
  // entry, so put the switches first here. GPU acceleration is not needed for
  // these DOM-driven harnesses.
  const configured = (process.env.QA_ELECTRON_FLAGS || '').split(/\s+/).filter(Boolean);
  return ['--no-sandbox', '--disable-gpu', ...configured, ...extraArgs, script];
}

function launch(script, { env = process.env, cwd = root, args = [] } = {}) {
  const childEnv = { ...env };
  // Launching inside an Electron-based host (or a shell spawned by one) must
  // not turn the app under test into a plain Node process.
  delete childEnv.ELECTRON_RUN_AS_NODE;
  // Some sandboxed Windows hosts allow writes in the checkout but deny the
  // Electron child access to %TEMP%. Keep disposable QA profiles local.
  const tempRoot = process.env.QA_TMP_DIR || path.join(root, 'tmp', 'qa-temp');
  fs.mkdirSync(tempRoot, { recursive: true });
  childEnv.TEMP = tempRoot;
  childEnv.TMP = tempRoot;
  return _electron.launch({
    executablePath: electronExecutable(),
    args: launchArgs(script, args),
    env: childEnv,
    cwd,
  });
}

module.exports = { _electron, root, artifact, electronExecutable, launchArgs, launch };
