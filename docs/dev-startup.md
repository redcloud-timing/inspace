# 开发版启动

双击仓库根（`inspace` 文件夹）里的 `start-dev.cmd`，或在任意工作目录调用 `E:\inspace\start-dev.cmd`（也可以为它建快捷方式）；也可以在仓库根打开 PowerShell 并运行 `node scripts\start-dev.mjs`。脚本保留原来的 `tmp/dev-profile`，准备运行时后启动 `pnpm dev`。`.cmd` 会自己 `cd /d "%~dp0"`，`start-dev.mjs` 也会切到脚本所在仓库根，所以不依赖调用方当前目录；不要把 `.cmd` 单独复制到别处。Node.js 和 pnpm 仍需已安装。

2026-12-30：仓库根 `start-dev.cmd` 使用纯 ASCII 和 CRLF，先用 `where` 检查 node／pnpm（失败时显示错误并 `pause`），再补充 `%APPDATA%\npm` 到 PATH、清除 `ELECTRON_RUN_AS_NODE` 并调用 `scripts\start-dev.mjs`；启动失败会显示退出码并 `pause`。父目录原来的 `start-dev.cmd` 指向不存在的 `SpeakHub-master`，现已改为转调仓库根 `inspace\start-dev.cmd`。下文“上一级 `.cmd`”和 `.cmd --check` 的记录是旧目录布局下的历史验证。

2026-10-22 的本机问题：项目目录中的 Electron 38.8.6 在应用代码运行前退出，`--version` 也返回 0x80000003。原生诊断定位到 Chromium 沙箱创建 alternate window station 失败（返回码 12，Windows ACCESS_DENIED 5）。原始归档校验一致，重新解压及 38.3.0 对照同样失败；同一份完整运行时复制到 C 盘用户本地缓存后能正常启动。具体 Windows 路径权限／策略成因尚未确认，不应把它归因于应用业务代码。

启动器先检查已安装 Electron。检查失败时，把完整运行时复制到 `%LOCALAPPDATA%/SpeakHub/dev-runtime/<版本>-<可执行文件摘要>`，首次复制逐文件校验 SHA-256，随后验证版本启动。缓存按版本和可执行文件摘要区分。通过 `ELECTRON_EXEC_PATH` 和 `ELECTRON_OVERRIDE_DIST_PATH` 让 electron-vite 与 electron 包使用同一份缓存；源码、依赖声明和用户数据路径不变。没有添加 `--no-sandbox`，没有修改系统安全设置或文件 ACL。

## 目录搬家后的依赖失效（2026-12-30）

仓库整体搬到 `E:\inspace` 后，`start-dev.cmd` 报 `Cannot find module 'electron/package.json'`。原因：pnpm 在 Windows 上给 `node_modules` 创建的 junction 和 `.bin` shim 记录的是**绝对路径**，搬家后它们仍指向旧目录（`E:\yasituofu\speakhub-reprogram\...`）。重装时又发现 pnpm 的 `--force` 重装没有执行 Electron 二进制解压，`node_modules\electron\dist\electron.exe` 缺失会报 `ENOENT`；在本机运行 `node node_modules\electron\install.js`（从已有 Electron 缓存解压）即可补回，不需要重新下载。

`scripts/start-dev.mjs` 已加自愈：

1. 直接检查项目内 `node_modules\electron\package.json`（`require.resolve` 会缓存失败结果，重装后再解析仍会报缺失，所以不用它探测）。
2. 找不到时先打印提示，执行 `pnpm install --frozen-lockfile --config.confirmModulesPurge=false`（非交互重建 `node_modules`，使用本机 pnpm store；依赖清单和锁文件不变）。
3. `electron` 包存在但 `dist\electron.exe` 缺失时，执行该包的 `install.js` 补全运行时；仍失败则提示在仓库根运行 `pnpm install --frozen-lockfile`／`pnpm rebuild electron`。
4. 恢复后继续原有的启动检查、`LOCALAPPDATA` 运行时缓存和 `pnpm dev` 流程。

2026-12-30 验证：

- 在当前仓库执行 `pnpm install --frozen-lockfile --force --store-dir E:\.pnpm-store\v10` 并按上述方式补装 Electron 后，全部 937 个 junction 指向 `E:\inspace`，`.bin` 与 `.modules.yaml` 同步更新；`pnpm install --frozen-lockfile --config.confirmModulesPurge=false` 再次执行为 no-op。
- 从 `C:\Users\redcloud`、`C:\Windows\Temp` 运行 `cmd /d /s /c "E:\inspace\start-dev.cmd --check"` 及 `node E:\inspace\scripts\start-dev.mjs --check` 均输出“Electron 启动检查通过”，退出码 0。
- 在 `tmp\move-repair-test\inspace moved`（带空格路径的临时副本）中人为放置指向旧路径的 `electron` junction 和旧 `virtualStoreDir`：启动器自动触发 pnpm 重装（3.3 秒，428 个包全部复用 store）、补全 Electron 运行时并让 `--check` 返回 0；副本内链接全部指向副本自身。副本随后删除，未影响主仓库。
- 真实启动链路：`start-dev.cmd --profile E:\inspace\tmp\qa-move-launch-profile` 完成 main/preload 构建、renderer 开发服务 `http://localhost:5173/`，Electron 窗口“inspace 口语练习室”响应正常，隔离 profile 写入 20 项数据；随后精确停止该 profile 相关进程并删除隔离目录，残留进程 0。`tmp/dev-profile` 未被触碰（最后写入时间保持 2026-12-30 17:57:34）。
- `pnpm build`、`pnpm lint` 退出码 0（日志 `tmp/qa-move-build.log`、`tmp/qa-move-lint.log`）。

## 后续定位：训练服务退出码 1 的启动目录问题

2026-10-22 晚间继续报告后，发现上一次 Node 启动器的 `spawnSync(cmd.exe, ...)` 未启用 `windowsVerbatimArguments`。Node 对 cmd 命令再转义，实际 Electron 参数残留字面引号；含空格时还被拆开。Electron 忽略无效 `--user-data-dir`，实际使用 `%APPDATA%/speaksub`，而非声明的 `tmp/dev-profile`。之前只验证窗口启动，未核对实际 `app.getPath('userData')`，因此漏掉此问题。

本机 Python 在 AppData 下创建 `media` 时出现 `PermissionError: [WinError 5]`，退出码 1；在独立 AppData 临时目录复现，未以真实学习目录做自动验收。旧诊断文件只记录 `unexpected-exit`，现已补权限分类和中文提示，不再将明确权限失败作为瞬时故障重试。没有证据表明这次直接故障来自 DeepSeek 修改 Python 文件。

修复：传给 `cmd.exe` 的命令启用 `windowsVerbatimArguments: true`，数据路径仍通过专用环境变量传递，不把路径拼入命令代码。不要用 `ELECTRON_CLI_ARGS` 环境变量代替此修复：当前 electron-vite CLI 会用其解析的空参数数组覆盖它。

实际脚本的修复前／后参数证据为 `tmp/qa-launcher-profile-{before,after}.json`。修复后含空格／中文的目录与 Electron 实际路径完全一致；`tmp/qa-launcher-profile-default.json` 仅在 app ready 前读取路径并立即退出，确认默认指向原 `tmp/dev-profile`，不打开学习记录。

`tmp/qa-launcher-trainer.cjs` 通过原 `.cmd`、pnpm、electron-vite、真实构建主进程／preload／IPC 和 Python，在独立含空格／中文目录验收：先断言实际 userData，再请求健康／嗓音，成功创建媒体目录，FFmpeg／Whisper／Demucs 可用，沙箱仍为 true。结果 `tmp/qa-launcher-trainer-result.json`，日志 `tmp/qa-launcher-trainer.log`。单独绕开启动脚本的 `_electron.launch` 不能替代这项参数链验收。

两个已有目录（`tmp/dev-profile` 和 `%APPDATA%/speaksub`）均保留；没有迁移、覆盖或删除学习记录。默认开发入口恢复使用原先约定的 `tmp/dev-profile`。

诊断入口：

```powershell
node scripts\start-dev.mjs --check
node scripts\start-dev.mjs --profile tmp\qa-startup-launcher-profile
```

`--check` 只检查／准备运行时，不启动学习软件。`--profile` 只供隔离验收；平时在仓库根双击 `start-dev.cmd`（或在仓库根运行 `node scripts\start-dev.mjs`）不加参数。错误会保留在启动窗口，避免无提示退出。

验证：修复后 `.cmd --check` 通过，`.cmd --profile ...` 实际完成开发构建并打开 inspace 窗口，退出后启动器返回 0。日志 `tmp/qa-startup-launcher.log`。实际 Electron 原生批注验收 `tmp/qa-annotation.cjs` 通过所有入口、真实 IPC 校验、三种窗口大小和进程重启持久化，零 pageerror；日志 `tmp/qa-annotation-native-after-startup.log`。该 QA 脚本可通过 `QA_ELECTRON_EXECUTABLE` 指定上述缓存中的 electron.exe，使用一次性 profile、本地网页和音频夹具，不向真实账号发送测试内容。

本次仅修改开发启动入口及说明，保留已有业务代码修改。未打包、升版、更新安装版或把真实 `tmp/dev-profile` 用于验收。
