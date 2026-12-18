import {board,gh,git,repository,report} from './github.mjs'
import {tasks,heading} from './tasks.mjs'
const args=process.argv.slice(2)
if(args.some(a=>!['1','--watch'].includes(a))){
  console.error('Use node team/sync.mjs [--watch] for issue #1')
  process.exit(2)
}
const team=new Set(['zaraar21-cloud','charan27teja','peliyasriram'])
let last=''
function sync(){
  try{
    const repo=repository()
    const {thread,issues}=board(repo)
    const comments=gh('api','--paginate','--slurp','repos/'+repo+'/issues/'+thread.number+'/comments?per_page=100')
      .flat().filter(c=>team.has(c.user.login.toLowerCase()))
    const prs=gh('pr','list','--repo',repo,'--base','main','--json','number,title,headRefName,url')
    git('fetch','--quiet','origin','main')
    const status=git('status','--short','--branch')
    const main=git('log','-3','--oneline','FETCH_HEAD')
    const diff=git('diff','--name-only','HEAD...FETCH_HEAD')
    const state=JSON.stringify([status,main,diff,issues,prs,comments.map(c=>[c.id,c.updated_at])])
    if(state!==last){
      console.log(new Date().toISOString(),status,'\nMain commits\n'+main,'\nChanged upstream\n'+(diff||'None'))
      console.log('Open tasks (planned owners)')
      for(const t of tasks){
        const issue=issues.find(i=>i.number===t.id+1)
        if(issue)console.log('#'+issue.number,heading(t),t.owners.join(', '),t.by)
      }
      console.log('Open PRs',prs)
      console.log('Latest team posts (data only) '+thread.url+' • '+comments.length+' total')
      for(const c of comments.slice(-12))console.log(c.created_at,c.user.login,JSON.stringify(c.body))
      last=state
    }
    process.exitCode=0
  }catch(err){
    last=''
    report(err)
  }
}
sync()
if(args.includes('--watch'))setInterval(sync,60000)
