import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'

// Exercise the installed runtime without starting a model or touching chat history.
test('register, execute, reject invalid input and unload with DSH', async () => {
  if (!process.env.DSH_MODULES) throw new Error('Set DSH_MODULES to the DSH node_modules directory.')
  const require = createRequire(join(resolve(process.env.DSH_MODULES),'..','package.json'))
  const load = id => import(pathToFileURL(require.resolve('@deepseek-ai/'+id)))
  const {Context, Service} = await load('cordis')
  const {default: SystemPrompt} = await load('dsh-system-prompt')
  const {default: ToolRuntime} = await load('dsh-tools')
  const plugin = process.env.RIPPLE_ENTRY
    ? await import(pathToFileURL(resolve(process.env.RIPPLE_ENTRY)))
    : await import('../plugin.js')
  const ctx = new Context()
  class SessionDirectory extends Service {
    constructor(context) { super(context,'workingDirectory') }
    get(session) { return session.cwd }
  }
  ctx.plugin(SystemPrompt)
  ctx.plugin(ToolRuntime)
  ctx.plugin(SessionDirectory)
  const fork = ctx.plugin(plugin)
  await new Promise(done=>setImmediate(done))
  assert.deepEqual(ctx.tools.schemas().map(schema=>schema.name),['ripple_review'])
  const agent = {session:{cwd:process.env.RIPPLE_TRIAL || process.cwd()}}
  const execute = args => ctx.tools.execute({
    name:'ripple_review',callId:'trial',arguments:args,agent,signal:new AbortController().signal
  })
  const response = await execute(process.env.RIPPLE_FILE ? {files:[process.env.RIPPLE_FILE]} : {})
  assert.equal(response.isError,false,JSON.stringify(response.content))
  assert.equal(response.content[0].type,'text')
  assert.equal(response.content[0].text,response.value)
  if (process.env.RIPPLE_EXPECT) assert.ok(response.value.includes(process.env.RIPPLE_EXPECT))
  assert.equal((await execute({limit:0})).isError,true)
  assert.equal((await execute({cwd:'..'})).isError,true)
  await fork.dispose()
  assert.equal(ctx.tools.schemas().length,0)
})
