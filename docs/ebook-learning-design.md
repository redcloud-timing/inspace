# EPUB 书籍逐句学习设计草案

> 状态：设计草案，**尚未实现**。2026-12-30。
> 目标：导入一本书（优先 EPUB），自动拆成「章 → 段 → 句」，逐句学习，并能就当前句与 AI 讨论；同时给出高质量英语语音方案。

## 1. 结论先行

- **产品上**：把「书籍」做成独立于「文字材料／视频」的学习资料类型。书籍通常有几万到几十万字符，不能直接塞进现有 trainer 材料的 500,000 字符／20,000 句上限，也不能沿用 AI 陪练「开场一次发送全文」的做法。
- **拆句上**：保留「章 → 段」结构，在段落内做英文句界切分；只把句子作为学习单元，段落用于显示上下文。不要只用现有的按换行 + `.!?` 切分，它会把 `Mr.`、`U.S.`、`3.14`、`e.g.` 等误切。
- **语音上**：MVP 直接复用现有 Edge TTS 神经语音和持久缓存；质量升级首选 **Azure 官方语音**（复用现有加密 Azure 凭据，增加可选 TTS），其次按预算选择 ElevenLabs／OpenAI TTS／Google Cloud TTS，离线可选 Kokoro 一类本地模型。不要用系统 SAPI 语音作为主音色，它只适合作为明确的兜底。

## 2. 现状与可复用部分

| 能力 | 现状 | 对书籍功能的含义 |
|---|---|---|
| 句子导航、播放、变速、词典、收藏 | `src/renderer/VideoTrainer.tsx`、`ReviewCard.tsx` | 交互可复用，页面需按书籍结构重构 |
| 句子数据 | `src/shared/trainer.ts` 的 `trainerMaterialSchema`：最多 20,000 句 | 一本长篇可能超限，需要独立 `Book` 模型 |
| 文本导入 | `src/main/trainer-service.ts` `importText` 上限 500,000 字符；按 `splitTrainerText` 切句 | 书籍不能走同一条落库路径 |
| PDF/DOCX 提取 | `resources/trainer/engine.py` 的 `/api/extract-doc` | 可增加 EPUB 提取，不改现有格式行为 |
| AI 陪练 | `src/shared/trainer-companion.ts` 开场发送全文，合并后超过 72,000 字符直接报错 | 书籍必须改为有界上下文，不能发整本 |
| TTS | `src/main/tts-cache.ts` + `engine.py` 的 Edge TTS 7.3.1 | 缓存、词时间元数据可复用，需抽象 provider |
| Azure | 目前只用于可选的发音评测，凭据已用 safeStorage 加密 | 可作为高质量 TTS 的第一扩展点 |

相关文档：`docs/compact-word-review.md`（TTS 缓存与 Edge 版本）、`docs/video-trainer.md`、`docs/video-companion.md`、`docs/code-map.md`。

## 3. EPUB 导入与断句

### 3.1 解析流程

1. 主进程选择 `.epub` 文件，限制大小（建议 100 MB 以内）并校验 ZIP。
2. 读取 `META-INF/container.xml` → OPF → `manifest` / `spine`，按 spine 顺序得到章节；不要依赖文件名排序。
3. 读取书名、作者、语言、封面和目录（`nav.xhtml` 或 NCX）。目录标题优先于从正文首行猜标题。
4. 清洗 XHTML：保留段落、标题、引用、列表项和必要的强调；丢弃 `script`、`style`、导航、重复页眉页脚、纯装饰元素；解码 HTML 实体。
5. 每个 XHTML 文档映射为一个或多个章节，输出「章 → 段 → 句」。脚注先收起，允许在句尾保留标记，不做整页拼接。
6. 校验 ZIP 路径、解压后总大小、单项大小和条目数量，拒绝路径穿越和压缩炸弹；检测 `META-INF/encryption.xml`，对 DRM／加密内容明确提示「暂不支持」，不要静默导入乱码。

实现位置建议：EPUB 解包与 HTML 清洗放到 Python 训练服务的 `/api/extract-epub`（已有 `zipfile`、XML、HTML 解析与运行时，不新增重型依赖）；句子切分、章段模型和持久化留在 TypeScript 主进程，便于测试和后续复用。

### 3.2 英文断句规则

学习单元是「一句」，因此句界决定体验。英文不能只用正则 `.!?`：

- 常见缩写：`Mr.`、`Mrs.`、`Ms.`、`Dr.`、`Prof.`、`St.`、`etc.`、`vs.`、`e.g.`、`i.e.`、`U.S.`、`J.K.` 等不切。
- 小数（`3.14`）、时间（`10:30`）、带点缩写和网址不切。
- 引号、括号在句号外的情况：`."`、`!)`、`?”` 归入当前句。
- 省略号 `...` 视作用户文本保留，按上下文决定是否切分；破折号不强行当句号。
- 不应出现「整段成为一句」或「半句单独成为一张卡」：句长超过上限（例如 600 字符）时在分号、逗号等次级边界再切，并保留原文字符。
- 标题、目录、题记、对话短句保留为独立句；空段落不写入。
- 非英文内容：按 Unicode 句末标点（`。！？` 等）回退；英文书里夹杂的中文按同一规则处理。

API 上建议新增独立模块 `shared/book-text.ts`，不要把逻辑塞进现有 `splitTrainerText`，以免改变视频/文字材料行为。

## 4. 数据模型与持久化

建议在 `userData/books/` 下保存：

```ts
type Book = {
  id: string
  title: string
  author?: string
  language?: string
  coverPath?: string
  sourceFile?: string
  importedAt: number
  chapterCount: number
  sentenceCount: number
  progress: { chapterId: string; sentenceId: string; updatedAt: number }
  settings: { accent: 'en-US' | 'en-GB'; voice?: string; rate?: number }
}

type Chapter = {
  id: string
  bookId: string
  index: number
  title: string
  paragraphs: Array<{ id: string; index: number; sentences: Array<{ id: string; index: number; text: string }> }>
}
```

- `books/<bookId>/manifest.json` 保存书籍、进度和设置；`chapters/<n>.json` 按章保存内容。主进程按章读取，不把整本书一次性经 IPC 发给渲染进程。
- 独立于 `trainer-library.json`，避免触及 500,000 字符／20,000 句上限，也避免改变现有归档迁移格式。
- 删除书籍只删书籍目录；收藏卡片仍遵循现有独立存储；清空全部数据时单独确认。
- 收藏带书籍来源（bookId、chapterId、sentenceId、书名、章节名、原句），便于回跳；是否进入现有迁移 ZIP 另行决定，MVP 可先不迁移书籍正文，只保留学习进度导出。
- 若未来书籍很多，再考虑把章节 JSON 换成 SQLite；MVP 不必引入新数据库依赖。

## 5. 页面与学习流程

1. **书籍库**：在训练/学习入口新增「书籍精读」；列表显示封面、书名、作者、章节数、进度；「导入 EPUB」按钮；导入失败显示具体原因（加密、损坏、解压超限、无可读正文）。
2. **精读页**：
   - 左侧章节目录与进度；中间显示当前段落，当前句高亮，其余句子弱化。
   - 顶部显示书名／章节；底部固定「上一句」「播放」「下一句」「讨论当前句」。
   - 快捷键：空格播放/暂停，左右切句，`A` 讨论；切句自动保存进度。
   - 当前句大字显示，允许查词（复用现有词典浮层）、收藏、标记生词。
   - 播放当前句、自动播下一句开关；切章/离开页面必须停止播放并取消迟到的合成结果。
3. **AI 讨论**：右侧或现有陪练栏显示当前句上下文；沿用现有 ChatGPT 网页语音/文字陪练和复盘归档链路，但发送内容改为有界上下文。切句时若原聊天仍在，发短进度并更新当前句，不重新发送全文；原本暂停则保持暂停。
4. **后续模式**：听写、盲听、跟读可复用现有 trainer 的交互，但优先级低于「逐句精读 + 讨论」MVP。

### 5.1 书籍版 AI 上下文

不要提交整本书。建议每次只给：

- 书名、章节名、当前句在书中的序号；
- 当前句原文；
- 可选：当前段前一句/后一句，或最多 1–2 个短段（总字符建议 ≤ 6,000–8,000）；
- 固定讨论要求（解释、翻译、语法、写作意图等，可由现有提示词设置提供）。

这与现有 `companionMaterial` 的全文模型不同，建议新增 `BookCompanion` 适配层，而不是把整本书塞进 `TrainerMaterial` 绕过 72,000 字符限制。若用户要求「结合全书」再显式提供检索片段或章节摘要，不默认上传全文。

## 6. 高质量英语语音方案

### 6.1 先明确「高质量」由什么决定

1. **语音模型**：自然度、连读、语调、情感。Edge/Azure Neural 对学习材料已经清晰自然；ElevenLabs／OpenAI 等更接近真人；系统 SAPI 明显更机械。
2. **声音与口音**：英音/美音、男声/女声、语速。现有 Edge 已有 Ava/Andrew/Sonia/Ryan/Emma/Brian/Libby/Thomas。
3. **文本处理**：缩写、数字、货币、专名、书名、对话标点的读法；必要时做发音词典或 SSML。
4. **播放体验**：预取下一句、缓存、无卡顿、切句即停、变速不变调。
5. **可用性**：官方 SLA、配额、费用；Edge 是免费但依赖上游服务，历史上旧版本出现过 403，已升级到 7.3.1，仍不能当作 SLA 保证。

### 6.2 推荐梯队

| 方案 | 质量 | 成本/门槛 | 适用 |
|---|---|---|---|
| **Edge TTS（现状）** | 好、清晰自然 | 免费、无需 Key、在线 | MVP 默认；继续使用现有 7.3.1、词时间和缓存 |
| **Azure Speech 官方 Neural / HD** | 好到很好，可 SSML、风格、角色、词边界 | 用户自己的 Azure Key，按字符计费；HD 可用性看区域 | **质量升级首选**；复用现有 Azure 加密配置，增加 `provider: azure` |
| ElevenLabs | 很自然、表现力强 | 较贵；API Key、配额；版权/条款需核对 | 愿意付费、追求真人感 |
| OpenAI TTS / Google Cloud TTS / Amazon Polly | 自然、稳定，各有音色 | API Key、按量计费 | 已有对应 Key 或需要其生态 |
| Kokoro 等本地模型 | 不错，离线、隐私好 | 需模型文件/运行时，包体增大；词时间较弱 | 离线/隐私优先，作为可选下载 |
| 系统 SAPI | 一般、机器音明显 | 离线、零成本 | 只在在线失败时标注兜底，不做主音色 |

**建议**：第一版不要换掉 Edge TTS，先把 EPUB 和逐句学习跑通；同时把 TTS 抽成 provider 接口。若你已有 Azure Key，下一阶段优先加 Azure 官方 TTS（界面显示「Azure 官方语音」，失败按配置回退 Edge，再回退系统语音）。若要「最像真人」，再考虑 ElevenLabs/OpenAI；若要求完全离线，再评估 Kokoro 的模型体积、英文效果和词时间方案。

### 6.3 实现要点

- 主进程定义统一接口：`listVoices(provider)`、`synthesize({ provider, text, accent, voice, rate, style? })`，返回音频字节、MIME、词时间（可选）。
- 扩展 `TtsCache` 键为 `provider + voice + accent + text + rate/format`；继续使用磁盘 MP3／词时间元数据、原子写入、LRU 上限。浏览器端变速仍可走播放速度，避免为每个倍速重复合成。
- 密钥只走 Electron `safeStorage` 加密存储，不写日志、不进入仓库；设置页增加「测试连接」和明确的费用/在线提示。
- 预取：当前句播放后仅预取下一句（必要时下两句），切章取消；不要把整本书自动合成，提供「预生成本章」作为明确操作。
- 文本规范化：显示原文不改；合成前处理数字、缩写、单位、专名；可提供每本书的发音词典。Azure 可用 SSML 设置语速、音高、风格。
- 词高亮：Edge 的 WordBoundary 已有；Azure 用 SDK 词边界事件；ElevenLabs/OpenAI/Kokoro 若没有可靠词时间，不要伪造精确对齐，可先只做整句高亮或后续用对齐模型。
- 更高档但成本更高的方案：用户提供官方有声书/公版 LibriVox 音频，按句做强制对齐，直接使用真人朗读。这是最自然的听感，但版权、音频对齐与交互复杂度都高，放在后续阶段。

### 6.4 安全与版权

- 只对用户明确选择的句子/章节发起在线合成；不把整本书自动上传到第三方。
- 生成的音频缓存只保存在本机，不随导出包分发；尊重书籍与语音服务条款。
- 不支持 DRM EPUB；不破解加密内容。

## 7. 实施阶段与验收

### 阶段 1：可用的书籍逐句学习 MVP

- EPUB 提取 + 章/段/句模型 + 书籍库 + 精读页 + Edge TTS 逐句播放 + 进度恢复 + 当前句 AI 讨论（有界上下文）+ 词典。
- 验收：
  - 至少 3 个 EPUB 夹具：EPUB 2、EPUB 3、带目录/脚注/实体/多段文本；一本长篇 > 500,000 字符仍可导入。
  - 断句夹具覆盖缩写、小数、引号、省略号、中文标点；不能出现整段成一句或明显半句。
  - 实际进程重启后书籍、章节、进度、设置保留；切句停止旧音频，迟到合成不播放。
  - AI 请求只包含当前句及有界上下文，不发送全书；超长章节不会触发 72,000 字符错误。
  - 现有视频/文字材料、收藏、词典、AI 陪练回归通过；`pnpm lint`、相关测试、`pnpm build` 通过。
  - 不升版、不打包、不 push、不创建 Release。

### 阶段 2：语音质量升级

- Azure TTS provider、音色预览、每本书音色记忆、句子预取、发音词典/SSML、词高亮。
- 用真实 Azure Key 在一个隔离 profile 做人工听感与长句/多音词检查；自动化只用夹具，不打印密钥。

### 阶段 3：离线与真人音频

- Kokoro 本地可选下载；官方有声书/公版音频对齐；书籍与进度迁移/备份。

## 8. 待确认

1. 是否按本方案开始做阶段 1（EPUB 逐句精读 MVP）？
2. 语音优先级：**免费 Edge（最快）／Azure 官方（推荐升级）／付费真人感 API／本地离线**，先做哪一个？
