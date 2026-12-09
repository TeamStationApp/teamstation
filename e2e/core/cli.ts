import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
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

/** A golden-store or judge-corpus command: blocked, naming the devops runner's. */
function devopsGoldens(command: string, devops: string): never {
  throw new BlockedError(
    `${command}: the golden store is gone; run through teamstation-devops: npm run e2e -- ${devops}`
  )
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

/** This command line's commands: authoring ones. No command here runs a spec. */
export const COMMANDS = [
  'manifest',
  'list',
  'needs',
  'dump',
  'validate',
  'select',
  'scorecard',
  'judge-eval',
  'judge-corpus'
] as const

/**
 * What any other command prints: TeamStation runs no spec, and the devops
 * runner's command that does. With no command, it lists the commands kept
 * here first.
 */
export function unknownCommand(command: string | undefined): string {
  const devops =
    'TeamStation runs no spec; run one through teamstation-devops: npm run e2e -- run <this checkout>/e2e/tests/<category>/<feature>/<behaviour>.e2e.ts [--scenario s] [--surface s]'
  return command == null
    ? `usage: npm run -s e2e -- ${COMMANDS.join(' | ')} (e2e/README.md). ${devops}`
    : `Unknown command "${command}": ${devops}`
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
    throw new Error(unknownCommand(command))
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

    case 'judge-eval':
      return devopsGoldens('judge-eval', 'judge-eval')

    default:
      // judge-corpus, the one command left.
      return devopsGoldens('judge-corpus', 'goldens …')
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
