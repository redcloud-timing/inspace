# inspace 当前快照

Windows x64 Electron 英语学习应用。仓库 redcloud-timing/inspace，主线 main。源码版本见 package.json，发布状态见 [最新正式版](https://github.com/redcloud-timing/inspace/releases/latest)。打包发布先读 agent.md，推送版本标签会触发正式发布。

- 新对话发「做第 6 项」或「继续 T06」。运行 `node scripts/task.mjs 6` 只取该任务。目录和进度见 [任务表](tasks.md)，无编号任务按 [代码地图](code-map.md) 标题定位。不要默认读取历史日志。
- 入口 PracticeApp → preload → main/index。ChatGPT 网页陪练，独立窗口串行复盘。真实登录、语音与网页变动需人工验收。
- 视频采用自然句和播放块两层模型 v2。YouTube 普通 HLS 选区并发，直链按 FFmpeg 能力分段，网络接收与音频写入分列。真实误切与实网速度待人工核验。
- EPUB 连续阅读、预取三句，陪读中点句只讨论。Open Learner Dict 1.1/1.2 手动导入。复习「下一张」确认记住。迁移包不含书籍正文、进度、朗读缓存及独立方法库。
- 验证按影响选 `pnpm lint`、`pnpm test --maxWorkers=2`、`pnpm test:trainer`、`pnpm build` 后 `pnpm test:qa`。网页兼容性可单跑 `pnpm diagnose:chatgpt`。开发启动见 [dev-startup](dev-startup.md)，自动验收只用隔离 profile。
