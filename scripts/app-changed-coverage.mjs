import { spawn } from 'node:child_process'
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { coverageSource, stampCoverage } from './coverage-source.mjs'

const { appExcludes } = createRequire(import.meta.url)(
  './changed-coverage-excludes.cjs'
)

/** A chunk's test source, as in run-unit-tests.mjs. */
const CHUNK_BYTES = 400_000

/**
 * Runs a command to its end; `env` is added to this process's. A `held`
 * command's output prints when it ends, so commands run together do not mix
 * theirs.
 */
async function runCommand(command, args, { env = {}, held = false } = {}) {
  const child = spawn(command, args, {
    stdio: held ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    env: { ...process.env, ...env }
  })
  const output = []
  child.stdout?.on('data', chunk => output.push(chunk))
  child.stderr?.on('data', chunk => output.push(chunk))
  const status = await new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('close', resolve)
  })
  process.stdout.write(Buffer.concat(output))
  return { status }
}

/**
 * Line coverage of the app files this branch changes. The gate reads
 * `git diff origin/master...HEAD`, or the diff from `TS_COVERAGE_BASE` when
 * that is set (a branch built on another unmerged one, or on develop), so it
 * runs after the milestone is committed.
 *
 * The app's `.ts` tests run in one mocha process, and its bundled `.tsx` tests
 * in the chunks `npm test` uses, each in a process of its own, so DOM state one
 * file leaves behind does not fail the files of another chunk. The server's and
 * common code's tests are `server-changed-coverage.mjs`'s to run. TS_TEST_JOBS
 * processes run at once, half the cores by default, since counting lines takes
 * memory. A failing process fails the gate, after every one has run and the
 * changed-line figure is printed.
 */
export async function main({
  run = runCommand,
  report = 'coverage/uiFixes',
  chunkDir = 'lib/coverage-app',
  jobs = Number(
    process.env.TS_TEST_JOBS ??
      Math.max(1, Math.floor(availableParallelism() / 2))
  ),
  say = console.log,
  source = coverageSource
} = {}) {
  if (!Number.isInteger(jobs) || jobs < 1)
    throw new Error(`Expected TS_TEST_JOBS to be a count, got ${jobs}`)
  // What is counted: read before the tests, so a file edited while they run
  // leaves a map the combined gate refuses.
  const counted = source()
  const temp = resolve(report, 'tmp')
  rmSync(resolve(report), { recursive: true, force: true })
  mkdirSync(temp, { recursive: true })

  for (const step of [
    ['scripts/chatCryptoBuild.mjs', 'node', 'wasm'],
    [
      'scripts/build-scoring-tests.mjs',
      `--chunk-bytes=${CHUNK_BYTES}`,
      `--chunk-dir=${chunkDir}`
    ]
  ]) {
    const build = await run('node', step)
    if (build.status !== 0) return build.status ?? 1
  }
  const chunks = JSON.parse(
    readFileSync(`${chunkDir}/scoring-tests-chunks.json`, 'utf8')
  )

  const failed = []
  const runTests = async spec => {
    const test = await run(
      'node_modules/.bin/mocha',
      [
        // Counting every line slows the suite, and mocha would idle for ever on
        // the handles a server test leaves open.
        '--timeout',
        '60000',
        '--exit',
        '-r',
        'sucrase/register',
        '-r',
        './src/test/scoringDomSetup.cjs',
        '--extension',
        'ts',
        '--spec',
        spec,
        '--ignore',
        '**/node_modules/**'
      ],
      { env: { NODE_V8_COVERAGE: temp }, held: true }
    )
    if (test.status !== 0) failed.push(`${spec}: exit ${test.status ?? 1}`)
  }
  const queue = ['src/app/**/*.test.ts', ...chunks.map(({ file }) => file)]
  await Promise.all(
    Array.from({ length: Math.min(jobs, queue.length) }, async () => {
      for (let spec = queue.shift(); spec != null; spec = queue.shift())
        await runTests(spec)
    })
  )

  // Node caches multi-source bundle maps as file URLs. c8 compares filesystem
  // paths before resolving each source, otherwise marking every bundled
  // function covered. Normalize map identifiers, never counters.
  for (const file of readdirSync(temp)) {
    const path = resolve(temp, file)
    const data = JSON.parse(readFileSync(path, 'utf8'))
    for (const map of Object.values(data['source-map-cache'] ?? {})) {
      if (map.data?.sources != null)
        map.data.sources = map.data.sources.map(source =>
          source.startsWith('file://') ? fileURLToPath(source) : source
        )
    }
    writeFileSync(path, JSON.stringify(data))
  }

  const coverage = await run(
    'node_modules/.bin/c8',
    [
      'report',
      '--reporter=json',
      '--reports-dir',
      report,
      '--exclude',
      '**/*.test.*',
      '--exclude',
      '**/*.integration.ts',
      '--exclude',
      '**/*.models.ts',
      '--exclude',
      '**/*.e2e.ts',
      '--exclude',
      'src/test/**',
      '--exclude-after-remap'
    ],
    { env: { NODE_V8_COVERAGE: temp } }
  )

  if (coverage.status === 0)
    stampCoverage(`${report}/coverage-final.json`, counted)

  const check = await run('node', [
    'scripts/changed-line-check.cjs',
    ...(process.env.TS_COVERAGE_BASE
      ? ['--base', process.env.TS_COVERAGE_BASE]
      : []),
    '--coverage',
    `${report}/coverage-final.json`,
    '--ext',
    '.ts',
    '--ext',
    '.tsx',
    ...appExcludes().flatMap(glob => ['--exclude', glob]),
    'src/app'
  ])

  for (const line of failed) say(`failed: ${line}`)
  if (failed.length > 0) return 1
  if (coverage.status !== 0) return coverage.status ?? 1
  return check.status ?? 1
}

if (
  process.argv[1] != null &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  main().then(code => process.exit(code))
