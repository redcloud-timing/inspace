import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
process.chdir(project)
delete process.env.ELECTRON_RUN_AS_NODE

function probe(executable, version) {
  const result = spawnSync(executable, ['--version'], {
    encoding: 'utf8', windowsHide: true, timeout: 15_000,
    env: process.env
  })
  return result.status === 0 && result.stdout?.trim() === `v${version}`
}

function hash(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function findInstalledElectron() {
  // Check the filesystem directly: require.resolve caches a failed lookup, so
  // it would keep reporting the pre-install miss after pnpm installs.
  const electronDir = path.join(project, 'node_modules', 'electron')
  return existsSync(path.join(electronDir, 'package.json')) ? electronDir : null
}

function runCommand(line, label) {
  const result = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', line], {
    stdio: 'inherit', env: process.env, windowsVerbatimArguments: true
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${label}失败（退出码 ${result.status ?? '未知'}）。请在仓库根目录手动运行 pnpm install --frozen-lockfile 后重试。`)
  }
}

function ensureElectronInstalled() {
  let electronDir = findInstalledElectron()
  if (!electronDir) {
    // Moving the repository on Windows leaves pnpm's absolute junctions and
    // .bin shims pointing at the old folder. Recreate them from the lockfile.
    console.log('检测到依赖未安装或链接已失效（移动文件夹后常见），正在按锁文件重新安装依赖……')
    runCommand('pnpm install --frozen-lockfile --config.confirmModulesPurge=false', '依赖重新安装')
    electronDir = findInstalledElectron()
    if (!electronDir) {
      throw new Error('依赖已重新安装，但仍找不到项目内的 electron。请检查上方 pnpm 的输出。')
    }
  }
  if (!existsSync(path.join(electronDir, 'dist', 'electron.exe'))) {
    console.log('正在补全 Electron 运行时……')
    const result = spawnSync(process.execPath, [path.join(electronDir, 'install.js')], {
      cwd: electronDir, stdio: 'inherit', env: process.env
    })
    if (result.error) throw result.error
    if (result.status !== 0 || !existsSync(path.join(electronDir, 'dist', 'electron.exe'))) {
      throw new Error('Electron 运行时安装失败。请在仓库根目录运行 pnpm rebuild electron 后重试。')
    }
  }
  return electronDir
}

function resolveRuntime() {
  const electronDir = ensureElectronInstalled()
  const electronPackage = path.join(electronDir, 'package.json')
  const { version } = JSON.parse(readFileSync(electronPackage, 'utf8'))
  const installed = path.join(electronDir, 'dist')
  const executable = path.join(installed, 'electron.exe')
  if (probe(executable, version)) return executable

  // Some Windows environments reject sandbox window-station initialization
  // when Electron runs from the workspace drive. Keep sandboxing enabled and
  // run the same installed runtime from the user's local application cache.
  const digest = hash(executable)
  const local = process.env.LOCALAPPDATA || os.tmpdir()
  const cached = path.join(local, 'SpeakHub', 'dev-runtime', `${version}-${digest.slice(0, 16)}`)
  const cachedExecutable = path.join(cached, 'electron.exe')
  const marker = path.join(cached, '.speakhub-runtime-complete')
  if (!existsSync(marker) || !existsSync(cachedExecutable) || hash(cachedExecutable) !== digest) {
    console.log('正在准备本机开发运行时缓存，请稍候……')
    mkdirSync(cached, { recursive: true })
    cpSync(installed, cached, { recursive: true, force: true })
    // Verify every copied runtime file before marking this cache usable.
    const verify = (relative = '') => {
      for (const entry of readdirSync(path.join(installed, relative), { withFileTypes: true })) {
        const file = path.join(relative, entry.name)
        if (entry.isDirectory()) verify(file)
        else if (hash(path.join(installed, file)) !== hash(path.join(cached, file))) {
          throw new Error(`运行时复制校验失败：${file}`)
        }
      }
    }
    verify()
    writeFileSync(marker, `${version}\n${digest}\n`)
  }
  if (!probe(cachedExecutable, version)) {
    throw new Error('Electron 在项目目录和本地缓存中均无法启动。请保留本窗口中的错误信息。')
  }
  console.log(`使用本机运行时缓存：${cached}`)
  return cachedExecutable
}

try {
  const args = process.argv.slice(2)
  const checkOnly = args.length === 1 && args[0] === '--check'
  let profile = path.join(project, 'tmp', 'dev-profile')
  if (args[0] === '--profile' && args.length === 2) profile = path.resolve(args[1])
  else if (args.length && !checkOnly) throw new Error('用法：start-dev.cmd [--check | --profile 目录]')

  const executable = resolveRuntime()
  process.env.ELECTRON_EXEC_PATH = executable
  process.env.ELECTRON_OVERRIDE_DIST_PATH = path.dirname(executable)
  if (checkOnly) {
    console.log(`Electron 启动检查通过：${executable}`)
  } else {
    // cmd.exe must receive its own quoting verbatim, not Node's executable-style
    // escaping (which leaves literal quotes/backslashes in Electron's arguments).
    // Keep the path in an environment variable, never concatenate shell code.
    process.env.SPEAKHUB_DEV_PROFILE = profile
    const result = spawnSync(process.env.ComSpec || 'cmd.exe', [
      '/d', '/s', '/c', 'pnpm.cmd dev -- --user-data-dir="%SPEAKHUB_DEV_PROFILE%"'
    ], { stdio: 'inherit', env: process.env, windowsVerbatimArguments: true })
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
  }
} catch (error) {
  console.error(`启动失败：${error.message}`)
  process.exitCode = 1
}
