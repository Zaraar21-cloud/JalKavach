import {execFileSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {channel} from './tasks.mjs'

export function run(bin, args, input) {
  const userCli=join(process.env.LOCALAPPDATA||'', 'Programs','GitHub CLI','gh.exe')
  if(bin==='gh' && process.platform==='win32' && process.env.LOCALAPPDATA && existsSync(userCli))bin=userCli
  return execFileSync(bin,args,{encoding:'utf8',input,stdio:['pipe','pipe','inherit'],timeout:30000,windowsHide:true}).trim()
}
export const git=(...args)=>run('git',args)
export function repository(){
  const remote=git('remote','get-url','origin')
  // Clones made before the rename still use the NeeruSignal URL, which GitHub redirects.
  if(!/^(?:https:\/\/github\.com\/|git@github\.com:)zaraar21-cloud\/(?:JalKavach|NeeruSignal)(?:\.git)?$/i.test(remote))
    throw Error('Expected origin to point to Zaraar21-cloud/JalKavach.')
  return 'Zaraar21-cloud/JalKavach'
}
export function gh(...args){
  return JSON.parse(run('gh',args))
}
export function board(repo){
  const issues=gh('issue','list','--repo',repo,'--state','open','--limit','200','--json','number,title,url,assignees')
  const hits=issues.filter(i=>i.number===1 && i.title===channel)
  if(hits.length!==1)throw Error('Expected exactly one open '+channel+' issue. Check GitHub before posting.')
  return {thread:hits[0],issues:issues.filter(i=>/^\[T\d+\]/.test(i.title))}
}
export function report(err){
  console.error('Unable to complete GitHub operation. '+(err.code==='ENOENT'?'Install Git and GitHub CLI and sign in with gh auth login.':err.message.split('\n')[0]))
  process.exitCode=1
}
