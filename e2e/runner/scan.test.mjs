// What e2e/runner/ never holds: a native device tool (every device step goes
// through Mason), or a vault, keychain or 1Password call (the caller
// passes every secret). And the handoff the runner writes is the one this
// checkout's own harness (`../core/harness.ts`) reads.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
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

describe('e2e/runner', () => {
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

  it("writes a handoff, with no version, that this checkout's own harness accepts", async () => {
    const { HARNESS, loadCheckout, TEAMSTATION_ROOT } =
      await import('./load.mjs')
    const { handoffShapeProblems, stackOfHandle } = await import('./run.mjs')
    // The harness and the spec of the tree the runner is in: ../core/harness.ts, through its own sucrase.
    assert.equal(HARNESS, join(HERE, '..', 'core', 'harness.ts'))
    const { checkout, spec, harness } = loadCheckout(
      join(HERE, '..', 'tests', 'platform', 'dump-world', 'sign-in.e2e.ts')
    )
    assert.equal(checkout, TEAMSTATION_ROOT)
    assert.equal(spec.id, 'platform/dump-world/sign-in')
    assert.equal(harness.HARNESS_VERSION, undefined)
    const handoff = {
      target: '',
      surface: 'web-chromium',
      devices: {},
      apps: {},
      browser: {
        placement: 'mesh',
        device: 'browser-generic-1@node-m',
        features: [],
        version: 'Chrome/158.0.8127.0'
      },
      stack: {
        ...stackOfHandle({
          origin: 'https://pool-06.stacks.example.test',
          faults: {
            url: 'https://pool-06.stacks.example.test/__e2e/',
            token: 't'
          },
          services: []
        }),
        handle: '/s/pool-06.json'
      },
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
        mailbox: 'tester@example.test',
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
  })
})
