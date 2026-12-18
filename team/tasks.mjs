import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
export const tasks = JSON.parse(readFileSync(new URL('tasks.json', import.meta.url))).map(([owners,by,needs,title,done],i)=>({id:i+1,owners:owners.split(', '),by,needs,title,done}))
export const heading=t=>'[T'+t.id+'] '+t.title
export const channel='NeeruSignal team updates'
export function describe(t){
  return ['**Owners** '+t.owners.join(', ')+' · **Target** '+t.by+(t.by==='Stretch'?'':' IST'),
    '**Integration dependencies** '+(t.needs.map(n=>'T'+n).join(', ')||'None')+'. Start independent work in parallel.',
    '**Acceptance** '+t.done,
    'Read `AGENTS.md` and `START-HERE.md`. Run `node team/read.mjs '+t.id+' brief` for interfaces and `node team/read.mjs '+t.id+'` for details.',
    'Post cross-team dependencies in **'+channel+'**. Link PRs here. Close shared tasks only after all owners finish their parts.'].join('\n\n')
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
 const selector=process.argv[2]?.toLowerCase()
 const list=tasks.filter(t=>!selector||t.owners.some(p=>p.toLowerCase()===selector)||'t'+t.id===selector)
 if(!list.length){console.error('Use Zaraar, Teja, Sriram or T1 through T13.');process.exitCode=2}
 for(const t of list)console.log(heading(t)+'\n'+describe(t)+'\n')
}
