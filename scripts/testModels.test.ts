import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'

import {
  MODEL_TESTS,
  modelConfig,
  runModels,
  selectModels,
  settingsSecret,
  usageLine
} from './testModels.mjs'

describe('testModels', function () {
  let dir: string

  beforeEach(function () {
    dir = mkdtempSync(join(tmpdir(), 'test-models-'))
  })

  afterEach(function () {
    rmSync(dir, { recursive: true, force: true })
  })

  const FIVE = [
    'src/app/scoring/dictatedDefense.models.ts',
    'src/app/scoring/dictatedDistance.models.ts',
    'src/app/scoring/dictatedFieldersChoice.models.ts',
    'src/app/scoring/dictatedForcePlays.models.ts',
    'src/server/dictation/promptCases.models.ts'
  ]

  it('reports every model file skipped when there is no key, and exits 2', function () {
    const ran: string[] = []
    const result = runModels(
      {},
      () => null,
      () => {
        ran.push('ran')
        return { status: 0 }
      }
    )
    expect(result.code).equals(2)
    expect(ran).deep.equals([])
    expect(result.lines).lengthOf(MODEL_TESTS.length)
    for (const line of result.lines) expect(line).match(/^skipped\t/)
  })

  it('skips the named files without the handed secret even with TS_DICTATION_CONFIG set, and exits 2', function () {
    const ran: string[] = []
    const result = runModels(
      { TS_DICTATION_CONFIG: '/keys/dictation.json' },
      () => null,
      () => {
        ran.push('ran')
        return { status: 0 }
      },
      FIVE
    )
    expect(result.code).equals(2)
    expect(ran).deep.equals([])
    expect(result.lines.map(line => line.split('\t').slice(0, 2))).deep.equals(
      FIVE.map(file => ['skipped', file])
    )
  })

  it('runs only the named files with the handed secret (never Tess), an exit-0 file reading passed', function () {
    const seen: Array<{
      file: string
      env: Record<string, string | undefined>
    }> = []
    const result = runModels(
      { TS_DICTATION_CONFIG: '/keys/dictation.json', KEEP: 'kept' },
      () => 'sk-test',
      (
        _node: string,
        args: string[],
        options: { env: Record<string, string | undefined> }
      ) => {
        seen.push({ file: args.at(-1) ?? '', env: options.env })
        return { status: 0 }
      },
      FIVE
    )
    expect(seen.map(run => run.file)).deep.equals(FIVE)
    expect(seen.some(run => run.file.includes('tess'))).equals(false)
    for (const run of seen) {
      expect(run.env.TS_DICTATION_CONFIG).equals(undefined)
      expect(run.env.TS_TESS_CONFIG).equals(undefined)
      expect(run.env.KEEP).equals('kept')
      expect(run.env.TS_MODEL_USAGE).match(/usage\.json$/)
    }
    expect(result.code).equals(0)
    expect(result.lines.slice(0, 5)).deep.equals(
      FIVE.map(file => `passed\t${file}\texit 0`)
    )
    expect(result.lines.at(-1)).equals('usage\t0 in, 0 out tokens')
  })

  it('exits 1 for a name that is no model test, running nothing', function () {
    const ran: string[] = []
    const result = runModels(
      {},
      () => 'sk-test',
      () => {
        ran.push('ran')
        return { status: 0 }
      },
      [FIVE[0], 'src/server/dictation/promptCases.integration.ts']
    )
    expect(result).deep.equals({
      code: 1,
      lines: ['No model test src/server/dictation/promptCases.integration.ts']
    })
    expect(ran).deep.equals([])
  })

  it('runs every file with no names, retrying a failure, and hands Tess a config written from the secret', function () {
    const seen: Array<{
      file: string
      env: Record<string, string | undefined>
    }> = []
    const result = runModels(
      {},
      () => 'sk-test',
      (
        _node: string,
        args: string[],
        options: { env: Record<string, string | undefined> }
      ) => {
        const file = args.at(-1) ?? ''
        seen.push({ file, env: options.env })
        // The usage file the suites sum into.
        writeFileSync(
          options.env.TS_MODEL_USAGE ?? '',
          JSON.stringify({ input: seen.length * 10, output: seen.length })
        )
        // promptCases fails both times; dictatedDefense fails once, then passes.
        if (file.includes('promptCases')) return { status: 1 }
        if (file.includes('dictatedDefense'))
          return {
            status: seen.filter(run => run.file === file).length === 1 ? 1 : 0
          }
        return { status: 0 }
      }
    )
    // Each failed file ran a second time, right after the first.
    expect(seen.map(run => run.file)).deep.equals(
      MODEL_TESTS.flatMap(({ file }) =>
        file.includes('promptCases') || file.includes('dictatedDefense')
          ? [file, file]
          : [file]
      )
    )
    expect(seen.at(-1)?.env.TS_TESS_CONFIG).match(/dictation\.json$/)
    expect(result.code).equals(1)
    expect(result.lines.filter(line => line.startsWith('failed\t'))).lengthOf(1)
    expect(
      result.lines.filter(line => line.startsWith('passed-on-retry\t'))
    ).lengthOf(1)
    expect(result.lines.at(-1)).equals(
      `usage\t${String(seen.length * 10)} in, ${String(seen.length)} out tokens`
    )
  })

  it('writes the secret into a private config and removes it', function () {
    const config = modelConfig('sk-test')
    expect(JSON.parse(readFileSync(config.file, 'utf8'))).deep.equals({
      dictation: { anthropic: { apiKey: 'sk-test' } }
    })
    expect(statSync(config.file).mode & 0o777).equals(0o600)
    config.cleanup()
    expect(existsSync(config.file)).equals(false)
  })

  it('selects by file and reads an unreadable usage file as zero', function () {
    expect(selectModels([FIVE[4]]).tests?.map(test => test.file)).deep.equals([
      FIVE[4]
    ])
    const usage = join(dir, 'usage.json')
    writeFileSync(usage, '{')
    expect(usageLine(usage)).equals('usage\t0 in, 0 out tokens')
    expect(usageLine(join(dir, 'none.json'))).equals(
      'usage\t0 in, 0 out tokens'
    )
  })

  it('reads the anthropic secret from the handover, never a local.json', function () {
    const handover = join(dir, 'handover.json')
    const stray = join(dir, 'local.json')
    const secrets = join(dir, 'secrets.json')
    writeFileSync(secrets, JSON.stringify({ anthropic: 'sk-stray' }))
    writeFileSync(stray, JSON.stringify({ secretsFile: secrets }))
    const home = join(dir, 'home')
    mkdirSync(join(home, '.config', 'teamstation-e2e'), { recursive: true })
    writeFileSync(
      join(home, '.config', 'teamstation-e2e', 'local.json'),
      JSON.stringify({ secretsFile: secrets })
    )
    expect(settingsSecret({ E2E_LOCAL_SETTINGS: stray, HOME: home })).equals(
      null
    )
    expect(settingsSecret({ TS_E2E_HANDOVER: handover })).equals(null)
    writeFileSync(handover, JSON.stringify({ target: '' }))
    expect(settingsSecret({ TS_E2E_HANDOVER: handover })).equals(null)
    writeFileSync(handover, JSON.stringify({ secrets: { anthropic: '' } }))
    expect(settingsSecret({ TS_E2E_HANDOVER: handover })).equals(null)
    writeFileSync(
      handover,
      JSON.stringify({ secrets: { anthropic: 'sk-test' } })
    )
    expect(
      settingsSecret({ TS_E2E_HANDOVER: handover, E2E_LOCAL_SETTINGS: stray })
    ).equals('sk-test')
  })
})
