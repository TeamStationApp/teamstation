// The real-model evals, `*.models.ts`, which ask Claude, cost money and need
// an Anthropic key:
//
//   npm run test.models [-- --file <path> [--model <slug>]]
//
// runs each one, or the one `--file` names, with the command its header
// gives. `--model` has Tess's cases ask that Anthropic model. The key comes
// from TS_DICTATION_CONFIG (a file holding
// `{ "dictation": { "anthropic": { "apiKey": … } } }`), or from the
// `anthropic` testing secret the end-to-end runner hands over (run it as
// `npm run e2e -- exec --secret-names anthropic,speech -- npm run test.models`
// from this checkout), written into such a file, mode 0600, for the run and
// removed after. The recorded sentences also need xAI's key, the config's
// `dictation.apiKey` or the `speech` testing secret. A file whose key is
// missing is reported skipped, never passed, and the run exits 2. A file that
// fails is run once more; one that passes then is reported `passed-on-retry`.
//
// Each eval reports its pass rate and what it spent: its cases passed of
// those run (the last attempt's, from scripts/modelReporter.cjs or, for Tess,
// the script itself) and the tokens and dollars of every Messages request it
// made, both attempts counted (scripts/modelUsage.cjs, loaded into each run).
// Tess's cases need a scratch database (TS_TEST_DATABASE_URL), as the
// integration tier does. TS_MODELS_REPORT=<file> also writes the results as JSON.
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
  'sucrase/register',
  '-r',
  './scripts/modelUsage.cjs',
  '--reporter',
  './scripts/modelReporter.cjs'
]
const DOM = ['-r', './src/test/scoringDomSetup.cjs', '--extension', 'ts']

/** Each real-model eval and the command its header names. */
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
    file: 'src/server/dictation/recordedSpeech.models.ts',
    args: [...MOCHA, '--extension', 'ts', '--timeout', '180000'],
    speech: true
  },
  {
    file: 'src/server/recap/recap.models.ts',
    args: [...MOCHA, '--extension', 'ts', '--timeout', '400000']
  },
  {
    file: 'src/server/tess/tess.models.ts',
    args: ['-r', 'sucrase/register', '-r', './scripts/modelUsage.cjs'],
    config: 'TS_TESS_CONFIG',
    takesModel: true
  }
]

/**
 * Where the keys are: the config file the environment names, or one written
 * from `secret`, which answers a testing secret by name (null when there is
 * no Anthropic key). `cleanup` removes a written one.
 */
export function modelConfig(env, secret) {
  if (env.TS_DICTATION_CONFIG != null && env.TS_DICTATION_CONFIG !== '')
    return { file: env.TS_DICTATION_CONFIG, cleanup: () => {} }
  const key = secret('anthropic')
  if (key == null || key === '') return null
  const dir = mkdtempSync(join(tmpdir(), 'teamstation-models-'))
  const file = join(dir, 'dictation.json')
  const speech = secret('speech')
  writeFileSync(
    file,
    JSON.stringify({
      dictation: {
        ...(speech == null ? {} : { apiKey: speech }),
        anthropic: { apiKey: key }
      }
    }),
    { mode: 0o600 }
  )
  return {
    file,
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

/** A JSON file a run wrote, or null when it wrote none or it does not parse. */
function readJson(file) {
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** Whether the config holds xAI's key, which hears a recording. */
function hasSpeechKey(file) {
  const key = readJson(file)?.dictation?.apiKey
  return typeof key === 'string' && key !== ''
}

/** Two spends added up; a missing one counts as nothing. */
function addSpend(a, b) {
  if (b == null) return a
  return {
    requests: a.requests + (b.requests ?? 0),
    input: a.input + (b.input ?? 0),
    output: a.output + (b.output ?? 0),
    cacheWrite: a.cacheWrite + (b.cacheWrite ?? 0),
    cacheRead: a.cacheRead + (b.cacheRead ?? 0),
    usd: a.usd + (b.usd ?? 0),
    unpriced: [...new Set([...a.unpriced, ...(b.unpriced ?? [])])]
  }
}

const NO_SPEND = {
  requests: 0,
  input: 0,
  output: 0,
  cacheWrite: 0,
  cacheRead: 0,
  usd: 0,
  unpriced: []
}

/** `cases 9/10`, with the skipped ones, or `cases ?` when none were told. */
export function casesText(cases) {
  if (cases == null) return 'cases ?'
  const notes = [
    cases.skipped > 0 ? `${cases.skipped} skipped` : null,
    (cases.hooksFailed ?? 0) > 0 ? `${cases.hooksFailed} hooks failed` : null
  ].filter(note => note != null)
  const told = notes.length > 0 ? ` (${notes.join(', ')})` : ''
  return `cases ${cases.passed}/${cases.passed + cases.failed}${told}`
}

/** The tokens and dollars of a spend, on one line. */
export function spendText(spend) {
  const usd =
    spend.unpriced.length > 0
      ? `$${spend.usd.toFixed(4)} + unpriced ${spend.unpriced.join(', ')}`
      : `$${spend.usd.toFixed(4)}`
  return `requests ${spend.requests}, tokens in ${spend.input} out ${spend.output} cache-write ${spend.cacheWrite} cache-read ${spend.cacheRead}, ${usd}`
}

/** The evals a command line asks for: all, or the one `--file` names. */
export function chosenTests(argv) {
  if (argv.length === 0) return MODEL_TESTS
  const [flag, file, ...rest] = argv
  const test = MODEL_TESTS.find(each => each.file === file)
  const [modelFlag, model] = rest
  const asksModel =
    test?.takesModel === true &&
    rest.length === 2 &&
    modelFlag === '--model' &&
    /^[A-Za-z0-9]/.test(model)
  if (flag !== '--file' || test == null || (rest.length > 0 && !asksModel))
    throw new Error(
      `usage: npm run test.models [-- --file <path>], with one of:\n${MODEL_TESTS.map(each => `  ${each.file}${each.takesModel === true ? ' [--model <slug>]' : ''}`).join('\n')}`
    )
  return [asksModel ? { ...test, extra: rest } : test]
}

/**
 * Runs the model tests given, all of them by default, and answers a line per
 * file (outcome, file, exit, cases, spend), a total line, each file's result
 * and the exit code.
 */
export function runModels(env, secret, run = spawnSync, tests = MODEL_TESTS) {
  const config = modelConfig(env, secret)
  if (config == null) {
    return {
      code: 2,
      results: [],
      lines: tests.map(
        test =>
          `skipped\t${test.file}\tno Anthropic key: set TS_DICTATION_CONFIG, or run under the end-to-end runner's exec with the anthropic testing secret`
      )
    }
  }
  let out = null
  try {
    // Made inside the try, so a failure here still removes the key's config.
    out = mkdtempSync(join(tmpdir(), 'teamstation-model-runs-'))
    const results = []
    let failed = false
    let skipped = false
    for (const [at, test] of tests.entries()) {
      if (test.speech === true && !hasSpeechKey(config.file)) {
        skipped = true
        results.push({
          file: test.file,
          outcome: 'skipped',
          status: null,
          cases: null,
          spend: NO_SPEND
        })
        continue
      }
      let spend = NO_SPEND
      let cases = null
      const once = attempt => {
        const usage = join(out, `${at}-${attempt}-usage.json`)
        const told = join(out, `${at}-${attempt}-cases.json`)
        const status = run(
          process.execPath,
          [...test.args, test.file, ...(test.extra ?? [])],
          {
            stdio: 'inherit',
            env: {
              ...env,
              TS_DICTATION_CONFIG: config.file,
              [test.config ?? 'TS_DICTATION_CONFIG']: config.file,
              TS_MODEL_USAGE: usage,
              TS_MODEL_CASES: told
            }
          }
        ).status
        spend = addSpend(spend, readJson(usage))
        cases = readJson(told)
        return status
      }
      // A model answers differently from one ask to the next: a file that
      // fails is run once more, and passing then is reported as that, so a
      // case that fails now and then stays in sight.
      const first = once(1)
      const status = first === 0 ? 0 : once(2)
      if (status !== 0) failed = true
      const outcome =
        status !== 0 ? 'failed' : first === 0 ? 'passed' : 'passed-on-retry'
      results.push({ file: test.file, outcome, status, cases, spend })
    }
    const total = results.reduce((sum, r) => addSpend(sum, r.spend), NO_SPEND)
    const lines = [
      ...results.map(r =>
        r.outcome === 'skipped'
          ? `skipped\t${r.file}\tno xAI key: set dictation.apiKey in TS_DICTATION_CONFIG's file, or hand over the speech testing secret`
          : `${r.outcome}\t${r.file}\texit ${String(r.status)}\t${casesText(r.cases)}\t${spendText(r.spend)}`
      ),
      `total\t${spendText(total)}`
    ]
    return { code: failed ? 1 : skipped ? 2 : 0, results, lines }
  } finally {
    if (out != null) rmSync(out, { recursive: true, force: true })
    config.cleanup()
  }
}

/**
 * A testing secret the end-to-end runner handed over (`anthropic` unless
 * named): one of the `secrets` of the file TS_E2E_HANDOVER names
 * (`e2e/core/settings.ts`), or null. No settings file of its own is read.
 */
export function settingsSecret(env = process.env, name = 'anthropic') {
  const handover = env.TS_E2E_HANDOVER
  if (handover == null || handover === '' || !existsSync(handover)) return null
  const value = JSON.parse(readFileSync(handover, 'utf8')).secrets?.[name]
  return typeof value === 'string' && value !== '' ? value : null
}

if (process.argv[1] != null && process.argv[1].endsWith('testModels.mjs')) {
  let tests
  try {
    tests = chosenTests(process.argv.slice(2))
  } catch (error) {
    // A wrong command line runs nothing, since each eval costs money.
    process.stderr.write(`${error.message}\n`)
    process.exit(2)
  }
  const { code, lines, results } = runModels(
    process.env,
    name => settingsSecret(process.env, name),
    spawnSync,
    tests
  )
  process.stdout.write(`\n${lines.join('\n')}\n`)
  // TS_MODELS_REPORT=<file> keeps each file's result as JSON (no key in it).
  const report = process.env.TS_MODELS_REPORT
  if (report != null && report !== '')
    writeFileSync(report, `${JSON.stringify(results, null, 2)}\n`)
  process.exit(code)
}
