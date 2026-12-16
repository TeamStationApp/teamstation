// The model tests: the suites that ask a real model, which cost money and
// need an Anthropic key:
//
//   npm run -s e2e -- exec --secret-names anthropic -- npm run test.models -- <files>
//
// runs the named MODEL_TESTS files (every one with no names; a name that is
// no MODEL_TESTS file exits 1) with the commands their headers give. The key
// is the `anthropic` testing secret the end-to-end runner hands over, and
// nothing else: the `*.models.ts` suites read it themselves through the
// handover (src/test/modelKey.ts), and Tess's file, which reads a config
// file, gets one written from it, mode 0600, for the run and removed after.
// Without the handed secret each named file is reported skipped, never
// passed, and the run exits 2. A file that fails is run once more; one that
// passes then is reported `passed-on-retry`. The tokens the suites spent are
// summed through TS_MODEL_USAGE and printed as the last line.
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const MOCHA = [
  'node_modules/mocha/bin/mocha.js',
  '--exit',
  '-r',
  'sucrase/register'
]
const DOM = ['-r', './src/test/scoringDomSetup.cjs', '--extension', 'ts']

/** Each model-backed file and the command its header names. */
export const MODEL_TESTS = [
  {
    file: 'src/app/scoring/dictatedDefense.models.ts',
    args: [...MOCHA, '--timeout', '180000']
  },
  {
    file: 'src/app/scoring/dictatedDistance.models.ts',
    args: [...MOCHA, '--timeout', '180000', ...DOM]
  },
  {
    file: 'src/app/scoring/dictatedFieldersChoice.models.ts',
    args: [...MOCHA, '--timeout', '180000', ...DOM]
  },
  {
    file: 'src/app/scoring/dictatedForcePlays.models.ts',
    args: [...MOCHA, '--timeout', '180000', ...DOM]
  },
  {
    file: 'src/server/dictation/promptCases.models.ts',
    args: [...MOCHA, '--extension', 'ts', '--timeout', '180000']
  },
  {
    file: 'src/server/tess/tess.integration.ts',
    args: ['-r', 'sucrase/register'],
    config: 'TS_TESS_CONFIG'
  }
]

/**
 * A config file holding `key`, for a file that reads one (`config` names its
 * variable: Tess's), mode 0600; `cleanup` removes it.
 */
export function modelConfig(key) {
  const dir = mkdtempSync(join(tmpdir(), 'teamstation-models-'))
  const file = join(dir, 'dictation.json')
  writeFileSync(
    file,
    JSON.stringify({ dictation: { anthropic: { apiKey: key } } }),
    { mode: 0o600 }
  )
  return {
    file,
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

/** The MODEL_TESTS entries `only` names (every one when it names none). */
export function selectModels(only = []) {
  if (only.length === 0) return { tests: MODEL_TESTS }
  const unknown = only.find(
    name => !MODEL_TESTS.some(test => test.file === name)
  )
  if (unknown != null) return { error: `No model test ${unknown}` }
  return { tests: MODEL_TESTS.filter(test => only.includes(test.file)) }
}

/** The usage line from the file the suites summed into. */
export function usageLine(file) {
  let input = 0
  let output = 0
  if (existsSync(file)) {
    try {
      const read = JSON.parse(readFileSync(file, 'utf8'))
      if (typeof read.input === 'number') input = read.input
      if (typeof read.output === 'number') output = read.output
    } catch {
      // Unreadable: nothing counted.
    }
  }
  return `usage\t${String(input)} in, ${String(output)} out tokens`
}

/**
 * Runs the model tests `only` names (every one with none) when the handed
 * secret is there, and answers a line per file and the exit code.
 *
 * @param {Record<string, string | undefined>} env
 * @param {() => string | null} secret
 * @param {(command: string, args: string[], options: { stdio: 'inherit', env: Record<string, string | undefined> }) => { status: number | null }} [run]
 * @param {string[]} [only]
 */
export function runModels(env, secret, run = spawnSync, only = []) {
  const selected = selectModels(only)
  if (selected.error != null) return { code: 1, lines: [selected.error] }
  const key = secret()
  if (key == null || key === '') {
    return {
      code: 2,
      lines: selected.tests.map(
        test =>
          `skipped\t${test.file}\tno Anthropic key: run under npm run e2e -- exec --secret-names anthropic`
      )
    }
  }
  const config = selected.tests.some(test => test.config != null)
    ? modelConfig(key)
    : null
  const usageDir = mkdtempSync(join(tmpdir(), 'teamstation-model-usage-'))
  const usage = join(usageDir, 'usage.json')
  // The suites read the handed key, never a config file the caller names.
  const rest = { ...env }
  delete rest.TS_DICTATION_CONFIG
  try {
    const lines = []
    let failed = false
    for (const test of selected.tests) {
      const once = () =>
        run(process.execPath, [...test.args, test.file], {
          stdio: 'inherit',
          env: {
            ...rest,
            TS_MODEL_USAGE: usage,
            ...(test.config != null && config != null
              ? { [test.config]: config.file }
              : {})
          }
        }).status
      // A model answers differently from one ask to the next: a file that
      // fails is run once more, and passing then is reported as that, so a
      // case that fails now and then stays in sight.
      const first = once()
      const status = first === 0 ? 0 : once()
      if (status !== 0) failed = true
      const outcome =
        status !== 0 ? 'failed' : first === 0 ? 'passed' : 'passed-on-retry'
      lines.push(`${outcome}\t${test.file}\texit ${String(status)}`)
    }
    lines.push(usageLine(usage))
    return { code: failed ? 1 : 0, lines }
  } finally {
    config?.cleanup()
    rmSync(usageDir, { recursive: true, force: true })
  }
}

/**
 * The `anthropic` testing secret the end-to-end runner handed over: the
 * `secrets` of the file TS_E2E_HANDOVER names (`e2e/core/settings.ts`), or
 * null. No settings file of its own is read.
 */
export function settingsSecret(env = process.env) {
  const handover = env.TS_E2E_HANDOVER
  if (handover == null || handover === '' || !existsSync(handover)) return null
  const value = JSON.parse(readFileSync(handover, 'utf8')).secrets?.anthropic
  return typeof value === 'string' && value !== '' ? value : null
}

if (process.argv[1] != null && process.argv[1].endsWith('testModels.mjs')) {
  const { code, lines } = runModels(
    process.env,
    () => settingsSecret(),
    spawnSync,
    process.argv.slice(2)
  )
  process.stdout.write(`\n${lines.join('\n')}\n`)
  process.exit(code)
}
