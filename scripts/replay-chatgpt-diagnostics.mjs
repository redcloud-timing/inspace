#!/usr/bin/env node
// Replay sanitized ChatGPT DOM snapshots through the same message parser used by the app.
// Usage: node scripts/replay-chatgpt-diagnostics.mjs [snapshot.html|fixture-directory ...]
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { readChatGPTMessages } from '../src/main/chatgpt-page-dom.ts'
import { diagnoseChatGPTDocument } from '../src/main/chatgpt-diagnostic-probe.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const targets = args.length ? args : [join(root, 'tests', 'chatgpt-diagnostics')]
const snapshots = targets.flatMap(path => {
  const absolute = resolve(path)
  if (statSync(absolute).isDirectory()) return readdirSync(absolute).filter(name => name.endsWith('.html')).sort().map(name => join(absolute, name))
  return [absolute]
})
let failed = 0
for (const file of snapshots) {
  const dom = new JSDOM(readFileSync(file, 'utf8'), { url: 'https://chatgpt.com/' })
  const snapshot = diagnoseChatGPTDocument(dom.window.document, readChatGPTMessages)
  const expectationPath = file.replace(/\.html$/, '.expect.json')
  let mismatches = []
  try {
    const expected = JSON.parse(readFileSync(expectationPath, 'utf8'))
    for (const [key, value] of Object.entries(expected)) {
      if (JSON.stringify(snapshot[key]) !== JSON.stringify(value)) mismatches.push(`${key}: expected ${JSON.stringify(value)}, got ${JSON.stringify(snapshot[key])}`)
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  if (mismatches.length) {
    failed++
    process.stderr.write(`FAIL ${file}\n  ${mismatches.join('\n  ')}\n`)
  } else {
    process.stdout.write(`PASS ${file}\n${JSON.stringify({ messages: snapshot.messages.map(m => ({ role: m.speaker, text: m.text })), controls: snapshot.controls, warnings: snapshot.warnings })}\n`)
  }
}
if (!snapshots.length) { process.stderr.write('No HTML snapshots found.\n'); process.exitCode = 1 }
else if (failed) { process.stderr.write(`${failed}/${snapshots.length} snapshot(s) failed.\n`); process.exitCode = 1 }
else { process.stdout.write(`${snapshots.length} snapshot(s) passed.\n`) }
