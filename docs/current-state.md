# 当前状态

> 给接手的智能体／人：这是最新工作快照，保持一页，不写长历史。每次工作结束更新本文件；过程记录写到 `docs/agent-sessions.md`，更早的历史查 Git 和已有文档。

最后核对：2026-12-31 14:30 +08:00

## 现在

- 产品：inspace（原 SpeakHub），Windows Electron 应用，版本 **0.3.1**。
- 仓库：分支 `main`；最新发布基线是 `1a39ffc`（Ship inspace 0.3.1 self-contained Windows trainer and fresh-install checks），其后有 2026-12-30 的图标改造和文档提交。当前 HEAD 以 `git log -1` 为准。
- 发布：origin 已有 `v0.3.1` tag，公开的 GitHub Release 页面可访问；父 GitHub 仓库为 `redcloud-timing/inspace`。本机安装包是 `release/inspace-0.3.1-Setup.exe`（380,635,224 字节，2026-12-29 构建，仍是旧图标）。注意 `release/` 被 Git 忽略。
- 视频口语分句采用“自然句／播放分块”两层：新导入和后台重新对齐产出的 v2 材料只在句末标点、≥2.5 秒长停顿或文本末尾切自然句；无标点超长语音（>45 秒或 >80 词）才安全拆分并标记回听；自然句内部再切成 ≤14 秒／≤40 词的播放块，`joinNext` 保护链不切断。训练卡、提示预览、复盘、AI 陪练语境以及收藏／批注都按完整自然句处理，播放和词高亮遍历其播放块；旧材料没有 `sentenceIndex` 时仍按一块一句兼容，不自动重切。下一步用真实误切／误并样本做人工验收。
- 书籍精读开发版采用类阅读器的连续滚动分页界面：可设置每本书的背景、字体、字号和行距；语音分为连续播放与单句循环，普通阅读模式点击任意句跳转并播放，页码可输入跳转。底部以朗读控制、语速/音色和独立的「开启语音陪读」核心按钮为主，下方只保留盲听、收藏等次要操作，不再有提示小字和「精读工具」面板；界面不再提供合并精读单元或调整分句，旧进度里已保存的连续精读单元仍按单元朗读，点其他句、跳读或查词收成单句。开始播放后约 200 毫秒自动预取当前单元之后最多三句（可到下一章），停止、跳读或离开会撤掉排队请求，旧 `progress.prefetch` 不再控制行为。语音陪读开启后自动显示悬浮字幕，并在书页内提供显示/隐藏字幕；语音对话保持常驻，由手动开关控制，不会在回答结束后自动静音；陪读提示词可在「提示词设置 → 书籍精读」中修改，默认全程英语交流。语音陪练开启时，点击句子只切换当前讨论句并同步语境，不启动本地朗读；若本地朗读正在播放，点击另一句会停止朗读并切到该句讨论，但不自动播放新句。只有手动点播放/重播才启动本地朗读，并同时暂停麦克风对话、静音 AI 语音输出；停止后两个开关都不自动恢复，继续语音陪练需手动重新打开。书页有独立的「与 AI 对话」麦克风开关和「AI 语音」输出开关；离开阅读页仍会关闭麦克风。用法见 `docs/ebook-learning-design.md` 顶部。下一步在真实账号与真实窗口中确认语音网页能接收语境同步与手动开关、听得到麦克风，并人工检查点句讨论/手动播放流程、新底部布局在不同窗口尺寸下的观感以及长视频下载进度显示。

## 最近完成

- 2026-12-31：视频口语修复“一句话被切成两句／两个短句被并成一句”等分句问题。根因是旧 `segment_words` 把练习短片段 DP 当自然句划分，8 秒目标、长度惩罚、逗号／从句词和 1.1 秒停顿都会制造切分。`resources/trainer/speech_segments.py` 新增 `group_natural_sentences`、`_chunk_sentence`、句末标点／缩写识别和输入校验：自然句只由句末 `.?!`、≥2.5 秒停顿或文本末尾结束；无标点安全阈为 >45 秒或 >80 词且只在保护链边界拆并标记；每句再切成 ≤14 秒／40 词块并写 `sentenceIndex`／`sentencePart`／`sentencePartCount`，`process_audio` 升为 `segmentationVersion: 2`。`src/shared/trainer.ts` 新增 `trainerSentenceGroups`／`trainerSentenceGroupAt`／`trainerSentenceNumber`，`VideoTrainer.tsx` 的进度、上下句、收藏、批注和整组原声播放，`PromptFlowPreview.tsx`、`TrainerReview.tsx`、`TrainerCompanionPanel.tsx` 及伴聊共享构建都按自然句寻址；`trainer-service.ts` 与 `text-annotation.ts` 的收藏／批注取完整句文本和首块锚点。`resources/trainer/test_segments.py` 新增自然句／分块／旧兼容回归，前端补了自然句分组、收藏与跨块高亮测试。验证：Python `test_segments` 23/23；全量 `pnpm test --maxWorkers=2` 73 文件／502 项通过（4 项 skipped）；`pnpm lint`、`pnpm build` 通过。未操作真实账号或 `tmp/dev-profile`；真实视频的听感与误切／误并样本仍需人工验收。
- 2026-12-31：视频下载显示字节速度与总量，精读页自动预取并精简底部布局。`resources/trainer/task_progress.py` 让 FFmpeg 范围下载从机器进度读取 `out_time_us` 和输出 `total_size`，在 starting/resolving/downloading 阶段上报已下载字节、按字节增量测得的速度、按输出字节/时长估算的总量（`totalBytesEstimated`）与 ETA；估算总量仅在下载阶段且已有稳定样本后显示，转换与本地裁剪不报下载字节，原生 yt-dlp 继续用原有 hooks；`src/shared/trainer-task.ts` 与 `TrainerTaskProgress.tsx` 显示已下载／总大小（估算或未知）和速度。`useBookPrefetch` 改为播放状态（`audio.status !== 'idle'` 且可见）自动开启，约 200 毫秒后只预热当前精读单元之后最多三句（可跨章），停止/隐藏/切页取消；`BookReader.tsx` 与 `books.css` 删除提示小字、精读工具面板及其状态，新增独立强调样式的 `.bk-voice-cta > .bk-voice-start` 语音陪读按钮，底部仅保留盲听和收藏等次要动作；旧 `unitEnd` 与 `prefetch` 字段继续读取兼容。`BookReader.test.tsx` 重写为 16 项（含播放触发预取、未播放不预取、切章撤掉旧预取、旧分组兼容），新增 `TrainerTaskProgress.test.tsx` 2 项，Python `test_task_progress` 增至 7 项。验证：全量 `pnpm test --maxWorkers=2` 73 文件／496 项通过（4 项 skipped）、`pnpm lint`、`pnpm build`、Python 7/7 通过；用 `tmp/win-trainer/ffmpeg.exe` 实测管道输出 MP3 的 `-progress` 文件包含 `total_size`。未操作真实账号或 `tmp/dev-profile`，未升版、打包或 push；真实长视频的进度观感与界面视觉仍需人工验收。
- 2026-12-31：书籍精读语音陪练改为点句讨论与手动朗读分离。`src/renderer/BookReader.tsx` 在语音会话开启后，点句只更新当前句/精读单元并同步给 AI，不启动本地 TTS；若本地朗读正在播放，点另一句会自动停止朗读并切换讨论目标，不自动播放新句。只有播放/重播按钮启动本地朗读，并同时调用 `books:mute` 暂停麦克风、调用 `books:audio(id, false)` 静音网页 AI 语音，语音会话不结束；停止朗读后两个开关都不自动恢复。普通阅读模式点句即播不变；切页不再临时静音 AI 语音。`BookReader.test.tsx` 增至 15 项，覆盖双静音、播放中点句切换讨论、快捷键与字幕等。验证：定向 `BookReader` 15/15；全量 `pnpm test --maxWorkers=2` 72 文件／493 项通过（4 项 skipped）、`pnpm lint`、`pnpm build` 通过；未操作真实账号或 `tmp/dev-profile`，真实网页语音联动仍需人工验收。
- 2026-12-31：书籍精读页把网页 AI 语音输出与麦克风对话拆成两个独立开关，并让语音对话常驻、提示词可配置。`src/shared/prompt-templates.ts` 新增可编辑的 `book.voice` 会话要求，默认要求全程英语交流；`PromptSettings.tsx` 增加「书籍精读」级别与编辑说明，`resolveBookVoiceOpening` 读取 `practicePreferences.promptOverrides`。`src/main/book-voice.ts` 移除回答完成后的自动静音与 `handleTranscript`，麦克风保持到手动关闭或离开阅读页。`BooksApi` 与 `books:audio` IPC 增加带 `temporary` 的输出静音控制：临时静音不覆盖用户选择，`BookVoice.pause()` 只关麦克风，恢复开麦时按当前输出开关决定网页音频是否可听。阅读器本地朗读、切句、查词与播放前只临时静音 AI 语音，不再调用 `mute`，因此麦克风对话保持开启；本地朗读自然结束或停止后，AI 语音按阅读页开关恢复，麦克风仍不自动开麦；离开阅读页仍会止损关闭麦克风。`BookReader.test.tsx` 增至 14 项，`book-voice.test.ts` 与 `PromptSettings.test.tsx` 更新为常驻对话与可编辑英语提示词。验证：全量 72 文件／492 项通过、4 项 gated 跳过，`pnpm lint`、`pnpm build` 通过；真实账号与真实网页音频输出仍需人工验收。
- 2026-12-31：书籍精读界面改为连续滚动阅读器。`src/shared/books.ts` 为每本书进度新增可选 `appearance`（主题/字体/字号/行距）与 `playback`（continuous/loop），旧进度缺少字段时回退默认值；`BooksApi` 移除已废弃的 `discuss`。`src/renderer/BookReader.tsx` 重写为全高书架式阅读页：顶部章节与「Aa」外观面板、带上下页和输入跳页的页码/本章进度条、中间 `.bk-text` 连续滚动正文、高亮当前精读单元、点击句子从该句播放、连续模式结束后自动下一句、循环模式只循环当前句；空间滚动定位按视口高度分页，切换外观不打断播放；保留跨段精读单元、盲听、分句调整、收藏、查词、预取和语音陪读。`src/renderer/books.css` 增加四套主题、字体/字号/行距变量、弹性阅读布局与窄屏适配。`src/main/index.ts` 的 `books:start-voice` 改由 `startPracticeWithSubtitles` 包装，`PracticeApp.tsx` 向阅读器透传字幕可见状态与显示/隐藏回调，开启语音伴读后自动显示字幕且可在书页内切换。`src/renderer/BookReader.test.tsx` 重写为 12 项交互回归；`src/main/book-store.test.ts` 新增外观与播放方式持久化校验。验证：目标测试 `book-store` 13/13、`BookReader` 12/12；`pnpm test` 72 文件／488 项通过、4 项 gated 跳过；`pnpm lint`、`pnpm build` 通过。未操作真实账号或 `tmp/dev-profile`，未升版、打包、push；真实网页语音自动静音与新 UI 的桌面视觉仍需人工验收。
- 2026-12-31：书籍精读支持跨自然段连续精读单元与“每次提问单独开麦、答完就静音”。阅读器可把当前句与后续句合并为单元（跨段自动包含中间句，单句可拆回），朗读、词高亮和预取按整个单元处理；语音每次开麦只补发当前单元及本章相邻三段内尚未提供的上下文，保留已讲内容。语音陪读监听回答完成事件后自动静音，失败有可恢复提示，手动静音、切句、查词、跳读和离开页面仍会止损；移除独立文字讨论面板。验证：定向 3 文件／29 项通过，全量 `npm test` 72 文件／484 项通过（4 项 gated 跳过）、`npm run lint`、`npm run build` 通过。改动涉及 `src/main/{book-store,book-voice,index,preload}.ts`、`src/renderer/{BookReader,BookReader.test,PracticeApp,useBookAudio}.tsx/.ts`、`src/shared/books.ts` 与 `books.css`，并删除 `BookDiscussion.tsx`。未操作真实账号或 `tmp/dev-profile`，未升版、打包或 push；真实网页的自动静音链路仍需人工验收。
- 2026-12-30：修复书籍精读语音首次点击报“尚未确认 ChatGPT 对话地址，麦克风保持静音。请稍后重试。”根因：`books:talk` 同步要求已缓存的地址，而后台只做一次性捕获且不稳定 URL 被忽略，语音启动后地址确认尚未完成时直接报错，超时/异常后也没有可共享的重试确认。修复：新增 `src/main/book-conversation.ts` 的 `BookConversationBinding`，让前台点击与后台捕获共享同一个可等待、失败可重试的确认过程；只在稳定 `/c/<id>` 地址上绑定并固定首个会话地址，不把临时地址写入记录，新对话也不会复用旧地址。`src/main/index.ts` 的 `books:talk` 与 `captureChat` 共用该绑定，等待后会检查会话切换、绑定替换与 `BookVoice.revision`，取消后不会自动开麦。验证：全量 `pnpm test --maxWorkers=2` 72 文件／478 项通过（4 项 gated 跳过）、`pnpm lint`、`pnpm build` 通过；真实 ChatGPT 账号下的联网链路尚未人工验收。未操作 `tmp/dev-profile`，未升版、打包或 push。
- 2026-12-30：修复“请等待上一场复盘完成。”阻塞下一场。根因：上一场自动复盘占用共享 ChatGPT 网页视图 `chatHostView`，主进程 `reviewBusy` 拒绝 `practice:start`、书籍讨论/语音和视频陪练，渲染层在 `reviewPending` 时再次拦截开始。修复：新增 `ReviewQueue`（不同会话串行、同会话去重、失败不堵塞后续）与独立隐藏复盘窗口 `chatgpt-review-window.ts`（共享已登录 partition、静音、禁止新窗口与非白名单导航）；`generateArchivedReview` 走队列并移除练习/书籍/陪练的复盘阻塞；账号登录/缓存变更、切换档案、数据清除和迁移仍在复盘运行期间等待。渲染层允许立即开始下一场并提示复盘在后台生成，上一场结果仍通过 `practice:reviewed` 更新，失败可在学习页重试。验证：定向 5 文件 22 项、全量 `pnpm test --maxWorkers=2` 71 文件／471 项通过（4 项 gated 跳过）、`pnpm lint`、`pnpm build` 通过。未操作 `tmp/dev-profile`，未升版、打包或 push。
- 2026-12-30：修复视频和本地音频导入等长时间训练请求的 `TypeError: fetch failed`。根因：`TrainerRuntime` 用 Node undici `fetch` 请求本地 Python 服务，未配置 dispatcher 时默认 5 分钟无响应头／响应体超时会在长提取与转写（显式超时 30 分钟）中途断开请求，底层为 `UND_ERR_HEADERS_TIMEOUT`。修复：`src/main/trainer-runtime.ts` 使用独立 undici `Agent`（`headersTimeout: 0`、`bodyTimeout: 0`），仍由每次请求的 `AbortSignal.timeout` 控制总超时并避开环境代理，停止、退出和启动失败时回收连接池；新增直接依赖 `undici@6.27.0` 与回归测试。验证：目标测试 28 项、全量 `pnpm test --maxWorkers=2` 69 文件／466 项通过（4 项 gated 跳过）、`pnpm lint`、`pnpm build` 通过；Electron 38.8.6 运行时验证显式超时生效且 0 值不再触发 headers timeout。未操作 `tmp/dev-profile`，未打包或升版。
- 2026-12-30：修复「音频分割尾词被截断」。根因：句子 `end` 取最后一个词的 forced-align／Whisper 词尾，不含尾音／收音衰减；播放范围 `trainerPlaybackRange` 的句尾补白又被 `min(0.18s, 与下一句间隔/2)` 封顶，句间无空隙时直接归零。修复：`resources/trainer/speech_segments.py` 新增 `extend_sentence_tails`，用 faster-whisper 自带的 Silero VAD 把仍处于语音区的句尾延到可闻语音结束处（最多 +0.8s、不越过下一句起点，VAD 失败保持原边界），新导入与重新对齐生效；`src/shared/trainer.ts` 的播放终点改为在存储 `end` 上固定加 0.3s，不再按下一句空隙折半或归零，旧材料也生效。公开 QA 253 句中 233 句句尾被延长（中位 +0.24s，最大 +0.8s），文本、词时间和起点均未变；旧播放范围下有 166 句切在 VAD 语音区内，新范围下 132 句到达该语音区终点，少数连续语音／漏字幕场景仍受上限和下一句起点约束。验证：Python `test_segments` 20 项、目标前端测试 22 项、全量 `pnpm test` 66 文件／440 项通过（4 项 gated 跳过），`pnpm lint`、`pnpm build` 退出 0。未触碰 `tmp/dev-profile`，未打包、升版或 push；详见 `docs/agent-sessions.md`。
- 2026-12-30：EPUB 2/3 书架、分句修订、进度、盲听、连播、收藏回跳和文字讨论保留。新增自然段和语音陪读见 `3607377`、`7a80a35`。全量 69 文件 465 项通过、4 项按条件跳过，lint 与 build 通过。隔离 Electron 复验真实 Edge 预取及断网模拟下缓存播放、本地模拟语音页同一会话和克隆麦克风门控。未使用真实账号，未打包。
- 2026-12-30：仓库搬到 `E:\inspace` 后修复开发启动失败（`Cannot find module 'electron/package.json'`）。根因是 Windows 上 pnpm 的 `node_modules` junction 与 `.bin` shim 记录了绝对路径，搬家后全部指向旧目录；已按锁文件用本机 store 重装并补装 Electron 运行时（`dist\electron.exe`），未改依赖清单或锁文件。`scripts/start-dev.mjs` 现会在项目内 Electron 缺失／失效时自动执行 `pnpm install --frozen-lockfile`，在 `dist\electron.exe` 缺失时自动补跑 `install.js`；`.cmd` 与 `.mjs` 均不依赖当前目录，可从任意目录或快捷方式调用 `E:\inspace\start-dev.cmd`。验证：在模拟搬家的带空格路径副本中自愈成功；在仓库外目录 `--check` 返回 0；隔离 profile 真实启动（构建、Vite 服务、Electron 窗口响应）通过并清理；`pnpm lint`、`pnpm build` 通过。
- 2026-12-30：新增可双击的开发版启动器。仓库根 `start-dev.cmd` 调用 `scripts/start-dev.mjs`（纯 ASCII + CRLF，检查 Node.js／pnpm，失败时暂停提示）；父目录 `start-dev.cmd` 已改为转调仓库根入口；仅脚本与文档修改。已用 `--check` 验证两处入口，并以隔离 profile 经启动器完成一次真实开发构建与 Electron 启动验证（进程与临时数据已清理，未触碰 `tmp/dev-profile`）。
- 2026-12-30：集成 Open Learner Dict 离线英汉双解词典（上游 v1.2.0，CC BY-SA 4.0）。主进程新增惰性只读 SQLite 查询层、MDD 音频读取器和独立资源管理器；文字 SQLite、单词音频 MDD、例句 MDD 分别在 `userData/dictionary/assets/` 下管理，可独立导入/移除、热切换且不触碰学习档案。字幕、视频训练、AI 对话与生词复习接入统一词典浮层，支持英/美音、双语切换、词内跳查与返回、选区查短语、收藏携带原语境；设置页新增本地词典管理。详见 `docs/code-map.md` 的本地词典章节。
- 本轮词典验证：全量 `vitest run` 66 个文件／440 项通过、4 项 gated 跳过；连接真实 SQLite/MDD 的 `open-learner-dictionary.test.ts` 9/9 通过；`pnpm lint` 与 `pnpm build` 通过；真实查词平均 0.33–4.20 ms。用隔离 profile 启动构建后的应用，设置页显示文字词库 v1.2.0、75.3 MB、137,820 个词条，IPC 查询 8 个验收词全部符合预期，音频缺失时返回可读提示。词库/音频大文件仅在 `tmp/old-dict/`，未提交、未打包。
- 2026-12-30：应用图标改为青绿渐变圆角方块 + 白色小写 `inspace` 字标，标题栏改用透明两色字标（`src/renderer/assets/app-icon-transparent.png`，高 24px）并移除重复文字；新增 `scripts/build-app-icons.py`，从同一来源重新生成 `resources/` 和 `src/renderer/assets/` 的图标。
- 本轮验证：`node ./node_modules/typescript/bin/tsc --noEmit`（`tmp/ins-lint.log`）、`node ./node_modules/vitest/vitest.mjs run`（`tmp/ins-tests.log`，64 个测试文件／430 项通过）、`node ./node_modules/electron-vite/bin/electron-vite.js build`（`tmp/ins-build.log`）退出码均为 0；未运行 `pnpm package:win`，安装器、桌面快捷方式和已安装 exe 要重新打包后才会显示新图标。
- 2026-12-29：项目已改名为 inspace，完成 v0.3.0、v0.3.1 和自带 Windows 视频训练器的安装包；提交历史见 `git log`。
- 2026-12-29：建立跨智能体接手规则和交接日志（本文件、`AGENTS.md`、`docs/agent-sessions.md`）。只改文档，未改业务代码。
- 上一轮留下的验证证据（本轮未重跑）：`tmp/ins-tests.log` 为 64 个测试文件／430 项通过；`tmp/ins-python-tests.log` 为 42 项通过；`tmp/ins-package.log` 生成 0.3.1 安装包和 blockmap；`tmp/ins-c-native.log` 的全新安装夹具检查通过（0.3.1、trainer whisper/demucs 可用、导入 mp3、保存 video/text）。

## 关键路径

- 业务代码与入口：`src/`、`resources/`、`package.json`。
- 架构、调用链、修复历史和验证入口：`docs/code-map.md`（具体任务先读相关章节）。
- 视频训练／打包相关：`docs/video-trainer.md`、根目录 `agent.md`（打包、升版、发布前必读）。
- 书籍精读：`docs/ebook-learning-design.md` 顶部为当前用法。正文和进度在当前档案的 `inspace-books-v1/`，不随迁移包导出。书籍卡片携带原句和来源。
- 本地词典：`src/shared/dictionary.ts`、`src/main/open-learner-dictionary.ts`、`src/main/mdd-reader.ts`、`src/main/dictionary-manager.ts`、`src/renderer/DictionaryPopover.tsx`、`src/renderer/DictionarySettings.tsx`、`src/renderer/dictionary.css`；测试数据与下载件在 `tmp/old-dict/`（忽略）。
- 本地开发启动：双击仓库根 `E:\inspace\start-dev.cmd`（可从任意工作目录调用或建快捷方式；父目录 `../start-dev.cmd` 也已改为转调它），内部调用 `scripts/start-dev.mjs`（本机 Node.js v24.15.0 与 pnpm 10.34.7）；依赖失效或 Electron 运行时缺失时会自动按锁文件重装／补装。命令行的 `--check` 只检查／准备运行时，`--profile <目录>` 使用隔离数据目录，默认 `tmp/dev-profile`。详见 `docs/dev-startup.md`。
- 真实开发数据：`tmp/dev-profile`，包含登录信息、设置和学习档案；**不要删除、重置、提交或拿来做自动验收**。自动检查请用隔离的临时 profile。
- 可复用的自动验收脚本和日志在 `tmp/`；`tmp/` 和 `release/` 都被忽略，不随 Git 交接。

## 常用验证

- 代码检查：`pnpm lint`
- 测试：`pnpm test --maxWorkers=2`
- 真实词库测试（可选，不设环境变量时相关用例跳过）：`OPEN_LEARNER_DICT_SQLITE=<sqlite> OPEN_LEARNER_DICT_MDD=<mdd> pnpm exec vitest run src/main/open-learner-dictionary.test.ts`
- 构建：`pnpm build`
- 仅打包：`pnpm package:win`（先读 `agent.md`；只打包不等于授权 push/Release）
- 依赖按锁文件：`pnpm install --frozen-lockfile`

## 不要误读

- 父目录 `HANDOFF.md` 是修复历史，顶部最新的“源码无 Git 元数据／未提交／未打包”等只描述 2026-12-29 11:15 之前；仓库此后已初始化 Git、提交并发布。不要再把它当当前状态，也不要让新同事通读 100KB 的旧交接。
- 父目录 `本地开发说明.md` 是早期“仅 ChatGPT 网页”的说明；当前 0.3.1 已包含本地自包含视频训练器和安装包。
- 带前导空格的 ` SpeakHub-master` 目录只有旧的布局预览文件，不是开发仓库。
- `tmp/ins-native.log` 是一份较早的 Playwright 启动失败记录；后续 `tmp/ins-c-native.log` 的全新安装检查通过。不要把旧失败当成当前结论。
- 2026-12-30 仓库搬到 `E:\inspace` 后，Windows 上 pnpm 的绝对 junction／`.bin` 指向旧目录，曾导致 `Cannot find module 'electron/package.json'`；本机已按锁文件重装并补装 Electron 运行时（依赖清单和锁文件未改），启动器现在会自动修复这种状态。若仍失败，按启动窗口提示在仓库根运行 `pnpm install --frozen-lockfile`、`pnpm rebuild electron`，并检查当前目录确实是 `E:\inspace`。
- 真实 ChatGPT 账号的联网、登录和语音链路仍需要人工验收；自动夹具通过不等于真实账号链路已逐项确认。
