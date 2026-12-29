# GitHub 发布说明

本仓库通过 GitHub Actions 自动构建 Windows x64 安装包并发布到 Releases：`.github/workflows/windows-release.yml`。安装包由 electron-builder 使用 NSIS 生成，无需本机安装打包证书。当前仓库为 `redcloud-timing/inspace`。

## 发布一个可下载的版本

1. 修改 `package.json` 中的 `version`，并让源码、安装包版本和标签保持一致。
2. 提交改动并推送 `main`。
3. 推送与版本一致的标签，例如版本为 `0.3.0` 时：

```powershell
git tag v0.3.0
git push origin v0.3.0
```

4. 在仓库的 Actions 页面查看 **Build Windows installer**。工作流会依次执行依赖安装、类型检查、单元测试、构建安装包和安装包校验（构建时禁用 electron-builder 自动发布，由工作流统一创建 Release）；全部通过后自动创建（或更新）GitHub Release，并上传 `inspace-<版本>-Setup.exe`。
5. 在仓库的 Releases 页面确认附件已出现、版本和标签一致，并把该 Release 保持为已发布（非草稿、非预发布）状态。

工作流只在标签名与 `package.json` 版本严格一致（如 `v0.3.0`）时发布，不匹配会失败。已有 Release 重跑时会覆盖同名附件，但不会改写 Release 说明。

## 手动构建（不发布 Release）

在 Actions 页面选择 **Build Windows installer** → **Run workflow**，构建完成后可在该次运行的 Artifacts 中下载安装包。本地构建可执行：

```powershell
pnpm install --frozen-lockfile
pnpm lint
pnpm test --maxWorkers=2
pnpm package:win
```

生成文件为 `release/inspace-<版本>-Setup.exe`。

## 安装包范围

- 安装包包含 ChatGPT 网页陪练、悬浮字幕、学习中心与本地词典。
- 视频口语训练当前只在源码开发环境中可用。安装包不包含训练服务资源、Python 运行环境、FFmpeg 与模型，因此安装后的应用不能运行该功能；在源码目录安装运行环境需按 README 的“视频口语训练”说明执行 `./scripts/setup-trainer.ps1 -WithVocals`。
- 安装包当前未进行代码签名，Windows SmartScreen 可能提示“未知发布者”。
- 更新检查地址已指向本仓库，但当前界面没有更新入口，也没有启动时检查；发布新版本后，用户需要从 Releases 手动下载并覆盖安装。
