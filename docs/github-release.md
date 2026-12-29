# GitHub 发布说明

本仓库通过 GitHub Actions 自动构建 Windows x64 安装包并发布到 Releases：`.github/workflows/windows-release.yml`。安装包由 electron-builder 使用 NSIS 生成，无需本机安装打包证书。

## 首次上传到 GitHub

在 GitHub 上新建一个空仓库（不要勾选自动生成 README、.gitignore 或 License），然后在本目录执行：

```powershell
git remote add origin https://github.com/<你的用户名>/<仓库名>.git
git push -u origin main
```

推送 `main` 不会触发工作流；只有推送 `v*` 标签或手动运行才会构建。

## 发布一个可下载的版本

1. 修改 `package.json` 中的 `version`，并让源码、安装包版本和标签保持一致。
2. 提交改动并推送 `main`。
3. 推送与版本一致的标签，例如版本为 `0.2.3` 时：

```powershell
git tag v0.2.3
git push origin v0.2.3
```

4. 在仓库的 Actions 页面查看 **Build Windows installer**。工作流会依次执行依赖安装、类型检查、单元测试、构建安装包和安装包校验（构建时禁用 electron-builder 自动发布，由工作流统一创建 Release）；全部通过后自动创建（或更新）GitHub Release，并上传 `SpeakHub-<版本>-Setup.exe`。
5. 在仓库的 Releases 页面确认附件已出现、版本和标签一致，并把该 Release 保持为已发布（非草稿、非预发布）状态。

工作流只在标签名与 `package.json` 版本严格一致（如 `v0.2.3`）时发布，不匹配会失败。已有 Release 重跑时会覆盖同名附件，但不会改写 Release 说明。

## 手动构建（不发布 Release）

在 Actions 页面选择 **Build Windows installer** → **Run workflow**，构建完成后可在该次运行的 Artifacts 中下载安装包。本地构建可执行：

```powershell
pnpm install --frozen-lockfile
pnpm lint
pnpm test --maxWorkers=2
pnpm package:win
```

生成文件为 `release/SpeakHub-<版本>-Setup.exe`。

## 安装包范围

- 安装包包含 ChatGPT 网页陪练、悬浮字幕、学习中心与本地词典。
- 视频口语训练所需的 Python 运行环境、FFmpeg 与模型不包含在安装包中；需要时按 README 的“视频口语训练”说明执行 `./scripts/setup-trainer.ps1 -WithVocals`。
- 安装包当前未进行代码签名，Windows SmartScreen 可能提示“未知发布者”。
- 应用内自动更新检查仍使用原项目仓库地址；从本仓库 Releases 下载的新版本需要手动覆盖安装。
