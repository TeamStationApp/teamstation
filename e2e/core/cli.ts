import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { migrations } from '../../src/migrate/migrations'
import { readHandleFile } from './attach'
import {
  requireDropletHandle,
  seedOnStack,
  withOpenStack
} from './dropletStack'
import { makeDump } from './dumps'
import { normalizedNeeds } from './harness'
import { type DetectRow, ledgerPath, readLedger } from './ledger'
import { type MachineRemote, machineRemote } from './machine'
import {
  buildManifest,
  loadSpec,
  readManifest,
  ROOT,
  writeManifest
} from './manifest'
import { BlockedError } from './result'
import { buildScorecard } from './scorecard'
import { selectScenarios } from './select'
import { validate } from './validate'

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

/**
 * The authoring commands this command line answers itself. Every other command
 * (`run`, `sweep`, `stack`, `doctor`, `secrets`, `devices`, `exec`, `goldens`,
 * `judge-eval`, `judge-corpus` …) is the runner's, e2e/runner/cli.mjs.
 */
export const COMMANDS = [
  'manifest',
  'list',
  'needs',
  'dump',
  'validate',
  'select',
  'scorecard'
] as const

/** Where the runner and its install lock and stamp are, under `root`. */
export function runnerPaths(root: string): {
  cli: string
  modules: string
  lock: string
  lockfile: string
  stamp: string
} {
  const runner = join(root, 'e2e', 'runner')
  return {
    cli: join(runner, 'cli.mjs'),
    modules: join(runner, 'node_modules'),
    lock: join(runner, '.install.lock'),
    lockfile: join(runner, 'package-lock.json'),
    stamp: join(runner, 'node_modules', '.installed-lock')
  }
}

/** The process a forward installs its signal handlers on. */
export interface ForwardProcess {
  on: (signal: NodeJS.Signals, handler: () => void) => unknown
  off: (signal: NodeJS.Signals, handler: () => void) => unknown
}

/** A spawned child, as far as forwarding uses one. */
export interface ForwardChild {
  kill: (signal: NodeJS.Signals) => unknown
  once: (
    event: 'exit',
    listener: (code: number | null, signal: NodeJS.Signals | null) => void
  ) => unknown
}

/** What a forward does to the world: injectable, so the unit tests use fakes. */
export interface ForwardDeps {
  root: string
  /** Starts the runner with this process's stdin, stdout and stderr. */
  spawnRunner: (cli: string, args: string[], cwd: string) => ForwardChild
  /** Runs `npm run e2e.install` quietly, answering its exit code and output. */
  install: (root: string) => Promise<{ code: number; output: string }>
  exists: (path: string) => boolean
  readFile: (path: string) => string
  /** Creates `path` only when it does not exist (open with `wx`): whether this caller made it. */
  createExclusive: (path: string) => boolean
  remove: (path: string) => void
  sleep: (ms: number) => Promise<void>
  now: () => number
  say: (line: string) => void
  process: ForwardProcess
}

/** How long a caller waits for another's install before giving up. */
export const INSTALL_WAIT_MS = 10 * 60 * 1000

const SIGNALS: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP']
const SIGNAL_NUMBERS: Partial<Record<NodeJS.Signals, number>> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGKILL: 9,
  SIGTERM: 15
}

const sha256 = (text: string): string =>
  createHash('sha256').update(text).digest('hex')

/**
 * Makes sure the runner's packages are installed before forwarding to it.
 * When `e2e/runner/node_modules` is missing, it installs them under an
 * exclusive lock (a second caller waits for the lock, then checks again).
 * When they are there but the install stamp is missing or names another
 * lockfile, it does not reinstall, since a run going from this checkout may be
 * using them: it blocks.
 */
export async function ensureRunnerInstalled(deps: ForwardDeps): Promise<void> {
  const paths = runnerPaths(deps.root)
  const deadline = deps.now() + INSTALL_WAIT_MS
  while (!deps.exists(paths.modules)) {
    if (deps.createExclusive(paths.lock)) {
      try {
        if (deps.exists(paths.modules)) break
        const { code, output } = await deps.install(deps.root)
        if (code !== 0) {
          throw new BlockedError(
            `installing the runner's packages failed (npm run e2e.install exited ${code}):\n${output.trim()}`
          )
        }
        deps.say("installed the runner's packages (npm run e2e.install)")
      } finally {
        deps.remove(paths.lock)
      }
      break
    }
    if (deps.now() >= deadline) {
      throw new BlockedError(
        `another npm run e2e.install has held ${relative(deps.root, paths.lock)} for ${INSTALL_WAIT_MS / 60000} minutes`
      )
    }
    await deps.sleep(1000)
  }
  const stamp = deps.exists(paths.stamp)
    ? deps.readFile(paths.stamp).trim()
    : undefined
  if (stamp !== sha256(deps.readFile(paths.lockfile))) {
    throw new BlockedError(
      "the runner's packages are out of date: run npm run e2e.install when no run is going"
    )
  }
}

/**
 * Hands the command to the runner with the same arguments, stdin, stdout,
 * stderr and exit code. While the runner runs, this process is never the one
 * that dies first: SIGINT, SIGTERM and SIGHUP are relayed to the runner (whose
 * own stop is once-only, so a terminal's Ctrl-C reaching both is one stop),
 * and this process exits with the runner's code, or 128+n when a signal n
 * killed it.
 */
export async function forwardToRunner(
  argv: string[],
  deps: ForwardDeps
): Promise<number> {
  await ensureRunnerInstalled(deps)
  const child = deps.spawnRunner(runnerPaths(deps.root).cli, argv, deps.root)
  const relays = SIGNALS.map(signal => {
    const relay = (): void => {
      child.kill(signal)
    }
    deps.process.on(signal, relay)
    return [signal, relay] as const
  })
  try {
    return await new Promise<number>(resolve => {
      child.once('exit', (code, signal) => {
        resolve(
          code ?? (signal == null ? 1 : 128 + (SIGNAL_NUMBERS[signal] ?? 0))
        )
      })
    })
  } finally {
    for (const [signal, relay] of relays) deps.process.off(signal, relay)
  }
}

/** The forward's real world: node's processes, files and clock. `start` is node's spawn. */
export function defaultForwardDeps(
  root: string = ROOT,
  start: typeof spawn = spawn
): ForwardDeps {
  return {
    root,
    spawnRunner: (cli, args, cwd) =>
      start(process.execPath, [cli, ...args], { cwd, stdio: 'inherit' }),
    install: async installRoot =>
      await new Promise(resolve => {
        const child = start('npm', ['run', '-s', 'e2e.install'], {
          cwd: installRoot,
          stdio: ['ignore', 'pipe', 'pipe']
        })
        let output = ''
        child.stdout.on('data', chunk => (output += String(chunk)))
        child.stderr.on('data', chunk => (output += String(chunk)))
        child.once('close', code => {
          resolve({ code: code ?? 1, output })
        })
      }),
    exists: existsSync,
    readFile: path => readFileSync(path, 'utf8'),
    createExclusive: path => {
      try {
        closeSync(openSync(path, 'wx'))
        return true
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
        throw error
      }
    },
    remove: path => {
      rmSync(path, { force: true })
    },
    sleep: async ms => {
      await new Promise(resolve => setTimeout(resolve, ms))
    },
    now: Date.now,
    say: line => {
      console.error(line)
    },
    process
  }
}

const OPTIONS = {
  category: { type: 'string' },
  surface: { type: 'string' },
  json: { type: 'boolean' },
  strict: { type: 'boolean' },
  changed: { type: 'string', multiple: true },
  base: { type: 'string' },
  'stack-handle': { type: 'string' },
  ledger: { type: 'string' },
  judge: { type: 'string' }
} as const

export async function main(
  argv: string[],
  deps: {
    remoteFor?: (machine: string) => MachineRemote
    /** The dump's maker: `dumps.ts` makeDump. */
    makeDump?: typeof makeDump
    /** The runner forward's world, for any command but the authoring ones. */
    forward?: ForwardDeps
  } = {}
): Promise<number> {
  // Any other command is refused before its options are read: a removed
  // command's options are not this command line's.
  const [command] = parseArgs({
    args: argv,
    options: OPTIONS,
    allowPositionals: true,
    strict: false
  }).positionals
  if (!(COMMANDS as readonly string[]).includes(command ?? '')) {
    return await forwardToRunner(argv, deps.forward ?? defaultForwardDeps())
  }
  const { values, positionals } = parseArgs({
    args: argv,
    options: OPTIONS,
    allowPositionals: true
  })
  const subcommand = positionals[1]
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
      // The stack is the handle file devops's `npm run e2e -- stack up` writes.
      const world = subcommand
      const handleFile = values['stack-handle']
      if (world == null || handleFile == null) {
        throw new Error(
          'dump wants <world> --stack-handle <the handle file of a fresh stack up stack>'
        )
      }
      const entry = readHandleFile(handleFile)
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
        { remoteFor: deps.remoteFor ?? machineRemote, keep: () => true }
      )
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

    case 'scorecard': {
      const rows = readLedger(ledgerPath(values.ledger)).filter(
        (row): row is DetectRow => row.kind === 'detect'
      )
      print(buildScorecard(rows))
      return 0
    }

    default:
      throw new Error(`Unknown command "${command}"`)
  }
}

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
