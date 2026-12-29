# inspace

**在 Windows 上，用 ChatGPT 网页练英语口语。**

inspace 把 ChatGPT 网页对话、英语口语练习、悬浮字幕、查词和学习记录放进一个桌面应用。它使用你自己的 ChatGPT 网页账号，不需要配置模型 API Key。本项目不是 OpenAI 官方产品。

[下载最新版本](https://github.com/redcloud-timing/inspace/releases/latest) · [English](./README.en.md)

## 下载安装

- **系统要求**：Windows 10 / 11（x64）
- **安装包**：在 [GitHub Releases](https://github.com/redcloud-timing/inspace/releases/latest) 的 Assets 中下载 `inspace-<版本>-Setup.exe`
- **当前状态**：安装包未做代码签名，首次运行时 Windows SmartScreen 可能提示“未知发布者”或“Windows 已保护你的电脑”。如果你从本仓库 Releases 下载，可选择“更多信息 → 仍要运行”继续。

安装后打开 inspace，在侧栏点击 **连接 ChatGPT**，按页面提示登录自己的 ChatGPT 网页账号，然后返回练习室开始使用。升级时下载新的安装包覆盖安装即可，本地学习数据不会因此删除。

> 当前界面没有更新按钮，新版本请回到 Releases 手动下载。

## 安装后能直接用吗？

**核心功能可以直接使用。** 安装包已包含桌面界面、本地词典和练习功能，不需要安装 Python、FFmpeg 或额外模型：

- ChatGPT 网页陪练（文字或网页语音）
- 对话字幕、悬浮字幕
- 本地词典查词、单词和句子收藏
- 对话保存、复盘、学习中心、词汇复习和迁移包导入导出

使用这些功能需要一台能访问 ChatGPT 的电脑和一个 ChatGPT 网页账号。

**视频口语训练不包含在安装包中。** 该模块依赖的 Python 3.11 运行环境、FFmpeg、模型和训练服务资源都没有随安装包发布，所以安装版点击“视频口语”会提示运行环境尚未安装。它目前只能在源码开发环境中使用：

```powershell
pnpm install
./scripts/setup-trainer.ps1 -WithVocals   # 需要 Python 3.11 和 FFmpeg
pnpm dev
```

YouTube 视频导入还需要 Node.js 22+ 或 Deno 2.3+；详细说明见 [视频口语训练](./docs/video-trainer.md)。

## 主要功能

### ChatGPT 网页陪练

连接 ChatGPT 网页后，可以一键开始：

- **随便聊聊**：围绕日常生活聊天，AI 会用一个容易回答的问题开场，不需要提前准备话题。
- **来场小辩论**：选择立场，进行轻松的两方辩论。
- **我有想聊的内容**：输入主题、问题，或粘贴自己的文章材料。
- **陪练偏好**：分别设置表达复杂度、回复长短、主动引导或跟随、纠错时机和纠错范围，设置会自动保存。

默认使用简单表达、简短回复、主动引导、结束后纠错，并只纠正影响理解的问题。表达复杂度控制 AI 的回复方式，不代表你本人的 CEFR 等级。

### 字幕、查词与学习中心

- 读取 ChatGPT 网页中的对话文字，在独立悬浮窗中显示字幕。
- 使用本地词典查词；词典未收录的内容可以在当前对话中请 ChatGPT 解释。
- 收藏单词和句子，结束后生成复盘并保存对话。
- 学习中心保留历史记录、词汇复习、句子收藏和学习概览，也可以把一次复盘的薄弱点带入下一次练习。
- 支持把学习数据导出为 ZIP 迁移包，在另一台电脑上导入。练习记录以 Markdown 和本地 JSON 索引保存。
- 录制/播放等本地数据均保留在应用数据目录。

### 视频口语训练（仅源码环境）

侧栏“视频口语”模块支持视频原声盲听听写、精听查词、录音跟读、整篇连读、文本/PDF/DOCX 材料、时间段截取、可选背景音去除和 Azure 音素评测。进度与结果会进入学习中心，收藏会保留原视频与句子来源。该模块不依赖 ChatGPT，但需要按上一节准备训练运行环境。

## 首次使用

1. 打开 inspace，点击侧栏 **连接 ChatGPT**，按页面指引登录。
2. 返回练习室，选择语音或文字。
3. 点击预制场景，或输入主题/材料后开始。
4. 语音由 ChatGPT 网页提供；可以使用应用中的麦克风按钮或快捷键暂停输入，也可以在设置中选择输入设备。
5. 结束练习并完成复盘，在学习页查看记录和收藏。

ChatGPT 部分不需要 API Key，也不需要本地语音模型。原项目中的 API 直连、阿里云语音识别和本地 VAD/TTS 配置已不在当前界面中；历史记录里原有的来源标记仍可读取。

## 从源码运行

环境：Windows 10 / 11、Node.js、pnpm。

```powershell
pnpm install
pnpm dev
```

验证：

```powershell
pnpm lint
pnpm test --maxWorkers=2
pnpm build
```

本地生成 Windows 安装包：

```powershell
pnpm package:win
```

产物为 `release/inspace-<版本>-Setup.exe`。推送 `v*` 标签后，GitHub Actions 会自动构建并发布到 Releases，详见 [GitHub 发布说明](./docs/github-release.md)。模块与验证入口见 [代码索引](./docs/code-map.md)。

为了兼容旧版本，应用内部包名和应用数据目录仍沿用 `speaksub`，学习迁移包的格式标识仍为 `speakhub-learning`；这些内部标识不影响显示名称、安装包名称或使用。

## 已知限制

- ChatGPT 网页结构或登录流程变化可能影响自动化和字幕采集；网页语音的可用性取决于账号、网络和地区条件。
- 自定义练习材料最多 20,000 字符；自动复盘处理的归档文本最多 60,000 字符，超过时只保留完整归档并提示手动分段复盘。
- 跨多次对话的长期记忆和主题检索尚未实现。
- 安装版不包含视频口语训练环境（见上文）；安装版不提供自动更新按钮，请在 Releases 手动下载。
- 真实账号下的网页语音、语音输入和复盘流程尚未在发布前逐项人工验收。

## 隐私与数据

- 练习、复盘和字幕内容会通过你登录的 ChatGPT 网页提交给 OpenAI；请遵守你所在地区的相关规定和 ChatGPT 的使用条款。
- ChatGPT 登录状态、应用设置、练习记录和收藏保存在本机应用数据目录。导出迁移包时，只有你选择的归档、卡片、训练记录和媒体会被写入 ZIP；登录凭据、Cookie、API Key 和浏览器会话不包含在迁移包中。
- 应用仍保留原项目的匿名生命周期统计：主进程发送启动、每 60 秒心跳和关闭事件，字段包括匿名安装/会话标识、版本、系统、架构、是否首次启动和运行时长，不包含练习正文、设置或登录信息。统计写入原项目的阿里云日志服务；原项目说明的保留周期为 90 天。
- 视频训练如果启用 Azure 音素评测，需要你自行提供 Azure 凭据；该凭据不会写入安装包。

## 问题反馈

请在 [GitHub Issues](https://github.com/redcloud-timing/inspace/issues) 提交问题，尽量附上 Windows 版本、inspace 版本、操作步骤和现象。请勿上传 ChatGPT 登录信息、API Key 或包含隐私的练习内容。

## 许可与来源

本项目基于 [yin-yizhen/SpeakHub](https://github.com/yin-yizhen/SpeakHub) 的 MIT 许可代码改造，并继续以 MIT 许可发布。原始版权声明和许可条款见 [LICENSE](./LICENSE)。ChatGPT 和 OpenAI 是 OpenAI 的商标；本项目与 OpenAI 没有关联。
