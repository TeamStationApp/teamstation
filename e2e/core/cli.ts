import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { PNG } from 'pngjs'

import { migrations } from '../../src/migrate/migrations'
import {
  attachStack,
  baselineFile,
  forgetStack,
  listStacks,
  readStack,
  type StackEntry,
  stackHandleFor,
  STACKS,
  writeStackEntry
} from './attach'
import {
  addToCorpus,
  type CorpusItem,
  logItem,
  readCorpus,
  scoreJudge,
  screenItems
} from './corpus'
import { mergeCoverage } from './coverage'
import { detectFault } from './detect'
import {
  requireDropletHandle,
  seedOnStack,
  withOpenStack
} from './dropletStack'
import { makeDump } from './dumps'
import { requireStore } from './goldens'
import { normalizedNeeds } from './harness'
import {
  Budget,
  createMessage,
  HAIKU,
  haikuJudge,
  type JudgeInput,
  readJudgeBar,
  writeJudgeBar
} from './judge'
import { type DetectRow, ledgerPath, readLedger } from './ledger'
import { readLegacy } from './legacy'
import { type MachineRemote, machineRemote } from './machine'
import { connectDaemon } from './maestro'
import {
  buildManifest,
  loadSpec,
  readManifest,
  ROOT,
  writeManifest
} from './manifest'
import { computeFreeze, FREEZE_FILE, renderFreeze } from './modules'
import { prepareApp, prepareAppOnHub, preparesOnHub } from './prepare'
import { BlockedError, HarnessError } from './result'
import { runScenario } from './run'
import { buildScorecard } from './scorecard'
import { selectScenarios } from './select'
import { loadSettings, type LocalSettings, readSecret } from './settings'
import type { StackHandle } from './spec'
import { trackedFiles, validate } from './validate'
import { openWebSession } from './web'

/** `--retries`: a whole number, 0 or more. */
function retryCount(value: string): number {
  if (!/^\d+$/.test(value)) {
    throw new Error(`--retries wants a whole number, 0 or more, not ${value}`)
  }
  return Number(value)
}

/**
 * Runs the stack provider (`stackProvider` in the local settings) with
 * `args`, passing its progress through to stderr, and answers what it
 * printed. A provider that fails is a harness error carrying its last words.
 */
export async function runProvider(
  settings: LocalSettings,
  args: string[],
  spawnFn: typeof spawn = spawn
): Promise<string[]> {
  const command = settings.stackProvider?.command
  if (command == null || command.length === 0) {
    throw new BlockedError(
      'no stack provider: set stackProvider.command in the local settings'
    )
  }
  const child = spawnFn(command[0], [...command.slice(1), ...args], {
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let out = ''
  let err = ''
  child.stdout?.on('data', (bytes: Buffer) => {
    out += String(bytes)
    process.stderr.write(bytes)
  })
  child.stderr?.on('data', (bytes: Buffer) => {
    err += String(bytes)
    process.stderr.write(bytes)
  })
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  const lines = out.split('\n').filter(Boolean)
  if (code !== 0) {
    throw new HarnessError(
      `the stack provider failed (${args[0]}): ${[...lines, ...err.split('\n')].filter(Boolean).slice(-5).join(' | ')}`
    )
  }
  return lines
}

/** The handle path `up` prints on its last `handle: <path>` line. */
export function handleOf(lines: string[]): string {
  const line = [...lines].reverse().find(row => row.startsWith('handle: '))
  if (line == null) {
    throw new HarnessError('the stack provider printed no handle')
  }
  return line.slice('handle: '.length).trim()
}

function stackState(id: string): StackEntry {
  return readStack(STACKS, id)
}

function roleMap(values: string[] | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const value of values ?? []) {
    const at = value.indexOf('=')
    if (at < 1) throw new Error(`--device wants role=id, got "${value}"`)
    out[value.slice(0, at)] = value.slice(at + 1)
  }
  return out
}

/**
 * `needs <test file | spec id>`: the spec's needs as the devops runner
 * reads them, through `normalizedNeeds`, every field.
 */
export function needsOf(target: string, root = ROOT): unknown {
  const file = target.endsWith('.ts')
    ? relative(root, resolve(target))
    : buildManifest(root).scenarios.find(row => row.spec === target)?.file
  if (file == null) throw new Error(`No spec "${target}"`)
  return { file, ...normalizedNeeds(loadSpec(file, root)) }
}

/** A capture with the app's failure screen over it, drawn by a real browser. */
async function renderErrorDialog(
  settings: LocalSettings,
  runDir: string,
  capture: Buffer
): Promise<Buffer> {
  const { width, height } = PNG.sync.read(capture)
  const page = join(runDir, 'error-dialog.html')
  writeFileSync(
    page,
    `<!doctype html><body style="margin:0;font-family:sans-serif">
<img src="data:image/png;base64,${capture.toString('base64')}" style="display:block">
<div style="position:fixed;inset:20% 10%;background:#fff;border:1px solid #888;padding:24px;text-align:center">
<h2>Something went wrong</h2><p>The app hit a problem drawing this screen.</p><button>Reload</button>
</div></body>`
  )
  const session = await openWebSession(settings, runDir, { width, height })
  try {
    await session.m.openLink({ link: `file://${page}` })
    await session.m.assertVisible({ text: 'Something went wrong' })
    return Buffer.from(await session.m.screenshot())
  } finally {
    await session.close()
  }
}

/** The prefix of the only specs TeamStation's own `run`, `stack`, `prepare` and `detect` still run. */
export const STREAMING_SPECS = 'streaming/'

/**
 * Refuses a scenario outside the streaming freeze: everything else runs
 * through the devops runner, which procures its stack, devices and browser.
 * `detect` is that runner's `run --fault`.
 */
export function refuseOutsideStreaming(
  command: string,
  scenario: string | undefined,
  options: { fault?: string; root?: string } = {}
): void {
  if (scenario == null || scenario.startsWith(STREAMING_SPECS)) return
  const spec = scenario.split('#')[0]
  const file =
    buildManifest(options.root ?? ROOT).scenarios.find(row => row.spec === spec)
      ?.file ?? `e2e/tests/${spec}.e2e.ts`
  const fault =
    command === 'detect' ? ` --fault ${options.fault ?? '<fault>'}` : ''
  throw new HarnessError(
    `${command} ${scenario}: runs through teamstation-devops: npm run e2e -- run ${file}${fault}`
  )
}

const OPTIONS = {
  category: { type: 'string' },
  surface: { type: 'string' },
  json: { type: 'boolean' },
  strict: { type: 'boolean' },
  changed: { type: 'string', multiple: true },
  base: { type: 'string' },
  seat: { type: 'string' },
  stack: { type: 'string' },
  ledger: { type: 'string' },
  lan: { type: 'boolean' },
  native: { type: 'boolean' },
  id: { type: 'string' },
  ref: { type: 'string' },
  name: { type: 'string' },
  services: { type: 'string', multiple: true },
  app: { type: 'string' },
  device: { type: 'string', multiple: true },
  package: { type: 'string' },
  'run-dir': { type: 'string' },
  checkpoint: { type: 'string' },
  judge: { type: 'string' },
  'browser-coverage': { type: 'string' },
  out: { type: 'string' },
  fault: { type: 'string' },
  question: { type: 'string' },
  'false-question': { type: 'string' },
  expected: { type: 'string' },
  for: { type: 'string' },
  concurrent: { type: 'boolean' },
  retries: { type: 'string' },
  'budget-usd': { type: 'string' }
} as const

/**
 * Whether a run's or detect's outcome stands even when its stack's forward
 * ended under it: a pass does, since no refused client produced it; any
 * other outcome may be the forward's doing.
 */
export const passed = (outcome: { exitCode: number }): boolean =>
  outcome.exitCode === 0

export async function main(
  argv: string[],
  deps: { remoteFor?: (machine: string) => MachineRemote } = {}
): Promise<number> {
  // A stack's database is reached through a forward the command opens once and closes when it ends.
  const opening = { remoteFor: deps.remoteFor ?? machineRemote }
  const withStack = async <T extends { exitCode: number }>(
    id: string | undefined,
    fn: (entry: StackEntry | undefined) => Promise<T>
  ): Promise<T> =>
    id == null
      ? await fn(undefined)
      : await withOpenStack(stackState(id), fn, { ...opening, keep: passed })
  const { values, positionals } = parseArgs({
    args: argv,
    options: OPTIONS,
    allowPositionals: true
  })
  const [command, subcommand] = positionals
  const settings = loadSettings()
  const print = (value: unknown): void => {
    console.log(JSON.stringify(value, null, 2))
  }

  switch (command) {
    case 'manifest':
      print({ scenarios: writeManifest().scenarios.length })
      return 0

    case 'list': {
      const rows = buildManifest().scenarios.filter(
        row =>
          (values.category == null ||
            row.spec.startsWith(`${values.category}/`)) &&
          (values.surface == null || values.surface in row.surfaces)
      )
      if (values.json === true) {
        print(rows)
      } else {
        for (const row of rows) {
          console.log(`${row.id}  ${row.title}`)
        }
        const modules = readLegacy(ROOT).modules ?? {}
        for (const file of Object.keys(modules).sort()) {
          if (values.category == null || modules[file] === values.category) {
            console.log(`legacy ${file}`)
          }
        }
      }
      return 0
    }

    case 'needs': {
      if (subcommand == null) {
        throw new Error('needs wants <test file | spec id> --json')
      }
      print(needsOf(subcommand))
      return 0
    }

    case 'dump': {
      // Seeds the world's source on a fresh pool stack, then dumps it there.
      const world = subcommand
      if (world == null || values.stack == null) {
        throw new Error(
          'dump wants <world> --stack <id of a fresh stack up stack>'
        )
      }
      const entry = stackState(values.stack)
      await withOpenStack(
        entry,
        async opened => {
          const handle = requireDropletHandle(
            opened.handle ?? { version: 0, id: entry.id, origin: entry.origin }
          )
          print(
            await makeDump({
              root: ROOT,
              world,
              databaseUrl: handle.databaseUrl,
              seed: async (source, mailbox) =>
                await seedOnStack(handle, source, mailbox),
              migrations: migrations.map(migration => migration.name),
              scratch: mkdtempSync(join(tmpdir(), 'e2e-dump-'))
            })
          )
        },
        opening
      )
      return 0
    }

    case 'freeze': {
      // Records the streaming freeze its roots compute, for validate --strict to check.
      const freeze = computeFreeze(trackedFiles(ROOT), readLegacy(ROOT), ROOT)
      const out = values.out ?? join(ROOT, FREEZE_FILE)
      writeFileSync(out, renderFreeze(freeze))
      print({
        files: freeze.files.length,
        written: values.out ?? FREEZE_FILE
      })
      return 0
    }

    case 'validate': {
      const report = validate(ROOT, { strict: values.strict })
      print(report)
      if (report.lintSkipped != null) {
        console.error(
          `validate: ${report.lintSkipped} rig(s) wait for their legacy category before the lint reads them`
        )
      }
      return report.problems.length === 0 ? 0 : 1
    }

    case 'select': {
      let changed = values.changed ?? []
      if (values.base != null) {
        changed = execFileSync(
          'git',
          ['diff', '--name-only', `${values.base}...HEAD`],
          { cwd: ROOT, encoding: 'utf8' }
        )
          .trim()
          .split('\n')
          .filter(Boolean)
      }
      print(selectScenarios(readManifest(), changed))
      return 0
    }

    case 'stack': {
      refuseOutsideStreaming('stack', values.for)
      if (subcommand === 'up') {
        // A droplet of its own, from the provider's pool, attached once it is up.
        const ref = values.ref ?? 'develop'
        const lines = await runProvider(settings, [
          'up',
          '--ref',
          ref,
          ...(values.name == null ? [] : ['--name', values.name])
        ])
        const entry = attachStack(STACKS, handleOf(lines))
        const mailbox = settings.mailbox
        if (mailbox != null) {
          const baseline = await withOpenStack(
            entry,
            async opened =>
              await seedOnStack(
                requireDropletHandle(
                  opened.handle ?? {
                    version: 0,
                    id: entry.id,
                    origin: entry.origin
                  }
                ),
                'baseline',
                mailbox
              ),
            opening
          )
          const file = baselineFile(STACKS, entry.id)
          writeFileSync(file, JSON.stringify(baseline), { mode: 0o600 })
          entry.baselineManifest = file
          writeStackEntry(
            STACKS,
            join(STACKS, `${entry.id}.json`),
            JSON.stringify(entry, null, 2)
          )
        }
        print(entry)
        return 0
      }
      if (subcommand === 'down') {
        const id = positionals[2]
        if (id == null) throw new Error('stack down wants <id>')
        readStack(STACKS, id)
        await runProvider(settings, ['down', id])
        forgetStack(STACKS, id)
        print({ id, down: true })
        return 0
      }
      if (subcommand === 'prune') {
        // The provider removes what runs left; the registry forgets stacks whose handle went with them.
        await runProvider(settings, ['reap'])
        const forgotten = listStacks(STACKS)
          .filter(
            entry => entry.handleFile == null || !existsSync(entry.handleFile)
          )
          .map(entry => entry.id)
        for (const id of forgotten) forgetStack(STACKS, id)
        print({ forgotten })
        return 0
      }
      if (subcommand === 'attach') {
        const file = positionals[2]
        if (file == null) throw new Error('stack attach wants <handle.json>')
        print(attachStack(STACKS, file))
        return 0
      }
      if (subcommand === 'list') {
        print(listStacks(STACKS))
        return 0
      }
      throw new Error('stack wants up, down, prune, attach or list')
    }

    case 'prepare': {
      refuseOutsideStreaming('prepare', values.for)
      if (values.app == null || values.device == null) {
        throw new Error('prepare wants --app and --device')
      }
      const prepare = {
        app: values.app,
        device: values.device[0],
        packagePath: values.package
      }
      if (preparesOnHub(settings, prepare.device))
        await prepareAppOnHub(
          prepare,
          await connectDaemon(settings, `prepare-${process.pid}`)
        )
      else prepareApp(prepare)
      print({ prepared: values.app })
      return 0
    }

    case 'run': {
      const id = subcommand
      refuseOutsideStreaming('run', id)
      if (id == null || values.surface == null) {
        throw new Error('run wants <scenario-id> --surface <s>')
      }
      const surface = values.surface
      const outcome = await withStack(values.stack, async entry => {
        const stack: StackHandle | undefined =
          entry == null ? undefined : stackHandleFor(entry, settings.mailbox)
        return await runScenario({
          id,
          surface,
          devices: roleMap(values.device),
          seat: values.seat,
          stack,
          runDir: values['run-dir'],
          retries: values.retries == null ? 0 : retryCount(values.retries),
          concurrent: values.concurrent,
          browserCoverage: values['browser-coverage'],
          budgetUsd:
            values['budget-usd'] == null
              ? settings.judgeBudgetUsd
              : Number(values['budget-usd']),
          settings
        })
      })
      print({ ...outcome.result, runDir: outcome.runDir })
      return outcome.exitCode
    }

    case 'coverage-merge': {
      const dir = subcommand
      if (dir == null || values.out == null) {
        throw new Error('coverage-merge wants <dir> --out <file>')
      }
      print({ merged: mergeCoverage(dir, values.out), out: values.out })
      return 0
    }

    case 'detect': {
      const id = subcommand
      refuseOutsideStreaming('detect', id, { fault: values.fault })
      if (id == null || values.surface == null || values.fault == null) {
        throw new Error(
          'detect wants <scenario-id> --fault <fault> --surface <s> [--stack <id>]'
        )
      }
      // A proxy fault is set on the named stack's fault server, and cleared after.
      const { surface, fault } = values
      const outcome = await withStack(
        values.stack,
        async entry =>
          await detectFault(
            {
              id,
              surface,
              fault,
              ...(entry == null
                ? {}
                : { stack: stackHandleFor(entry, settings.mailbox) }),
              devices: roleMap(values.device),
              runDir: values['run-dir'],
              settings
            },
            ledgerPath(settings, values.ledger)
          )
      )
      print({ ...outcome.row, runDir: outcome.runDir })
      return outcome.exitCode
    }

    case 'scorecard': {
      const rows = readLedger(ledgerPath(settings, values.ledger)).filter(
        (row): row is DetectRow => row.kind === 'detect'
      )
      print(buildScorecard(rows))
      return 0
    }

    case 'judge-eval': {
      if (values.judge !== 'haiku') {
        throw new Error('judge-eval wants --judge haiku')
      }
      const store = requireStore(settings.goldenStore)
      const corpus = readCorpus(store)
      if (corpus.items.length === 0) {
        throw new BlockedError(
          'the corpus is empty: run `e2e judge-corpus add`'
        )
      }
      const apiKey = readSecret(settings, 'anthropic')
      const judge = haikuJudge({
        messages: { create: async body => await createMessage(apiKey, body) }
      })
      const read = (item: CorpusItem): JudgeInput =>
        item.file.endsWith('.txt')
          ? { kind: 'text', text: readFileSync(join(store, item.file), 'utf8') }
          : { kind: 'image', png: readFileSync(join(store, item.file)) }
      const score = await scoreJudge(
        judge,
        corpus,
        read,
        new Budget(
          values['budget-usd'] == null ? 2 : Number(values['budget-usd'])
        )
      )
      const bar = readJudgeBar(ROOT)
      bar.judges[judge.id] = {
        passed: score.passed,
        recall: score.recall,
        falseFailures: score.falseFailures,
        model: HAIKU.model,
        date: new Date().toISOString().slice(0, 10)
      }
      writeJudgeBar(ROOT, bar)
      print(score)
      return score.passed ? 0 : 1
    }

    case 'judge-corpus': {
      const store = requireStore(settings.goldenStore)
      if (subcommand === 'add') {
        const runDir = positionals[2]
        if (
          runDir == null ||
          values.checkpoint == null ||
          values.question == null ||
          values['false-question'] == null
        ) {
          throw new Error(
            'judge-corpus add wants <run-dir> --checkpoint --question --false-question'
          )
        }
        const capture = readFileSync(
          join(runDir, 'captures', `${values.checkpoint}.png`)
        )
        const dialog = await renderErrorDialog(settings, runDir, capture)
        print({
          added: addToCorpus(
            store,
            screenItems(
              capture,
              values.question,
              values['false-question'],
              dialog
            )
          )
        })
        return 0
      }
      if (subcommand === 'add-log') {
        const file = positionals[2]
        const expected = values.expected
        if (
          file == null ||
          values.question == null ||
          (expected !== 'pass' && expected !== 'fail')
        ) {
          throw new Error(
            'judge-corpus add-log wants <file> --question --expected pass|fail'
          )
        }
        print({
          added: addToCorpus(store, [
            logItem(readFileSync(file, 'utf8'), expected, values.question)
          ])
        })
        return 0
      }
      throw new Error('judge-corpus wants add or add-log')
    }

    default:
      throw new Error(`Unknown command "${command}"`)
  }
}

export const trackedForTests = trackedFiles

if (require.main === module) {
  main(process.argv.slice(2))
    .then(code => {
      process.exit(code)
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error))
      process.exit(error instanceof BlockedError ? 2 : 3)
    })
}
