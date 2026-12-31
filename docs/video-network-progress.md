# 视频网络与处理进度

2026-10-16 新增，2026-10-17 调整入口：视频下载／导入过程中显示进度和取消；导入失败时才出现折叠的**网络设置**和“重试导入”。正常学习和成功导入后不占用训练版面。没有安装包或发布。

## 使用

| 选项 | 行为 |
| --- | --- |
| 自动跟随系统（默认） | Chromium 为实际网页、字幕、音频/CDN 地址解析系统代理或 PAC；按规则返回的路线顺序连接 |
| 使用系统路由（直连 / TUN） | 不使用应用层代理及环境代理，所有外部连接由操作系统网络路由处理；TUN 是否接管取决于第三方客户端的规则 |
| 指定代理 | 使用填写的 HTTP、HTTPS、SOCKS4/5 地址，可包含账号密码；失败不会擅自改走直连 |

勾选“显示下载与处理进度”，保存后用于下次任务。导入失败后可调整链接和截取范围，重试按当前表单重新提交；重试时设置收起，成功后隐藏。设置仍会在后台读取，正常学习时隐藏不会重置原有代理或进度偏好。设置和代理凭据使用 Electron safeStorage 加密存于 `userData/trainer/network-settings.bin`，不属于学习迁移包。默认值不要求先保存。程序不会改写 Windows 代理、DNS 或第三方 TUN 配置。

设置适用于视频解析、字幕及原声下载。标准 TTS、Azure、独立模型下载仍使用各自原有连接方式。本机现有模型缓存继续复用。

## 进度含义

- 解析：正在获取视频信息、准备网络路线，显示已用时间。
- 下载：原生下载有总大小时显示百分比、已下载／总大小、速度和预计剩余时间；未知总量时显示已下载字节，进度条不填伪造百分比。
- FFmpeg 范围下载：「已写入音频」来自 FFmpeg 的输出文件，按已处理时长估算最终大小，写入速度只用于估算剩余时间。「网络接收」由主进程统计当前任务最近约 2.5 秒的入站流量，等到有两次有效采样才显示。HTTP 统计响应体，HTTPS 隧道包含 TLS 开销。音频码率、转码和缓冲都会影响写入量，不能拿它推算网络带宽。
- 转换／人声分离／模型准备：提供阶段状态；没有可靠总量时进度条为等待状态。首次准备模型可能联网下载。
- 识别与对齐：显示已完成／总音频窗口及百分比；准备模型后恢复窗口计数。
- 保存：只有材料校验和本地写入成功后任务才完成。

百分比始终属于**当前阶段**。下载 100% 后转入转换、识别或对齐是正常流程；预计时间是估计值。任务开始自动定位到状态栏，处理中状态与取消按钮保持可见；关闭进度显示仍保留状态文字和取消。

## 实现

`VideoTrainer` → `TrainerNetworkSettings`／`TrainerTaskProgress` → preload 的设置和任务状态 IPC → `TrainerService.withTask` → `TrainerNetworkBridge` + `TrainerRuntime` → Python `task_scope`／`task_progress.py` → yt-dlp hooks、FFmpeg 机器进度文件和 `speech_segments` 窗口计数。

- `trainer-network.ts` 提供任务专属随机 loopback HTTP 通道，每次带独立认证；端口、通道令牌不会交给 renderer。HTTPS CONNECT 保持 TLS 数据透传；HTTP 请求不把本地通道认证转发给源站。
- 自动模式使用专用内存 Chromium session，任务开始刷新系统代理配置，按真实目标地址执行 PAC。HTTP、HTTPS 和 SOCKS 上游由主进程连接，因此 Python 与 FFmpeg 不再各自决定外部出口；系统/TUN 看到的外部连接来自 inspace 主进程。固定代理优先级与 PAC 路线列表被保留，本地 loopback 始终本地连接。
- 主进程代理连接支持超时、取消、上游认证和背压；干净 EOF 会发完缓冲字节。指定代理连接失败不自行直连；自动模式只尝试 PAC 显式提供的后续路线。
- YouTube 点播截取：yt-dlp 的时间范围参数会让 FFmpeg 接管下载，原生分片并发设置随之失效。`YoutubeRangePP` 在选定纯音轨后检查传输方式。普通未加密 HLS 点播保留初始化信息，只并发取与选区重叠的分片（最多 10 路），合成 MP3 时按首片内偏移精裁。加密、时间线不连续或无法安全切分的清单保留 FFmpeg 路径。HTTP(S) 直链音轨用支持 `request_size` 的 FFmpeg 每次请求 1 MiB 并复用连接，旧版保留原请求方式。两条路径均沿用原任务代理。
- 范围下载遇 HTTP 403、FFmpeg 连接失败 -138 或流 I/O 中断 -5 时，最多重新解析并改用一次原生完整下载后本地截取。保留 Cookie、请求头和相同网络策略，直播与其他错误不会无限回退。Python 独立调用仍兼容之前的静态系统代理和 SOCKS 原生回退；应用内 SOCKS 已由主进程通道转换，可继续快速范围下载。
- Python 仅输出白名单 JSON 进度；yt-dlp 日志固定到 stderr，即使 QA 开启 DEBUG 也不会污染任务事件。主进程按任务 UUID 和序号丢弃旧事件，界面每 500ms 读取快照；数据中没有源 URL、Cookie、代理密码或通道令牌。
- 取消关闭网络连接和后端进程树；迟到响应不能入库。网络/任务状态只在主窗口 main frame 可读写，迁移忙碌时沿用原有互斥。

## 验收

- 应用全套：43 文件／276 项通过。专项包括 PAC 路线解析、HTTP 代理、带认证的 SOCKS5、显式代理失败及安全提示、4 MB 隧道缓冲区完整性、设置持久化、主窗口限制、取消与迟到事件、未知总量及阶段切换。
- Python：后端 14 项、分段 17 项、任务进度 5 项通过；严格 TypeScript 和生产构建通过。
- 2026-12-31：`pnpm test:trainer` 包含真实 yt-dlp、FFmpeg 和本地 HTTP 的分片并发、请求范围、时长与音调定位验收。测试用合成的 YouTube 元数据，跳过语音识别。网络桥测试覆盖 HTTP、CONNECT 收包计数和停流归零，IPC 与 UI 测试区分网络速度和写入量。匿名公开样例触发登录验证，未验证登录后的站点速度。
- `tmp/qa-network-progress.cjs`：真实 Electron、Chromium PAC、preload、IPC、Python、yt-dlp、原声文件。网页与媒体分别经过两个代理；另验证系统路由、指定代理、下载百分比、进度栏在可视区域、取消不写材料、取消后新服务导入、设置重启保留。3 次成功导入，零渲染错误；媒体字节与源 MP3 一致。未改变用户系统代理或 TUN。
- `tmp/qa-youtube-proxy.cjs`：用户 YouTube 链接 `vDrhSXHOte0&t=2s`，2–32 秒真实下载、分段对齐、30 秒原声播放、Range 和持久化通过；界面显示下载阶段的实测非零百分比。新日志 `tmp/qa-youtube-network-progress.log`，进度截图 `tmp/youtube-network-progress.png`。
- 日志：`tmp/app-network-progress.log`、`backend-network-progress.log`、`python-task-progress.log`、`python-segmentation-network.log`、`build-network-progress.log`、`qa-network-progress.log`。截图 `tmp/network-progress.png`；测量事件 `tmp/network-progress-events.json`。

## 范围与限制

没有切换用户真实 TUN 客户端或逐一测试各代理品牌。系统路由已通过真实套接字验证，第三方 TUN 的按进程分流和 DNS 规则仍由其客户端决定。外部浏览器的专属代理扩展、登录账号、集成认证和站点播放保护不会自动继承；不能承诺任意网页能播放就一定可下载。PAC 和指定代理验证的是连接路径，不能修复站点不支持、Cookie 权限或 DRM 等问题。
