#!/usr/bin/env node
import { inspect, format, backtest, formatBacktest } from './ripple.js'

const help = `Ripple · 提交前检查常一起修改的文件

  ripple [--staged | --file PATH ...] [--json]
  ripple --file src/client.ts --file src/server.ts --limit 5

  无参数          检查相对 HEAD 的已跟踪文件变更
  --staged        仅以暂存区为准
  --file PATH     预演修改，可重复指定相对路径
  --history N     查看最近 1–5000 次单父提交，默认 500
  --minimum N     至少一起修改 2–100 次，默认 2
  --limit N       最多返回 1–30 个文件，默认 3
  --backtest N    用最近 1–200 步主线历史检验更早的共改记录
  --json          输出可供脚本读取的结果
  --help          显示此帮助`

const options = {files:[]}
let json = false
try {
  const args = process.argv.slice(2)
  while (args.length) {
    const arg = args.shift()
    if (arg === '--help' || arg === '-h') {
      console.log(help)
      process.exit(0)
    }
    if (arg === '--json') json = true
    else if (arg === '--staged') options.staged = true
    else if (arg === '--file') {
      if (!args.length) throw new Error('Missing file path after --file.')
      options.files.push(args.shift())
    } else if (['--history','--minimum','--limit','--backtest'].includes(arg)) {
      const value = args.shift()
      if (!value || !/^\d+$/.test(value)) throw new Error(`Expected an integer after ${arg}.`)
      options[arg.slice(2)] = Number(value)
    } else throw new Error(`Unknown option ${JSON.stringify(arg)}. Try --help.`)
  }
  const testing = options.backtest !== undefined
  if (testing && (options.staged || options.files.length)) throw new Error('Use --backtest without --staged or --file.')
  const report = testing ? await backtest({...options,depth:options.backtest}) : await inspect(options)
  console.log(json ? JSON.stringify(report,null,2) : testing ? formatBacktest(report) : format(report))
} catch (error) {
  console.error('Ripple: ' + error.message)
  process.exitCode = 1
}
