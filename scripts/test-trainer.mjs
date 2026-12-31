// Run the trainer's Python unit tests with the same runtime used for packaging.
// Set SPEAKHUB_TEST_PYTHON to test with a specific interpreter (CI does this).
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const bundled = join(root, 'tmp', 'win-trainer', 'python.exe')

function usable(command, args) {
  const probe = spawnSync(command, [...args, '--version'], { stdio: 'ignore' })
  return probe.status === 0
}

function interpreter() {
  const requested = process.env.SPEAKHUB_TEST_PYTHON
  if (requested) return { command: requested, args: [] }
  if (existsSync(bundled) && usable(bundled, [])) return { command: bundled, args: [] }
  for (const [command, args] of [[process.platform === 'win32' ? 'python.exe' : 'python3', []], ['python', []], ['py', ['-3.11']]]) {
    if (usable(command, args)) return { command, args }
  }
  throw new Error('Python 3.11 was not found. Run `python scripts/build-trainer.py` or set SPEAKHUB_TEST_PYTHON.')
}

const { command, args } = interpreter()
const pythonArgs = [...args, '-m', 'unittest', ...(process.argv.length > 2 ? ['-v', ...process.argv.slice(2)] : ['discover', '-s', 'resources/trainer', '-p', 'test_*.py'])]
const env = { ...process.env, PYTHONUTF8: '1' }
// The embedded runtime keeps torch's DLLs beside python.exe; they are not on PATH.
if (resolve(command).toLowerCase() === resolve(bundled).toLowerCase()) env.PATH = `${dirname(bundled)};${env.PATH ?? ''}`
const result = spawnSync(command, pythonArgs, { cwd: root, env, stdio: 'inherit' })
if (result.error) throw result.error
process.exit(result.status ?? 1)
