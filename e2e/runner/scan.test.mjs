// What src/e2e/ never holds: a native device tool (every device step goes
// through Mason), or a vault, keychain or 1Password call (the caller
// passes every secret). And the handoff the runner writes is the one the
// TeamStation harness reads, when a checkout is at hand to ask.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

// The runner's own files, as git lists them (committed, or new and not ignored): its
// installed node_modules, whose third-party files name device tools, sits inside
// this directory and is never read.
const files = dir =>
  execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '.'],
    { cwd: dir, encoding: 'utf8' }
  )
    .split('\0')
    .filter(name => name !== '')
    .map(name => join(dir, name))

// Spelled in pieces, so this file does not find itself.
const NATIVE = new RegExp(
  `\\b(${['a' + 'db', 'xc' + 'run', 'sim' + 'ctl', 'device' + 'ctl', 'xc' + 'trace', 'avd' + 'manager'].join('|')})\\b`
)
const VAULT = new RegExp(
  [
    'op' + 'Read\\(',
    'op-' + 'scotty',
    'ts' + 'Vault',
    'edge' + 'Vault',
    'find-generic' + '-password',
    'security ' + 'find-',
    '[\'"]op[\'"]\\s*,'
  ].join('|')
)

describe('src/e2e', () => {
  it('names no native device tool anywhere', () => {
    const found = files(HERE)
      .filter(file => /\.(mjs|ts|json|md)$/.test(file))
      .flatMap(file =>
        readFileSync(file, 'utf8')
          .split('\n')
          .map((line, index) => [file, index + 1, line])
      )
      .filter(([, , line]) => NATIVE.test(line))
      .map(
        ([file, line, text]) =>
          `${relative(HERE, file)}:${line}: ${text.trim()}`
      )
    assert.deepEqual(found, [])
  })

  it('makes no vault, keychain or op call', () => {
    const found = files(HERE)
      .filter(file => file.endsWith('.mjs') && !file.endsWith('.test.mjs'))
      .filter(file => VAULT.test(readFileSync(file, 'utf8')))
      .map(file => relative(HERE, file))
    assert.deepEqual(found, [])
  })

  const checkout =
    process.env.TS_E2E_TEST_CHECKOUT ??
    join(process.env.HOME ?? '', 'git-worktrees', 'teamstation_e2eInfraSplit')
  const harnessFile = join(checkout, 'e2e', 'core', 'harness.ts')
  // A checkout whose harness reads this runner's handoff version (2): TeamStation's from the Mason port on.
  const real =
    existsSync(harnessFile) &&
    existsSync(join(checkout, 'node_modules', 'sucrase')) &&
    /HARNESS_VERSION = 2\b/.test(readFileSync(harnessFile, 'utf8'))

  it(
    "writes a handoff the checkout's harness accepts",
    {
      skip: real
        ? false
        : 'no TeamStation checkout on harness version 2 with its node_modules at hand'
    },
    async () => {
      const { loadCheckout } = await import('./load.mjs')
      const { handoffShapeProblems, stackOfHandle } = await import('./run.mjs')
      const { spec, harness } = loadCheckout(
        join(
          checkout,
          'e2e',
          'tests',
          'platform',
          'dump-world',
          'sign-in.e2e.ts'
        )
      )
      const handoff = {
        version: 2,
        target: '',
        surface: 'web-chromium',
        devices: {},
        apps: {},
        browser: { daemon: 'e2e-run-x', placement: 'mac' },
        stack: stackOfHandle({
          origin: 'https://e2e-06.teamstation.org',
          faults: { url: 'https://e2e-06.teamstation.org/__e2e/', token: 't' },
          services: []
        }),
        secrets: {},
        aiBudgetUsd: 1,
        goldensDir: '/tmp/g',
        runDir: '/tmp/r',
        tools: {
          ffmpeg: '/d/ffmpeg',
          ffprobe: '/d/ffprobe',
          tesseract: '/d/tesseract.mjs'
        },
        settings: {
          mailbox: 'scotty@vtex.net',
          seats: {},
          seatCommand: '/d/testerSeat.sh',
          seatManifest: '/s/seat-manifest.json',
          judgeBudgetUsd: 1
        }
      }
      assert.deepEqual(handoffShapeProblems(handoff), [])
      assert.equal(
        harness.handoffProblem(harness.normalizedNeeds(spec), handoff),
        undefined
      )
      assert.equal(
        harness.handoffProblem(harness.normalizedNeeds(spec), {
          ...handoff,
          browser: undefined
        }),
        'no browser: the runner opened none for web-chromium'
      )
    }
  )
})
