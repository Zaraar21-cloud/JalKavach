import {readFileSync} from 'node:fs'
import {repository,board,run,report} from './github.mjs'
const body=readFileSync(0,'utf8').trim()
if(!/^(START|READY|BLOCKED|DECISION|ACK|MERGED)\s*\|/.test(body)||body.length>1500||/GEMINI_API_KEY\s*=|gh[pousr]_|github_pat_|AIza[\w-]{30}/i.test(body)){
  console.error('Check team/issue.md. Use one short handoff without credentials.')
  process.exit(2)
}
if(!process.argv[2])console.log('Draft only. Use --send to publish after authorization.\n'+body)
else if(process.argv.length===3 && process.argv[2]==='--send'){
  try {
    const repo=repository()
    const {thread}=board(repo)
    console.log(run('gh',['issue','comment',String(thread.number),'--repo',repo,'--body-file','-'],body))
  }catch(err){report(err)}
}else process.exitCode=2
