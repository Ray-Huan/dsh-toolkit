import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, mkdirSync, appendFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, dirname, resolve, basename} from 'node:path'
import {fileURLToPath} from 'node:url'
import {inspect, format, backtest, formatBacktest} from '../ripple.js'

const cli = fileURLToPath(new URL('../cli.js',import.meta.url))
const seed = 'lib/含 空格.js'
const paired = 'test/含 空格.test.js'

function repo(t, init = true) {
  const root = resolve(tmpdir())
  const cwd = mkdtempSync(join(root,'ripple-test-'))
  t.after(()=>{
    if (dirname(cwd) !== root || !basename(cwd).startsWith('ripple-test-')) throw new Error('Unexpected test path')
    rmSync(cwd,{recursive:true,force:true})
  })
  const git = (...args)=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true}).trim()
  const edit = path=>{
    mkdirSync(dirname(join(cwd,path)),{recursive:true})
    appendFileSync(join(cwd,path),'change\n')
  }
  const commit = (...paths)=>{
    paths.forEach(edit)
    git('add','-A')
    git('commit','--quiet','--allow-empty','-m','test')
    return git('rev-parse','HEAD')
  }
  const run = (...args)=>spawnSync(process.execPath,[cli,...args],{cwd,encoding:'utf8',windowsHide:true})
  if (init) {
    git('init','--quiet','-b','main')
    git('config','user.name','Test')
    git('config','user.email','test@example.invalid')
    git('config','commit.gpgSign','false')
    git('config','core.autocrlf','false')
    git('config','core.hooksPath',join(cwd,'.git','disabled-test-hooks'))
  }
  return {cwd,git,edit,commit,run}
}

test('unborn branch, clean tree, untracked files, no history',async t=>{
  const {cwd,commit,edit} = repo(t)
  assert.equal((await inspect({cwd})).status,'unborn')
  commit(seed,paired)
  edit('untracked.md')
  assert.equal((await inspect({cwd})).status,'clean')
  edit(seed)
  const r = await inspect({cwd})
  assert.equal(r.status,'insufficient')
  assert.equal(r.examined,0)
  assert.match(format(r),/没有足够/)
})

test('matches independently recorded commits, handles nested cwd, preserves index and content',async t=>{
  const {cwd,commit,edit,run} = repo(t)
  commit('README')
  const a=commit(seed,paired)
  const b=commit(seed,paired)
  commit(seed)
  commit()
  edit(seed)
  const index = readFileSync(join(cwd,'.git','index'))
  const before = readFileSync(join(cwd,seed))
  const report = await inspect({cwd})
  assert.deepEqual(report.matches,[{path:paired,reasons:[{seed,count:2,total:3,commits:[b,a]}]}])
  assert.equal(report.examined,4)
  assert.equal(report.used,3)
  assert.deepEqual(await inspect({cwd:join(cwd,'lib')}),report)
  const whatIf = await inspect({cwd:join(cwd,'lib'),files:['含 空格.js']})
  assert.deepEqual(whatIf.matches,report.matches)
  const json = run('--json')
  assert.equal(json.status,0,json.stderr)
  assert.deepEqual(JSON.parse(json.stdout),report)
  assert.deepEqual(readFileSync(join(cwd,'.git','index')),index)
  assert.deepEqual(readFileSync(join(cwd,seed)),before)
})

test('staged mode distinguishes already changed files from unstaged companions',async t=>{
  const {cwd,commit,edit,git} = repo(t)
  commit('README')
  commit(seed,paired)
  commit(seed,paired)
  edit(seed)
  git('add','--',seed)
  edit(paired)
  assert.equal((await inspect({cwd})).matches.length,0)
  const staged=await inspect({cwd,staged:true})
  assert.deepEqual(staged.seeds,[seed])
  assert.equal(staged.matches[0].path,paired)
  git('add','--',paired)
  assert.equal((await inspect({cwd,staged:true})).matches.length,0)
})

test('ignores deleted candidates and bulk commits, handles empty commits and hash-like names',async t=>{
  const {cwd,commit,git} = repo(t)
  const hashName = 'a'.repeat(40)
  commit('README')
  commit('0',hashName,seed,paired)
  commit()
  commit('0',hashName,seed,paired)
  commit(seed,...Array.from({length:30},(_,i)=>'bulk/'+i))
  git('rm','--quiet','--',paired)
  commit()
  const r=await inspect({cwd,files:[seed]})
  assert.equal(r.skippedLarge,1)
  assert.deepEqual(r.matches.map(m=>m.path),['0',hashName])
  assert.equal(r.matches[0].reasons[0].total,2)
  assert.equal((await inspect({cwd,files:[seed],minimum:3})).matches.length,0)
  assert.equal((await inspect({cwd,files:[seed],history:1})).matches.length,0)
})

test('discounts unrelated churn and reports multiple supporting files',async t=>{
  const {cwd,commit} = repo(t)
  commit('README')
  for(let i=0;i<2;i++) commit(seed,paired,'z-specific','a-frequent')
  for(let i=0;i<3;i++) commit('a-frequent')
  const r=await inspect({cwd,files:[seed,paired]})
  assert.deepEqual(r.matches.map(x=>x.path),['z-specific','a-frequent'])
  assert.equal(r.matches[0].reasons.length,2)
  assert.equal((await inspect({cwd,files:[seed],limit:1})).matches.length,1)
})

test('rejects unsafe or invalid requests, propagates cancellation and Git errors',async t=>{
  const {cwd,commit,run}=repo(t)
  commit('README')
  for (const args of [
    {files:['../outside']},{files:[cwd]},{files:['missing']},
    {files:['README'],staged:true},{history:0},{limit:31},{minimum:1}
  ]) await assert.rejects(inspect({cwd,...args}))
  await assert.rejects(inspect({cwd,signal:AbortSignal.abort()}),{name:'AbortError'})
  for (const arg of [['--nope'],['--limit','x'],['--file'],['--backtest','1','--staged']]) {
    const r=run(...arg)
    assert.equal(r.status,1)
    assert.equal(r.stdout,'')
    assert.match(r.stderr,/Ripple/)
  }
  const outside=repo(t,false)
  assert.equal(outside.run('--help').status,0)
  await assert.rejects(inspect({cwd:outside.cwd}),/working tree/)
})

test('backtest freezes its history and inventory before the holdout',async t=>{
  const {cwd,commit,run}=repo(t)
  commit('README')
  commit('a','b')
  const cutoff=commit('a','b')
  commit('a','b','new')
  commit('a','new')
  commit('a','new')
  const r=await backtest({cwd,depth:3})
  assert.equal(r.cutoff,cutoff)
  assert.deepEqual([r.training,r.holdout,r.queries,r.answered,r.eligible,r.hits,r.proposed,r.correct],
    [2,3,4,4,2,2,4,2])
  assert.match(formatBacktest(r),/50.0%/)
  assert.deepEqual(JSON.parse(run('--backtest','3','--json').stdout),r)
  await assert.rejects(backtest({cwd,depth:8}),/Not enough/)
})

test('filters terminal control sequences in human-readable paths',()=>{
  const output=format({status:'matches',seeds:['a'],examined:2,used:2,skippedLarge:0,
    matches:[{path:'a\n\x1b[31m\u202e',reasons:[{seed:'a',count:2,total:2,commits:['abc']}]}]})
  assert.doesNotMatch(output,/[\x1b\u202e]/)
  assert.match(output,/\\n/)
})

test('limits output to three by default and excludes weak coincidences',async t=>{
  const {cwd,commit}=repo(t)
  commit('README')
  for(let i=0;i<2;i++) commit('lib','a','b','c','d','weak')
  for(let i=0;i<7;i++) commit('lib','a','b','c','d')
  const q={cwd,files:['lib']}
  const r=await inspect(q)
  assert.deepEqual(r.matches.map(x=>x.path),['a','b','c'])
  assert.deepEqual((await inspect({...q,limit:30})).matches.map(x=>x.path),['a','b','c','d'])
  await assert.rejects(inspect({...q,files:Array(101).fill('lib')}),/100/)
})

test('identifies stage-only modifications after an unstaged restoration',async t=>{
  const {cwd,commit,edit,git}=repo(t)
  commit('README')
  commit('a','b')
  commit('a','b')
  edit('a')
  git('add','a')
  git('restore','--source=HEAD','--worktree','a')
  assert.equal((await inspect({cwd})).status,'clean')
  assert.equal((await inspect({cwd,staged:true})).matches[0].path,'b')
})
