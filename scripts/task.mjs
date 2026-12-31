// Offline, read-only. Resolve paths relative to the checkout, never the profile.
import { readFileSync, existsSync } from 'node:fs'
const file = name => new URL('../' + name, import.meta.url)
const lines = name => readFileSync(file(name), 'utf8').split(/\r?\n/)
const modules = {
  视频: ['Video speaking', 'resources/trainer/speech_segments.py src/shared/trainer.ts src/main/trainer-store.ts src/renderer/VideoTrainer.tsx', 'src/shared/trainer.test.ts src/renderer/VideoTrainer.test.tsx'],
  传输: ['Video speaking', 'resources/trainer/engine.py src/main/trainer-service.ts src/renderer/TrainerTaskProgress.tsx', 'src/main/trainer-network.test.ts src/main/trainer-task.test.ts'],
  阅读: ['EPUB sentence', 'src/main/epub.ts src/main/book-store.ts src/renderer/BookReader.tsx src/renderer/useBookAudio.ts', 'src/main/book-store.test.ts src/renderer/BookReader.test.tsx'],
  学习: ['Subtitles, saving', 'src/shared/learning-notebook.ts src/main/learning-notebook.ts src/renderer/LearningCenter.tsx src/renderer/StudyPanel.tsx', 'src/main/learning-notebook.test.ts src/renderer/StudyPanel.test.tsx'],
  对话: ['ChatGPT connection', 'src/shared/practice-options.ts src/main/practice-controller.ts src/main/chatgpt-automation.ts src/main/review-queue.ts', 'src/shared/practice-options.test.ts src/main/practice-controller.test.ts'],
  导航: ['Practice UI', 'src/renderer/PracticeApp.tsx src/main/index.ts src/main/preload.ts', 'src/renderer/PracticeApp.test.tsx'],
  迁移: ['Learning-data portability', 'src/main/learning-transfer.ts src/renderer/LearningTransfer.tsx', 'src/main/learning-transfer.test.ts src/renderer/LearningTransfer.test.tsx'],
  发布: ['Windows distribution', 'agent.md scripts/build-trainer.py package.json', 'src/main/trainer-runtime.test.ts']
}
const map = lines('docs/code-map.md')
const sections = {}
for (const [name, [heading, files, tests]] of Object.entries(modules)) {
  const start = map.findIndex(line => line.startsWith('## ' + heading))
  if (start < 0) throw Error('索引缺少 ' + heading)
  const end = map.findIndex((line, i) => i > start && line.startsWith('## '))
  const summary = map.find(line => line.startsWith('- ' + name + '｜'))
  if (!summary) throw Error('缺少速查行 ' + name)
  sections[name] = summary + ' 详情 ' + (start + 1) + '–' + (end < 0 ? map.length : end)
  for (const path of (files + ' ' + tests).split(' ')) {
    if (!existsSync(file(path))) throw Error('入口失效 ' + path)
  }
}
const rows = lines('docs/tasks.md').filter(line => /^T\d/.test(line)).map(line => line.split('|').map(s => s.trim()))
const ids = new Set()
for (const row of rows) {
  const [id, status, , group] = row
  if (row.length !== 6 || row.some(s => !s) || !/^T\d{2,}$/.test(id) || ids.has(id)
    || !['待做','进行中','受阻','完成'].includes(status)
    || group.split(' ').some(key => !Object.hasOwn(modules, key))) throw Error('检查任务行 ' + row.join(' | '))
  ids.add(id)
}
for (let n = 1; n <= 28; n++) {
  if (!ids.has('T' + String(n).padStart(2, '0'))) throw Error('缺少原始任务 ' + n)
}
const arg = process.argv[2]
if (!arg) {
  for (const row of rows) console.log(row.slice(0, 3).join(' '))
} else if (arg === '--check') {
  console.log(rows.length + ' 项任务，索引、源码与测试路径有效')
} else {
  const id = 'T' + arg.replace(/^t/i, '').padStart(2, '0')
  const row = rows.find(item => item[0] === id)
  if (!row) {
    console.error('未知编号。运行 node scripts/task.mjs 查看目录')
    process.exitCode = 1
  } else {
    const [, status, title, group, scope, next] = row
    console.log(id, status, title, '\n验收', scope, '\n续接或后续', next)
    const tests = []
    for (const key of group.split(' ')) {
      const [, paths, specs] = modules[key]
      console.log('docs/code-map.md', sections[key], '\n', paths)
      tests.push(specs)
    }
    console.log('pnpm exec vitest run', ...tests, '--maxWorkers=2')
    if (/视频|传输/.test(group)) console.log('涉及训练器时另跑 pnpm test:trainer')
    console.log('git log -3 --oneline --grep=' + id)
  }
}
