import { brotliCompressSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'

const input = resolve(process.argv[2] || 'tmp/ecdict-english-source.csv')
const output = resolve('resources/dictionaries/ecdict-en-zh/english')
const raw = readFileSync(input), lines = raw.toString('utf8').split(/\r?\n/)
function cells(line) {
  const result=[]; let cell='', quoted=false
  for(let i=0;i<line.length;i++) {
    const c=line[i]
    if(c==='"') { if(quoted&&line[i+1]==='"'){cell+='"';i++}else quoted=!quoted }
    else if(c===','&&!quoted){result.push(cell);cell=''}else cell+=c
  }
  result.push(cell);return result
}
const header=cells(lines.shift()), wordAt=header.indexOf('word'), definitionAt=header.indexOf('definition')
if(wordAt<0||definitionAt<0)throw Error('Missing ECDICT columns')
const buckets=new Map();let count=0
for(const line of lines){const values=cells(line),word=values[wordAt]?.trim().toLowerCase(),definition=values[definitionAt]?.trim();if(!word||!/^[a-z][a-z0-9' .-]*$/.test(word)||!definition)continue;const key=word[0];if(!buckets.has(key))buckets.set(key,{});buckets.get(key)[word]=definition;count++}
mkdirSync(output,{recursive:true})
for(const [name,bucket] of buckets)writeFileSync(join(output,name+'.json.br'),brotliCompressSync(Buffer.from(JSON.stringify(bucket))))
writeFileSync(join(output,'manifest.json'),JSON.stringify({source:'ECDICT',url:'https://github.com/skywind3000/ECDICT',inputSha256:createHash('sha256').update(raw).digest('hex'),entryCount:count},null,2))
writeFileSync(join(output,'NOTICE.md'),'English definitions from ECDICT, retained as dictionary reference rather than context-disambiguated Oxford definitions.\nhttps://github.com/skywind3000/ECDICT\nSee ../NOTICE.md and LICENSE.\n')
console.log('Prepared English definitions:',count)
