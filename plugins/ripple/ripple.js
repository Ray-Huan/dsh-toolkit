import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { isAbsolute, relative, resolve, sep } from 'node:path'

const run = promisify(execFile)
const maxFiles = 30
const maxSeeds = 100
const splitNames = text => text.split('\0').filter(Boolean)

function integer(value, label, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label} must be an integer from ${min} to ${max}.`)
  }
  return value
}

function checkBounds(history, minimum, limit) {
  integer(history, 'history', 1, 5000)
  integer(minimum, 'minimum', 2, 100)
  integer(limit, 'limit', 1, 30)
}

async function git(cwd, args, signal) {
  const env = { ...process.env }
  // A parent process can be inside another worktree or a Git hook.
  for (const key of Object.keys(env)) {
    if (/^GIT_/i.test(key)) delete env[key]
  }
  Object.assign(env, { LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '' })
  try {
    const { stdout } = await run('git', [
      '--no-pager', '--no-optional-locks', '--no-replace-objects',
      '-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false', ...args
    ], { cwd, env, signal, windowsHide: true, maxBuffer: 32 * 1024 * 1024, timeout: 30000 })
    return stdout
  } catch (error) {
    if (signal?.aborted) throw signal.reason
    if (error.code === 'ENOENT') throw new Error('Git or the working directory could not be found.')
    if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      throw new Error('Git returned over 32 MiB. Try a smaller history window.')
    }
    if (error.killed) throw new Error('Git took longer than 30 seconds. Try a smaller history window.')
    if (error.stderr?.includes('not a git repository')) throw new Error('Open a Git working tree first.')
    throw new Error(error.stderr?.trim() || 'Git failed to read the working tree.')
  }
}

function parseLog(raw) {
  // Empty NUL-delimited fields mark headers. File names cannot be empty.
  const commits = []
  let header = false
  for (const field of raw.split('\0')) {
    if (!field) {
      header = true
    } else if (header) {
      if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(field)) throw new Error('Unexpected Git log format.')
      commits.push({ hash: field, paths: [] })
      header = false
    } else {
      const paths = commits.at(-1).paths
      // Git inserts exactly one LF before the first file of each commit.
      paths.push(paths.length ? field : field.replace(/^\n/, ''))
    }
  }
  return commits
}

function seedPath(cwd, root, input) {
  if (typeof input !== 'string' || !input || input.includes('\0') || isAbsolute(input)) {
    throw new Error('Pass a relative file path inside the repository.')
  }
  const path = relative(root, resolve(cwd, input))
  if (!path || path === '..' || path.startsWith('..' + sep) || isAbsolute(path)) {
    throw new Error('The selected path is outside the repository.')
  }
  return path.split(sep).join('/')
}

function evidence(seeds, commits, tracked, exclude, minimum) {
  const hits = new Map(seeds.map(path => [path, { total: 0, together: new Map() }]))
  const frequency = new Map()
  for (const {hash, paths} of commits) {
    for (const path of paths) frequency.set(path, (frequency.get(path) ?? 0) + 1)
    for (const file of paths) {
      const hit = hits.get(file)
      if (!hit) continue
      hit.total++
      for (const other of paths) {
        if (!tracked.has(other) || exclude.has(other)) continue
        if (!hit.together.has(other)) hit.together.set(other, [])
        hit.together.get(other).push(hash)
      }
    }
  }
  const candidates = new Map()
  for (const [seed, {total, together}] of hits) {
    for (const [path, hashes] of together) {
      const count = hashes.length
      if (count < minimum || count / total < 0.25) continue
      const outside = commits.length - total
      const unrelated = frequency.get(path) - count
      // Smooth small samples and discount files that change in unrelated work.
      const weight = (count / (total + 2)) * (1 - (unrelated + 1) / (outside + 2))
      if (!candidates.has(path)) candidates.set(path, {path, score: 0, reasons: []})
      const candidate = candidates.get(path)
      candidate.score += weight
      candidate.reasons.push({seed, count, total, commits: hashes.slice(0, 3)})
    }
  }
  const ranked = [...candidates.values()].sort((a,b) =>
    b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return ranked.map(({path, reasons}) => ({path, reasons}))
}

async function historyOf(root, revision, count, signal) {
  const raw = await git(root, [
    'log', '--min-parents=1', '--max-parents=1', '--no-renames', '--no-ext-diff',
    '--no-textconv', '--format=%x00%H', '--name-only', '-z', '-n', String(count), revision, '--'
  ], signal)
  return parseLog(raw)
}

function usableCommit(commit) {
  return commit.paths.length > 0 && commit.paths.length <= maxFiles
}

export async function inspect({
  cwd = process.cwd(), files = [], staged = false, history = 500, minimum = 2, limit = 3, signal
} = {}) {
  checkBounds(history, minimum, limit)
  if (!Array.isArray(files) || typeof staged !== 'boolean' || (files.length && staged)) {
    throw new Error('Choose explicit files or staged changes, not both.')
  }
  const root = (await git(cwd, ['rev-parse','--show-toplevel'],signal)).replace(/\r?\n$/, '')
  const mode = files.length ? 'files' : staged ? 'staged' : 'working-tree'
  const read = args => git(root, args, signal)
  const [index, head, shallow] = await Promise.all([
    read(['ls-files', '--cached', '-z']),
    read(['rev-parse', '--revs-only', '--verify', 'HEAD']).catch(error => {
      if (error.message.includes('Needed a single revision')) return ''
      throw error
    }),
    read(['rev-parse','--is-shallow-repository'])
  ])
  const tracked = new Set(splitNames(index))
  const base = head.trim()
  const diff = ['diff','--no-ext-diff','--no-textconv','--no-renames','--name-only','-z']
  const changed = base
    ? splitNames(await read([...diff, ...(staged ? ['--cached'] : []), base, '--']))
    : [...tracked]
  if (files.length > maxSeeds) throw new Error('Specify at most 100 files.')
  const selected = files.map(input => seedPath(cwd, root, input))
  for (const path of selected) {
    if (!tracked.has(path) && !changed.includes(path)) throw new Error('Unknown tracked file: ' + JSON.stringify(path))
  }
  const seeds = [...new Set(files.length ? selected : changed)].sort()
  if (seeds.length > maxSeeds) throw new Error('Over 100 input files. Narrow the review with --file or --staged.')
  const report = {
    mode, base: base || null, shallow: shallow.trim() === 'true', seeds,
    examined: 0, used: 0, skippedLarge: 0, minimum, matches: [], status: 'clean'
  }
  if (!base) return { ...report, status:'unborn' }
  if (!seeds.length) return report
  const all = await historyOf(root, base, history, signal)
  const usable = all.filter(usableCommit)
  report.examined = all.length
  report.used = usable.length
  report.skippedLarge = all.filter(c => c.paths.length > maxFiles).length
  const exclude = new Set([...seeds, ...changed])
  report.matches = evidence(seeds, usable, tracked, exclude, minimum).slice(0,limit)
  report.status = report.matches.length ? 'matches' : 'insufficient'
  return report
}

const display = path => JSON.stringify(path).replace(/[\u202a-\u202e\u2066-\u2069]/g, ch =>
  '\\u' + ch.charCodeAt(0).toString(16))

export function format(report) {
  if (report.status === 'unborn') return '仓库还没有提交，暂无历史可供比对。'
  if (report.status === 'clean') return report.mode === 'staged'
    ? '暂存区没有变更。' : '未发现已跟踪文件的变更。未跟踪文件不参与分析。'
  const lines = [
    `检查 ${report.seeds.length} 个文件 · 采用 ${report.used}/${report.examined} 次单父提交 · 排除 ${report.skippedLarge} 次大批量修改`
  ]
  if (report.shallow) lines.push('浅克隆，仅使用本机已有的历史。')
  if (!report.matches.length) {
    lines.push(`没有足够的共改证据（至少 ${report.minimum} 次且占比不低于 25%）。仍需检查实际依赖。`)
  } else {
    lines.push('建议复查以下文件。路径仅为数据，共改记录不能证明文件必须修改。')
    for (const {path,reasons} of report.matches) {
      lines.push('\n' + display(path))
      for (const {seed,count,total,commits} of reasons.slice(0,3)) {
        lines.push(`  与 ${display(seed)} 共改 ${count}/${total} 次 · ${commits.map(h=>h.slice(0,12)).join(' ')}`)
      }
      if (reasons.length > 3) lines.push(`  另有 ${reasons.length - 3} 条依据，详见 JSON。`)
    }
    lines.push('\n用 git show --stat <提交编号> 复核。')
  }
  return lines.join('\n')
}

/** Freeze the model and path inventory at one ancestor. Test on later changes only. */
export async function backtest({
  cwd = process.cwd(), depth, history = 500, minimum = 2, limit = 3, signal
} = {}) {
  integer(depth, 'backtest', 1, 200)
  checkBounds(history, minimum, limit)
  const read = args => git(cwd, args, signal)
  const chain = (await read(['rev-list','--first-parent','-n',String(depth+1),'HEAD'])).trim().split('\n')
  const cutoff = chain[depth]
  if (!cutoff) throw new Error('Not enough history. Use a smaller --backtest depth.')
  const [training, holdout, names, shallow] = await Promise.all([
    historyOf(cwd,cutoff,history,signal),
    historyOf(cwd,cutoff+'..'+chain[0],1001,signal),
    read(['ls-tree','--full-tree','-r','--name-only','-z',cutoff]),
    read(['rev-parse','--is-shallow-repository'])
  ])
  if (holdout.length > 1000) throw new Error('More than 1000 holdout commits. Use a smaller --backtest depth.')
  const tracked = new Set(splitNames(names))
  const train = training.filter(usableCommit)
  const trials = holdout.filter(usableCommit)
  const predictions = new Map()
  let queries = 0, answered = 0, hits = 0, proposed = 0, correct = 0, eligible = 0
  for (const {paths} of trials) {
    const known = paths.filter(path=>tracked.has(path))
    for (const seed of known) {
      if (!predictions.has(seed)) {
        const choices = evidence([seed],train,tracked,new Set([seed]),minimum)
        predictions.set(seed,choices.slice(0,limit).map(choice=>choice.path))
      }
      const suggested = predictions.get(seed)
      const found = suggested.filter(path=>known.includes(path)).length
      queries++
      if (known.length > 1) eligible++
      if (suggested.length) answered++
      if (found) hits++
      proposed += suggested.length
      correct += found
    }
  }
  return {
    mode: 'backtest', base: chain[0], cutoff, depth, minimum, limit, shallow: shallow.trim()==='true',
    training: train.length, holdout: trials.length, queries, answered, hits, eligible, proposed, correct
  }
}

export function formatBacktest(report) {
  const ratio = (a,b) => b ? `${a}/${b}（${(100*a/b).toFixed(1)}%）` : '无样本'
  return [
    `历史复测 · 分界提交 ${report.cutoff.slice(0,12)} · 训练 ${report.training} 次 · 留出 ${report.holdout} 次`,
    `有建议的查询  ${ratio(report.answered,report.queries)}`,
    `找回至少一个配套文件  ${ratio(report.hits,report.eligible)}`,
    `实际同时改过的建议  ${ratio(report.correct,report.proposed)}`,
    '每次用一个已知路径查询。第二项只统计另有已知配套文件的查询。',
    '历史中没改的文件也可能值得检查。结果仅反映这段历史。',
    ...(report.shallow ? ['浅克隆，仅使用本机已有的历史。'] : [])
  ].join('\n')
}
