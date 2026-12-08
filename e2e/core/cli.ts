import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { migrations } from '../../src/migrate/migrations'
import {
  attachStack,
  listStacks,
  readStack,
  type StackEntry,
  stackHandleFor,
  STACKS
} from './attach'
import { mergeCoverage } from './coverage'
import { detectFault, notCaught } from './detect'
import {
  requireDropletHandle,
  seedOnStack,
  withOpenStack
} from './dropletStack'
import { makeDump } from './dumps'
import { normalizedNeeds } from './harness'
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
import { inRun } from './runScope'
import { buildScorecard } from './scorecard'
import { selectScenarios } from './select'
import { loadSettings } from './settings'
import type { StackHandle } from './spec'
import { trackedFiles, validate } from './validate'

/** `--retries`: a whole number, 0 or more. */
function retryCount(value: string): number {
  if (!/^\d+$/.test(value)) {
    throw new Error(`--retries wants a whole number, 0 or more, not ${value}`)
  }
  return Number(value)
}

/**
 * A command that ran the stack provider, the dropped `stackProvider`
 * setting: blocked, naming the devops runner's own command.
 */
function devopsStack(command: 'up' | 'down' | 'prune'): never {
  throw new BlockedError(
    `stack ${command} runs through teamstation-devops: npm run e2e -- stack ${command}`
  )
}

/** A golden-store or judge-corpus command: blocked, naming the devops runner's. */
function devopsGoldens(command: string, devops: string): never {
  throw new BlockedError(
    `${command}: the golden store is gone; run through teamstation-devops: npm run e2e -- ${devops}`
  )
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
  'goldens-dir': { type: 'string' },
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
 * Whether a run's outcome stands even when its stack's forward dropped or ended under
 * it: a pass does, since no refused client produced it; any other outcome
 * may be the forward's doing. A detect's is the reverse (detect.ts
 * notCaught): its exit 0 is a catch, which a refused client may have made.
 */
export const passed = (outcome: { exitCode: number }): boolean =>
  outcome.exitCode === 0

export async function main(
  argv: string[],
  deps: {
    remoteFor?: (machine: string) => MachineRemote
    /** The dump's maker: `dumps.ts` makeDump. */
    makeDump?: typeof makeDump
  } = {}
): Promise<number> {
  // A stack's database is reached through a forward the command opens once and closes when it ends.
  const opening = { remoteFor: deps.remoteFor ?? machineRemote }
  // A run or detect is one run (runScope.ts): what its scenario notes (gog, a seat's command, swift) goes in its
  // result.json, and to the file a legacy sweep names for them (TS_E2E_SHORTFALLS).
  // `keep`: the outcomes that stand though the forward dropped or ended (a run's pass; a detect's miss, detect.ts notCaught).
  const withStack = async <T extends { exitCode: number }>(
    id: string | undefined,
    fn: (
      entry: StackEntry | undefined,
      forwardDropped?: () => string | undefined
    ) => Promise<T>,
    keep: (outcome: T) => boolean = passed
  ): Promise<T> =>
    await inRun({}, async () =>
      id == null
        ? await fn(undefined)
        : await withOpenStack(
            stackState(id),
            async (entry, forward) => await fn(entry, forward.dropped),
            { ...opening, keep }
          )
    )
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
            await (deps.makeDump ?? makeDump)({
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
        // A dump that finished and printed stands, though the forward ends after it.
        { ...opening, keep: () => true }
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
      if (
        subcommand === 'up' ||
        subcommand === 'down' ||
        subcommand === 'prune'
      )
        devopsStack(subcommand)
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
      if (preparesOnHub(prepare.device))
        await prepareAppOnHub(
          prepare,
          await connectDaemon(`prepare-${process.pid}`)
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
          ...(values['goldens-dir'] == null
            ? {}
            : { goldensDir: values['goldens-dir'] }),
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
      // A catch while the forward dropped (ended, or restarted) may be the forward's: no ledger row, and it fails
      // as the harness's. A miss stands: it is ledgered and exits 1.
      const outcome = await withStack(
        values.stack,
        async (entry, forwardDropped) =>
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
            ledgerPath(values.ledger),
            { forwardDropped }
          ),
        notCaught
      )
      print({ ...outcome.row, runDir: outcome.runDir })
      return outcome.exitCode
    }

    case 'scorecard': {
      const rows = readLedger(ledgerPath(values.ledger)).filter(
        (row): row is DetectRow => row.kind === 'detect'
      )
      print(buildScorecard(rows))
      return 0
    }

    case 'judge-eval':
      return devopsGoldens('judge-eval', 'judge-eval')

    case 'judge-corpus':
      return devopsGoldens('judge-corpus', 'goldens …')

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
