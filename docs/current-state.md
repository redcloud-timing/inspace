# 当前状态

> 给接手的智能体／人：这里只保留仍有效的当前事实，保持一页；过程记录追加到 `docs/agent-sessions.md`，更早历史查 Git。

最后核对：2026-12-31 18:24 +08:00

## 现在

- 产品：inspace（原 SpeakHub），Windows x64 Electron 应用，版本 **0.3.2**；分支 `main`，远端 `redcloud-timing/inspace`。最新正式发布为 `v0.3.2`（2026-12-31 16:56 +08:00 发布，标签提交 `a1c967e`），HEAD 以 `git log -1` 为准。
- 发布：`v0.3.2` 已由 `windows-release.yml`（run `52934273851`）构建并通过安装器校验与全新安装测试，正式 Release 见 <https://github.com/redcloud-timing/inspace/releases/tag/v0.3.2>；GitHub 资产 `inspace-0.3.2-Setup.exe` 为 372,778,814 字节，SHA-256 `22299369B83C695FCE4C025EA7B56F51E4BAA77A2B2ED0604D166ADD99283BE7`，NotSigned。本机 `release/inspace-0.3.2-Setup.exe` 是 2026-12-31 16:29 的本地验证包（372,779,843 字节，SHA-256 `99AB5076E6E7DAEE1541971E7F959A3AEFE04C1B59C9F0990D484D8815533B77`），与 GitHub 资产不是同一构建，请勿混用校验值。
- 验证入口：`pnpm lint`、`pnpm test --maxWorkers=2`（73 文件／509 项通过、4 项 gated 跳过）、`pnpm test:trainer`（53 项通过）、`pnpm build`、`pnpm test:qa`（6 个 Electron 场景 + 4 个 ChatGPT DOM 快照）。本次未打包。CI 在 `.github/workflows/ci.yml`，Windows 上跑同一组检查；Python 测试通过 `requirements-test.txt` 安装轻量依赖（含 multipart、Whisper 边界与分词），runner 另装 ffmpeg 以满足真实媒体边界测试，并统一调用 `pnpm test:trainer`。`a1c967e` 的 main Verify（run `52933631268`）与 `v0.3.2` 标签 Verify（run `52934273807`）均已通过。
- 配置校验：`pnpm diagnose:chatgpt` 离线回放 `tests/chatgpt-diagnostics/`，不操作真实账号；真实 ChatGPT 登录、语音与 DOM 变更仍需人工验收。
- 主进程：`src/main/index.ts` 负责生命周期/IPC；字幕浮窗由 `src/main/subtitle-overlay.ts` 的 `SubtitleOverlay` 独占，QA 主进程钩子用 `subtitleOverlay.rootWindow`。
- 视频口语：自然句与播放分块两层模型（`segmentationVersion: 2`）；真实误切/误并样本仍待人工验收。
- YouTube 截取（本地源码，未发布）：普通 HLS 音轨按选区并发下载，支持 `request_size` 的 FFmpeg 对直链分段请求。FFmpeg 模式分列网络接收速度与音频写入量。本机开发环境的旧 FFmpeg 无直链分段选项，配套运行时支持。登录后的实网速度待人工核验，详见 `docs/video-network-progress.md`。
- 书籍精读：连续滚动阅读器、外观与播放方式、自动预取三句；语音陪读点句只讨论、手动播放；AI 语音与麦克风独立开关；提示词可配置。
- 本地词典：Open Learner Dict 兼容 1.1/1.2，默认英英、中文按需展开；未安装文字词库时引导到上游 releases，不做应用内自动下载。
- 打包：`pnpm package:win` 先准备 `tmp/win-trainer` 运行时，再构建并生成 NSIS 安装包；配置保留 `en-US`/`zh-CN` locale，排除 torch headers/tests 与 Python 缓存，使用 maximum 压缩。实测连续两次打包的 `app.asar`、`inspace.exe` 与打包源码哈希一致，但安装器哈希和字节数不同（NSIS 时间戳/元数据），因此不可字节级复现；更新安装包后需检查体积与全新安装。

## 关键路径

- 入口与架构：`src/`、`resources/`、`docs/code-map.md`（先读相关章节）。
- 交接与启动：`AGENTS.md`、`agent.md`（打包/升版/发布前必读）、`docs/dev-startup.md`、根目录 `start-dev.cmd`。
- 真实开发数据 `tmp/dev-profile`：含登录与学习档案，禁止删除、重置、提交或用于自动验收；自动检查用隔离临时 profile。
- 生成物与日志：`out/`、`release/`、`tmp/` 均被 Git 忽略，不随仓库交接。

## 不要误读

- 父目录 `HANDOFF.md`、`本地开发说明.md` 和带前导空格的旧 ` SpeakHub-master` 目录都是历史材料，不是当前真相。
- 自动夹具通过不等于真实 ChatGPT 账号链路通过；未验证的联网、语音和安装后人工步骤要在交接中明确标注。
