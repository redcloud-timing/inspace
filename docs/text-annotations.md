# 原文多选与词句批注

2026-10-22。用户确认不新增精读页面，已有全文阅读继续使用；补齐 AI 对话、悬浮字幕以及其他材料界面的多词和整句选择。

## 使用

- AI 对话正文、视频陪练聊天、解锁后的悬浮字幕、学习中心的历史对话、视频材料的逐句／全文正文都有小“批注”入口。正在生成的消息、录音或相应切换忙碌时不可进入。
- 正常模式保留原先的单词点查。进入批注后，点击词语可多选，再点取消；允许不相邻词，如 `Take … off`。选择按原文顺序排列，不按点击顺序排列。
- 单句显示“选整句”；多句消息显示“第 1 句”等按钮，可选其中一整句，不把一条长回复整体当成一句。边界使用 Intl.Segmenter，仅用于选择，不修改材料分句或音频时间。
- 批注可不填，点击“保存收藏”生成现有单词或表达卡片。普通单词保存为 word，多词或显式整句保存为 expression。保留完整原句、精确消息／材料来源；材料时间仍使用原句所在视频片段，不声称是单词起始时间。
- 选词范围在同一条消息或同一个材料片段内，不跨两条对话拼接。收藏标题最多 500 字、批注最多 2000 字、原句最多 10000 字，过长明确提示缩小范围，不静默截断选中内容。
- 原文、来源或锁定状态改变会撤销当前未保存选择。保存失败保留选择和批注，可重试；保存中禁用重复提交。切换页面不自动保存草稿。
- 收藏结果在卡片库查看；卡片显示“我的批注”，原句按保存词位高亮，支持不连续词。编辑可修改或清空批注。修改标题或原句时清除旧词位，避免错位高亮。原文正文不会因此自动加载全库高亮。
- 原有“收藏单词”“收藏当前句”“记为重点”快捷入口保留。单词卡保持完整展示、下一张即记住，不增加自评或考试步骤。

## 保存和来源

`shared/text-annotation.ts` 定义来源、请求和分词／选择重建规则。渲染层只提交来源 ID、当时原文、选中词位、整句标记及自己的批注。`main/text-annotation.ts` 从可信材料库、活动对话或历史档案解析真实原文，严格核对原文版本，再重建标题、上下文和类型，不接受渲染层自报来源摘要。

主窗口和悬浮窗主框架可调用 `annotation:save`；内嵌网页或子 frame 无权调用。IPC 沿用迁移忙碌保护。未完成／setup 对话、无效来源、过期文本和越界词位均拒绝写入。

同一来源、原文版本、选词和整句方式按规范消息 ID 去重。活动对话的网页消息 ID 和历史记录的稳定消息 ID 归一，避免跨入口重复建卡。重复保存相同批注不会重复追加；补充不同批注合并保留，超长则提示到卡片编辑。不会重置既有复习次数或日期。

卡片增加可选 `annotation` 和 `sourceSelection.words`，选词位置对应 `wordDetails.originalSentence`。旧卡无这些字段仍可读取。个人批注独立于 AI 可更新的 explanation／example；进入现有卡片 AI 陪练时也带上 annotation。

卡片、历史快照、学习迁移 ZIP 和可读卡片 Markdown 保留批注。新版本能导入旧包；旧版本可能拒绝带新字段的迁移包，原有未知字段拒绝规则未放宽。来源删除后卡片的原句和批注仍保留。

## 代码和验证

- 共用 UI：`renderer/AnnotatedText.tsx`、`text-annotation.css`；接入 `PracticeApp`、`TrainerCompanionPanel`、`subtitle-overlay`、`LearningCenter`、`VideoTrainer`。
- 保存：`types.ts` → `main/preload.ts` → `index.ts` 的 `annotation:save` → `main/text-annotation.ts` → `LearningNotebook.captureAnnotation` 的既有持久事务。
- 显示／编辑：`ReviewCard.tsx` 和 `LearningCenter`；迁移复用 `cardSchema` 与 `cardEventSchema`，可读导出在 `learning-transfer.ts`。
- 定向测试：`shared/text-annotation.test.ts`、`main/text-annotation.test.ts`、`renderer/AnnotatedText.test.tsx`、视频／字幕交互回归，以及真实迁移 ZIP 往返测试。
- `tmp/qa-annotation-browser.cjs` 使用生产渲染资源、隔离临时目录和真实 Node 保存服务，通过 Chrome 检查五个入口、选择／批注、跨入口去重、无效请求拒绝、卡片高亮、三个窗口尺寸和存储重开。不会访问真实账号、麦克风或用户 profile。日志 `tmp/qa-annotation-browser.log`；截图 `tmp/annotation-overlay.png`、`tmp/annotation-material.png`。
- `tmp/qa-annotation.cjs`／`qa-annotation-main.cjs` 是实际 Electron IPC 与重启验收入口。开发启动的运行时位置问题修复后，指定 `QA_ELECTRON_EXECUTABLE` 为已校验本地缓存，原生验收通过五种入口、跨入口去重、无效 IPC 拒绝、原句高亮、三种窗口大小及实际进程重启持久化，零 pageerror。日志 `tmp/qa-annotation-native-after-startup.log`；上述截图现为原生验收截图。使用本地网页和音频夹具，不证明真实 ChatGPT 账号行为。启动细节见 `docs/dev-startup.md`。
- 全量 59 个测试文件／382 项通过，严格 TypeScript（含 unused 检查）和生产构建通过。日志：`tmp/qa-annotation-tests.log`、`qa-annotation-types.log`、`qa-annotation-build.log`。以最新日志为准。

真实开发 profile 未用于测试，未重启用户开发实例，未打包、升版或更新安装版。
