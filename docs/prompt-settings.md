# 提示词设置与发送步骤

2026-10-25 更新视频连续语音切句。入口：设置 → 提示词设置。保留默认折叠、逐项编辑、自动保存、恢复此项默认和编辑框缩放。离开设置页先完成保存。

同日新增“设置 → 复习选卡”独立区：本地／DeepSeek／ChatGPT 选卡方式、独立可编辑选卡要求、只读输出契约和完整请求预览。两种 AI 共用业务提示与结果校验，DeepSeek 仅用于选卡，聊天仍走 ChatGPT。该区显式保存，不与下方 40 项陪练／复盘模板混淆；模型和密钥只用于选卡，密钥不进入预览。详见 `study-selector.md`。

## 在哪里查看和编辑

| 分页 | 内容 | 生效步骤 |
| --- | --- | --- |
| 基础 | AI 对话通用提示词（独立于模板覆盖） | 下一次 AI 对话或重点卡片开场 |
| 进阶 | 3 项场景、13 项陪练选择 | 下一次 AI 对话或重点卡片开场，只使用当次选择 |
| 视频陪练 | 10 项角色、模式、开场、接续及资料说明 | 角色／通用／模式／资料在开场；接续与接话在自动切句或手动同步时 |
| 重点卡片 | 6 项练习要求、3 项卡片复盘要求 | 卡片练习开场／结束或重新生成卡片复盘 |
| 高级 | 5 项普通复盘要求、只读结果协议、只读旧入口兼容模板 | 结束或重新生成复盘；备用模板当前界面不调用 |
| 完整流程 | 六种发送步骤的完整提示词预览 | 只预览，不发消息、不开始会话、不改变首页选择 |

共 40 项可编辑模板，加 1 项独立通用提示词。每项至多 8,000 字符，缺失或空白使用对应默认，单项恢复不影响其他自定义。已有设置迁移、登录、字幕与学习数据保持兼容。

## 实际组合顺序

1. AI 对话开场：通用 → 当次场景 → 五项当次陪练选择 → 自填主题或材料（仅 custom）。
2. 视频开场：`video.start` → `video.general` → 入口 `video.blind/listen/shadow/flow` → `video.opening` → `video.materialRules` → 只读定位规则 → 编号全文 JSON。所有模式一次发送全文，不再按段发送；组合超过 72,000 字符在创建聊天前明确拒绝。
3. 自动切句／聊当前句：固定句号提示 → `video.context` → `video.followup`，相同文字去重。接续中的 `{{sentence}}` 替换为当前句号。保留原聊天／原语音及固定模式，不重新发送原文、角色或通用要求。只对这两项重新读取当前保存值；开场要求修改在下一次开启聊天生效。整篇陪练不逐句同步。
4. 重点卡片开场：AI 对话整套 → `cards.general` → `cards.pacing` → `cards.hints` → `cards.practice` → `cards.finish` → `cards.materialRules` → 卡片资料 JSON。卡片要求在默认内容中说明优先于普通场景。时间模板中的 `{{minutes}}`、`{{theme}}` 仅替换一次，不再次解释插入内容中的占位符。
5. 普通／视频复盘：`review.general` → `review.scopeLight/scopeNormal` → `review.sentences` → `review.assessment` → 只读结果格式 → 收藏单词与句子 → 清理后的实际对话 → 网页请求标记及外层格式。视频默认 light，普通练习按纠错选择。
6. 卡片复盘：在上述复盘的收藏资料之后加入只读卡片结果格式 → `review.cardsScope` → `review.cardsObservation` → `review.cardsEvidence` → 本次卡片快照与编号对话 → 编号引用规则 → 请求标记。用编号对话替代重复的全文档案。

暂停语音和播放原声不发送消息。已开启的句子陪练中，下一句、上一句、下拉或键盘跳句先保存进度，再自动发送进度消息；切句期间阻止重复操作。原语音不退出重开，原本暂停仍保持暂停。右侧及悬浮窗继续语音会检查最终位置，未改变或已确认则不重发。自动进度仍标记 isSetup，不计入学习者发言／复盘；真实对话与字幕历史连续。视频导入、听写、本地识别、Azure 评测和本地查词不使用 ChatGPT 提示词。

## 预览与生效

视频预览可选择真实材料、句序和固定模式，复用实际组合器展示开场全文或短进度消息；移除旧的“上次提供材料位置”和分段预览。若聚焦未改变，实际运行不发送。卡片预览可选真实卡片、时间、主题和真实偏好；预览展示一张卡片，真实请求可选至多六张。无资料时明确使用示例，不写入材料／卡片库。复盘预览使用示例对话及请求 ID，真实发送替换为实际记录和随机 ID。

预览和发送共用 `buildPracticeStartPrompt`、`companionMaterial`、`buildReviewPrompt`、`reviewRequestPrompt`，不另行拼接展示文案。普通／卡片开场总长至多 80,000 字符，视频至多 72,000，复盘业务内容至多 90,000，超出明确报错，不截断。

已发送的提示词不会因设置修改在网页中重写；下一次对应步骤才使用新值。切句只读取接续／接话覆盖，通用／模式／资料要求在下一次开场读取。复盘在新建／重试时读取最新设置。离开设置先刷新待保存内容，避免 350ms 防抖导致使用旧值。

## 代码与验证

- 2026-10-25：全量 63 文件／403 项、严格 TypeScript、生产构建通过。当前原生入口 `tmp/qa-companion-continuous.cjs` 检查一次全文、切句短进度、同聊天／同语音及静音恢复、字幕和归档，日志 `tmp/qa-continuous-electron.log`；旧分段／手动补句脚本需适配后再复用。

- 2026-10-20：54 文件／346 项全量测试、严格类型和生产构建通过。新增全文／分段／段内聚焦测试；`tmp/qa-companion-context.cjs` 验证真实恢复路径及失败重试；原 `qa-all-prompts.cjs` 再次逐字比对视频开场与段内更新的预览／实际发送，卡片、复盘、自定义与隔离进程重启亦通过。日志 `tmp/qa-companion-context-prompts.log`。未向真实账号发送测试内容。
- 默认与设置契约：`shared/prompt-templates.ts`、`practice-options.ts`，通过既有 preferences IPC 和 `AppSettingsStore` 保存，学习迁移包沿用原设置字段。
- 开场：`shared/practice-start-prompt.ts`，卡片细节在 `learning-notebook.ts`；`main/index.ts` 的实际入口调用同一组合器。
- 视频：`shared/trainer-companion.ts`，`main/TrainerCompanion` 的 `promptOverrides` 回调；材料仍只由主进程可信库提供。
- 复盘：`shared/review-prompt.ts` 汇总可编辑要求和只读输出协议；`main/learning-service.ts` 清理、校验及保存，`main/web-review.ts` 使用同一请求包装器。
- 设置 UI：`renderer/PromptSettings.tsx`、`PromptFlowPreview.tsx`；旧备用模板在 `shared/legacy-practice-prompt.ts`，语义与旧实现相同，只读展示。
- 48 文件／314 项测试、严格 TypeScript 和构建通过。`PromptSettings.test.tsx` 检查所有键均有编辑入口、模板修改进入预览且预览不发送；`prompt-flows.test.ts`、`trainer-companion.test.ts`、`app-settings.test.ts` 和 `PracticeApp.test.tsx` 覆盖真实组合、更新时重新读取、持久化及离开设置时保存。
- `tmp/qa-all-prompts.cjs` 用隔离数据和实际主进程／preload／构建页面，逐字比对视频开场、同聊天更新、卡片开场的预览与网页收到内容；检查普通／卡片复盘自定义生效、语音恢复不重发、真实进程重启保留设置。网页和复盘响应是本地夹具，不向用户账号发送测试内容。结果：`tmp/qa-all-prompts-electron-final.log`；截图 `tmp/all-prompts-flow-preview.png`。原三级设置行为在 `tmp/qa-prompt-settings.cjs` 中继续通过，窗口 1020×740 无横向溢出。
