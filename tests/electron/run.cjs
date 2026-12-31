// Tracked Electron QA runner. Harnesses intercept ChatGPT with local fixtures;
// none of them open a real account or the real user profile.
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const root = path.resolve(__dirname, '..', '..')
const timeout = Number(process.env.QA_STEP_TIMEOUT_MS || 300000)
const requested = process.argv.slice(2)

function available() {
  return fs.readdirSync(__dirname)
    .filter(name => /^qa-.*\.cjs$/.test(name) && name !== 'qa-runtime.cjs' && !name.endsWith('-main.cjs'))
    .sort()
}

const all = available()
if (requested.includes('--list')) {
  process.stdout.write(`${all.join('\n')}\n`)
  process.exit(0)
}
const selected = requested.length
  ? requested.map(name => {
      const file = all.find(candidate => candidate === name || candidate === `${name}.cjs` || candidate === `qa-${name}.cjs`)
      if (!file) throw new Error(`Unknown QA harness: ${name}`)
      return file
    })
  : all

if (!fs.existsSync(path.join(root, 'out', 'main', 'index.js'))) {
  process.stderr.write('Built app not found. Run `pnpm build` before `pnpm test:qa`.\n')
  process.exit(1)
}

const failed = []
for (const file of selected) {
  const started = Date.now()
  process.stdout.write(`\n[qa] ${file}\n`)
  const result = spawnSync(process.execPath, [path.join(__dirname, file)], {
    cwd: root,
    env: process.env,
    stdio: 'inherit',
    timeout,
  })
  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  if (result.error) process.stderr.write(`[qa] ${file}: ${result.error.message}\n`)
  if (result.status === 0) process.stdout.write(`[qa] PASS ${file} (${seconds}s)\n`)
  else {
    failed.push(file)
    process.stderr.write(`[qa] FAIL ${file} (${seconds}s, status ${result.status ?? 'timeout'})\n`)
  }
}
process.stdout.write(`\n[qa] ${selected.length - failed.length}/${selected.length} passed\n`)
if (failed.length) {
  process.stderr.write(`[qa] Failed: ${failed.join(', ')}\n`)
  process.exit(1)
}
