import { readFileSync } from 'node:fs'
const [id, mode, ...extra] = process.argv.slice(2)
function fail() {
  console.error('Expected list | TASK [brief|STEP] | spec SECTION')
  process.exit(2)
}
if (extra.length) fail()
const spec = id === 'spec'
const file = spec ? 'specs/2026-12-18-jalkavach-v2-design.md' : 'plans/2026-12-18-jalkavach-v2.md'
const doc = readFileSync(new URL('../docs/superpowers/' + file, import.meta.url), 'utf8').replaceAll('\r\n','\n')
const headings = [...doc.matchAll(spec ? /^## (\d+)\. .+$/gm : /^### Task (\d+).*$/gm)]
if (id === 'list' && !mode) {
  console.log(headings.map(h => h[0]).join('\n'))
} else {
  const i = headings.findIndex(h => h[1] === (spec ? mode : id))
  if (i < 0) fail()
  const section = doc.slice(headings[i].index, headings[i+1]?.index).trim()
  const steps = [...section.matchAll(/^- \[[ xX]\] \*\*Step (\d+):.*?\*\*/gm)]
  if (spec || !mode) console.log(section)
  else if (mode === 'brief' && steps.length) {
    console.log(section.slice(0,steps[0].index) + steps.map(s => s[0]).join('\n'))
  } else {
    const j = steps.findIndex(s => s[1] === mode)
    if (j < 0) fail()
    console.log(headings[i][0] + '\n' + section.slice(steps[j].index,steps[j+1]?.index).trim())
  }
}
