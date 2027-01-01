import { EventEmitter } from 'node:events'
import {
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { expect } from 'chai'
import { reporters } from 'mocha'

import ModelReporter from './modelReporter.cjs'
import {
  addAnswer,
  emptyUsage,
  install,
  meteredFetch,
  priceOf,
  textSoFar,
  tokensOf,
  usagesOf
} from './modelUsage.cjs'
import {
  casesText,
  chosenTests,
  MODEL_TESTS,
  modelConfig,
  runModels,
  settingsSecret,
  spendText
} from './testModels.mjs'

const TESS_MODELS = 'src/server/tess/tess.models.ts'
const NONE = { input: 0, output: 0, write5m: 0, write1h: 0, read: 0 }

describe('testModels', function () {
  let dir: string
  /** A config file with both keys, or without xAI's. */
  const configFile = (speech = true): string => {
    const file = join(dir, 'keys.json')
    writeFileSync(
      file,
      JSON.stringify({
        dictation: {
          ...(speech ? { apiKey: 'xai-test' } : {}),
          anthropic: { apiKey: 'sk-test' }
        }
      })
    )
    return file
  }

  beforeEach(function () {
    dir = mkdtempSync(join(tmpdir(), 'test-models-'))
  })

  afterEach(function () {
    rmSync(dir, { recursive: true, force: true })
  })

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

  it('runs each file with the config the environment names', function () {
    const seen: Array<{ file: string; env: Record<string, string> }> = []
    const keys = configFile()
    const result = runModels(
      { TS_DICTATION_CONFIG: keys },
      () => {
        throw new Error('not asked when the environment names a config')
      },
      (
        _node: string,
        args: string[],
        options: { env: Record<string, string> }
      ) => {
        seen.push({ file: args.at(-1) ?? '', env: options.env })
        const file = args.at(-1) ?? ''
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
    expect(seen.at(-1)?.env.TS_TESS_CONFIG).equals(keys)
    expect(result.code).equals(1)
    expect(result.lines.filter(line => line.startsWith('failed\t'))).lengthOf(1)
    expect(
      result.lines.filter(line => line.startsWith('passed-on-retry\t'))
    ).lengthOf(1)
    // Each attempt had files of its own to tell its cases and spend in.
    const paths = seen.map(run => run.env.TS_MODEL_USAGE)
    expect(new Set(paths).size).equals(paths.length)
  })

  it("reports each file's cases and spend, both attempts counted, and a total", function () {
    const spend = (usd: number): Record<string, unknown> => ({
      requests: 2,
      input: 100,
      output: 10,
      cacheWrite: 5,
      cacheRead: 50,
      usd,
      unpriced: []
    })
    let defenseRuns = 0
    const keys = configFile()
    const result = runModels(
      { TS_DICTATION_CONFIG: keys },
      () => null,
      (
        _node: string,
        args: string[],
        options: { env: Record<string, string> }
      ) => {
        const file = args.at(-1) ?? ''
        if (file.includes('promptCases')) return { status: 0 }
        const failing = file.includes('dictatedDefense') && ++defenseRuns === 1
        writeFileSync(options.env.TS_MODEL_USAGE, JSON.stringify(spend(0.01)))
        writeFileSync(
          options.env.TS_MODEL_CASES,
          JSON.stringify(
            failing
              ? { passed: 1, failed: 1, skipped: 0 }
              : { passed: 2, failed: 0, skipped: file.includes('tess') ? 1 : 0 }
          )
        )
        return { status: failing ? 1 : 0 }
      }
    )
    expect(result.code).equals(0)
    const defense = result.results.find(r => r.file.includes('dictatedDefense'))
    expect(defense?.outcome).equals('passed-on-retry')
    // The last attempt's cases; both attempts' spend.
    expect(defense?.cases).deep.equals({ passed: 2, failed: 0, skipped: 0 })
    expect(defense?.spend.requests).equals(4)
    expect(defense?.spend.usd).closeTo(0.02, 1e-9)
    const prompt = result.results.find(r => r.file.includes('promptCases'))
    expect(prompt?.cases).equals(null)
    expect(prompt?.spend.requests).equals(0)
    expect(result.lines[0]).equals(
      'passed-on-retry\tsrc/app/scoring/dictatedDefense.models.ts\texit 0\tcases 2/2\trequests 4, tokens in 200 out 20 cache-write 10 cache-read 100, $0.0200'
    )
    expect(result.lines.find(l => l.includes('tess'))).contains(
      'cases 2/2 (1 skipped)'
    )
    expect(result.lines.find(l => l.includes('promptCases'))).contains(
      'cases ?'
    )
    // Seven files spent, dictatedDefense twice: the total adds every attempt.
    expect(result.lines.at(-1)).equals(
      'total\trequests 16, tokens in 800 out 80 cache-write 40 cache-read 400, $0.0800'
    )
  })

  it('reports the recorded sentences skipped, never passed, without the xAI key, and still runs the rest', function () {
    const ran: string[] = []
    const run =
      (status: number) =>
      (_node: string, args: string[]): { status: number } => {
        ran.push(args.at(-1) ?? '')
        return { status }
      }
    const env = { TS_DICTATION_CONFIG: configFile(false) }
    const result = runModels(env, () => null, run(0))
    const recorded = 'src/server/dictation/recordedSpeech.models.ts'
    expect(result.code).equals(2)
    expect(ran).deep.equals(
      MODEL_TESTS.map(test => test.file).filter(file => file !== recorded)
    )
    expect(result.results.find(r => r.file === recorded)?.outcome).equals(
      'skipped'
    )
    expect(result.lines.find(line => line.includes(recorded))).match(
      /^skipped\t.*\tno xAI key/
    )
    // A failure is still a failure.
    expect(runModels(env, () => null, run(1)).code).equals(1)
  })

  it('runs one eval that --file names, and nothing for any other command line', function () {
    const file = 'src/server/recap/recap.models.ts'
    expect(chosenTests([])).equals(MODEL_TESTS)
    const [test, ...others] = chosenTests(['--file', file])
    expect(test.file).equals(file)
    expect(others).deep.equals([])
    for (const argv of [
      ['--file'],
      ['--file', 'src/server/recap/other.models.ts'],
      ['--file', file, '--again'],
      [file],
      ['--files', file],
      // Only Tess's cases can be asked of another model.
      ['--file', file, '--model', 'claude-demo-1'],
      ['--file', TESS_MODELS, '--model'],
      ['--file', TESS_MODELS, '--model', '--again'],
      ['--file', TESS_MODELS, '--model', 'claude-demo-1', 'more']
    ])
      expect(() => chosenTests(argv), argv.join(' ')).throws(
        'usage: npm run test.models'
      )
    const ran: Array<string | undefined> = []
    const result = runModels(
      { TS_DICTATION_CONFIG: '/keys/dictation.json' },
      () => null,
      (_node: string, args: string[]) => {
        ran.push(args.at(-1))
        return { status: 0 }
      },
      [test]
    )
    expect(ran).deep.equals([file])
    expect(result.results.map(each => each.file)).deep.equals([file])
    // With no key it alone is reported skipped.
    expect(
      runModels(
        {},
        () => null,
        () => ({ status: 0 }),
        [test]
      ).lines
    ).lengthOf(1)
  })

  it("asks Tess's cases of the model --model names", function () {
    const ran: string[][] = []
    const [test] = chosenTests([
      '--file',
      TESS_MODELS,
      '--model',
      'claude-demo-1'
    ])
    runModels(
      { TS_DICTATION_CONFIG: '/keys/dictation.json' },
      () => null,
      (_node: string, args: string[]) => {
        ran.push(args.slice(-3))
        return { status: 0 }
      },
      [test]
    )
    expect(ran).deep.equals([[TESS_MODELS, '--model', 'claude-demo-1']])
    // The list itself is as it was: the next run asks the default.
    expect(chosenTests(['--file', TESS_MODELS])[0]).not.have.property('extra')
  })

  it('names the models it could not price', function () {
    expect(casesText(null)).equals('cases ?')
    expect(casesText({ passed: 3, failed: 1, skipped: 0 })).equals('cases 3/4')
    expect(
      casesText({ passed: 0, failed: 0, skipped: 2, hooksFailed: 1 })
    ).equals('cases 0/0 (2 skipped, 1 hooks failed)')
    expect(
      spendText({
        requests: 1,
        input: 1,
        output: 1,
        cacheWrite: 0,
        cacheRead: 0,
        usd: 0.5,
        unpriced: ['claude-next']
      })
    ).equals(
      'requests 1, tokens in 1 out 1 cache-write 0 cache-read 0, $0.5000 + unpriced claude-next'
    )
  })

  it('lists every *.models.ts eval, each metered, the mocha ones with the case reporter', function () {
    expect(MODEL_TESTS.map(test => test.file).sort()).deep.equals(
      globSync('src/**/*.models.ts').sort()
    )
    for (const test of MODEL_TESTS) {
      expect(test.args.join(' ')).contains('-r ./scripts/modelUsage.cjs')
      if (test.args[0].endsWith('mocha.js'))
        expect(test.args.join(' ')).contains(
          '--reporter ./scripts/modelReporter.cjs'
        )
    }
  })

  it('loads no unit tests into an eval: nothing a *.models.ts reaches is a .test module', function () {
    const isTest = (path: string): boolean => /\.test\.[cm]?[jt]sx?$/.test(path)
    const resolve = (from: string, spec: string): string | null => {
      const base = join(dirname(from), spec)
      for (const path of [
        base,
        ...['.ts', '.tsx', '.js', '.cjs', '.mjs'].map(ext => base + ext),
        join(base, 'index.ts')
      ])
        if (existsSync(path) && statSync(path).isFile()) return path
      return null
    }
    for (const file of globSync('src/**/*.models.ts')) {
      const seen = new Set<string>([file])
      const queue = [file]
      const tests: string[] = []
      while (queue.length > 0) {
        const at = queue.shift()!
        for (const match of readFileSync(at, 'utf8').matchAll(
          /(?:from|import|require\()\s*'(\.[^']+)'/g
        )) {
          const path = resolve(at, match[1])
          if (path == null || seen.has(path)) continue
          seen.add(path)
          if (isTest(path)) tests.push(`${at} -> ${path}`)
          else queue.push(path)
        }
      }
      expect(tests, file).deep.equals([])
    }
  })

  it('writes the secret into a private config for the run and removes it', function () {
    const held: Record<string, string> = { anthropic: 'sk-test', speech: 'xai' }
    const config = modelConfig({}, name => held[name] ?? null)
    expect(config).not.equals(null)
    const written = config!.file
    expect(JSON.parse(readFileSync(written, 'utf8'))).deep.equals({
      dictation: { apiKey: 'xai', anthropic: { apiKey: 'sk-test' } }
    })
    expect(statSync(written).mode & 0o777).equals(0o600)
    config!.cleanup()
    expect(existsSync(written)).equals(false)
    const alone = modelConfig({}, name =>
      name === 'speech' ? null : 'sk-test'
    )
    expect(JSON.parse(readFileSync(alone!.file, 'utf8'))).deep.equals({
      dictation: { anthropic: { apiKey: 'sk-test' } }
    })
    alone!.cleanup()
    const result = runModels(
      {},
      () => 'sk-test',
      () => ({ status: 0 })
    )
    expect(result.code).equals(0)
    expect(written).match(/dictation\.json$/)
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
      JSON.stringify({ secrets: { anthropic: 'sk-test', speech: 'xai' } })
    )
    expect(settingsSecret({ TS_E2E_HANDOVER: handover }, 'speech')).equals(
      'xai'
    )
    expect(settingsSecret({ TS_E2E_HANDOVER: handover }, 'jev')).equals(null)
    expect(
      settingsSecret({ TS_E2E_HANDOVER: handover, E2E_LOCAL_SETTINGS: stray })
    ).equals('sk-test')
  })

  describe('modelUsage', function () {
    it("reads a JSON answer's usage, and a stream's last output count", function () {
      expect(
        tokensOf(
          usagesOf(
            JSON.stringify({
              usage: {
                input_tokens: 10,
                output_tokens: 3,
                cache_read_input_tokens: 7,
                cache_creation_input_tokens: 5,
                cache_creation: { ephemeral_1h_input_tokens: 2 }
              }
            }),
            'application/json'
          )
        )
      ).deep.equals({ input: 10, output: 3, write5m: 3, write1h: 2, read: 7 })
      const stream = [
        'event: message_start',
        `data: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 20, output_tokens: 1, cache_creation_input_tokens: 4, cache_read_input_tokens: 0 } } })}`,
        '',
        'data: not json',
        `data: ${JSON.stringify({ type: 'content_block_delta' })}`,
        `data: ${JSON.stringify({ type: 'message_delta', usage: { output_tokens: 9 } })}`,
        `data: ${JSON.stringify({ type: 'message_delta', usage: { output_tokens: 15 } })}`
      ].join('\n')
      expect(tokensOf(usagesOf(stream, 'text/event-stream'))).deep.equals({
        input: 20,
        output: 15,
        write5m: 4,
        write1h: 0,
        read: 0
      })
      // A stream's 1-hour writes are split in message_start alone; the last
      // message_delta tells only the total, which keeps that split.
      const hourly = [
        `data: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 2, output_tokens: 1, cache_creation_input_tokens: 70, cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 60 }, cache_read_input_tokens: 5 } } })}`,
        `data: ${JSON.stringify({ type: 'message_delta', usage: { input_tokens: 2, output_tokens: 30, cache_creation_input_tokens: 70, cache_read_input_tokens: 5 } })}`
      ].join('\n')
      expect(tokensOf(usagesOf(hourly, 'text/event-stream'))).deep.equals({
        input: 2,
        output: 30,
        write5m: 10,
        write1h: 60,
        read: 5
      })
      expect(usagesOf('not json', 'application/json')).deep.equals([])
      expect(tokensOf([null, 'x'])).deep.equals(NONE)
    })

    it("prices a request by its model, and Haiku by its prompt's length", function () {
      const million = { ...NONE, input: 1e6, output: 1e6 }
      expect(priceOf('claude-sonnet-5-5', million)).closeTo(12, 1e-9)
      expect(priceOf('claude-opus-5-5', million)).closeTo(24, 1e-9)
      expect(priceOf('claude-sonnet-5-6', million)).closeTo(12, 1e-9)
      expect(
        priceOf('claude-sonnet-5-6', {
          ...NONE,
          write5m: 1e6,
          write1h: 1e6,
          read: 1e6
        })
      ).closeTo(2.5 + 4 + 0.1, 1e-9)
      expect(
        priceOf('claude-haiku-5-5', {
          input: 50000,
          output: 1000,
          write5m: 10000,
          write1h: 10000,
          read: 20000
        })
      ).closeTo(
        (50000 * 0.1 +
          1000 * 0.5 +
          10000 * 0.125 +
          10000 * 0.2 +
          20000 * 0.01) /
          1e6,
        1e-12
      )
      // Cache reads count toward the prompt: over 100,000 is the higher tier.
      expect(
        priceOf('claude-haiku-5-5', { ...NONE, input: 1, read: 100000 })
      ).closeTo((1 * 0.5 + 100000 * 0.05) / 1e6, 1e-12)
      expect(priceOf('claude-next', million)).equals(null)
      const total = emptyUsage()
      addAnswer(total, 'claude-next', million)
      addAnswer(total, 'claude-next', million)
      addAnswer(total, 'claude-sonnet-5-5', { ...NONE, write5m: 2, read: 3 })
      expect(total.unpriced).deep.equals(['claude-next'])
      expect(total.requests).equals(3)
      expect(total.cacheWrite).equals(2)
      expect(total.cacheRead).equals(3)
    })

    it('counts Messages answers only, and hands the caller the response unread', async function () {
      const answers: Record<string, Response> = {
        'https://api.example/v1/messages': new Response(
          JSON.stringify({ usage: { input_tokens: 1e6, output_tokens: 0 } }),
          { headers: { 'content-type': 'application/json' } }
        ),
        'https://api.example/v1/messages?beta=true': new Response(
          JSON.stringify({ usage: { input_tokens: 0, output_tokens: 1e6 } }),
          { headers: { 'content-type': 'application/json' } }
        ),
        'https://api.example/v1/models': new Response('{}'),
        'http://127.0.0.1:4000/api/v1/me/tess/messages': new Response(
          JSON.stringify({ ok: true }),
          { headers: { 'content-type': 'application/json' } }
        ),
        'https://api.example/v1/refused/messages': new Response('{}', {
          status: 429
        })
      }
      const total = emptyUsage()
      let saved = 0
      const metered = meteredFetch(
        async (url: string) => answers[url],
        total,
        () => {
          saved += 1
        }
      )
      const body = JSON.stringify({ model: 'claude-sonnet-5-5' })
      const first = await metered('https://api.example/v1/messages', {
        method: 'POST',
        body
      })
      expect(await first.json()).deep.equals({
        usage: { input_tokens: 1e6, output_tokens: 0 }
      })
      await metered(new URL('https://api.example/v1/messages?beta=true'), {
        method: 'post',
        body: 'not json'
      })
      await metered('https://api.example/v1/models', { method: 'POST', body })
      // An app's own route ending in /messages answers no usage: not counted.
      await metered('http://127.0.0.1:4000/api/v1/me/tess/messages', {
        method: 'POST',
        body: '{}'
      })
      await metered('https://api.example/v1/refused/messages', {
        method: 'POST',
        body
      })
      await metered('https://api.example/v1/messages', undefined)
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(total.requests).equals(2)
      expect(total.usd).closeTo(2, 1e-9)
      expect(total.unpriced).deep.equals(['unknown'])
      expect(saved).equals(2)
    })

    it('counts the usage of an answer cut off partway, as far as it came', async function () {
      let cut = (): void => {}
      const start = `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 1e6, output_tokens: 1 } } })}\n\n`
      const total = emptyUsage()
      const metered = meteredFetch(
        async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode(start))
                cut = () => {
                  controller.error(new Error('deadline'))
                }
              }
            }),
            { headers: { 'content-type': 'text/event-stream' } }
          ),
        total,
        () => {}
      )
      const response = await metered('https://api.example/v1/messages', {
        method: 'POST',
        body: JSON.stringify({ model: 'claude-sonnet-5-5' })
      })
      await new Promise(resolve => setTimeout(resolve, 10))
      cut()
      await response.text().catch(() => '')
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(total.requests).equals(1)
      expect(total.input).equals(1e6)
      expect(total.usd).closeTo(2.00001, 1e-9)
      expect(await textSoFar(new Response(null))).equals('')
    })

    it('meters the global fetch only when TS_MODEL_USAGE names a file', async function () {
      const target = {
        fetch: async () =>
          new Response(JSON.stringify({ usage: { input_tokens: 4 } }))
      }
      const proc = { exit: (_code?: number) => {} }
      expect(install({}, target, proc)).equals(null)
      expect(install({ TS_MODEL_USAGE: join(dir, 'u.json') }, {}, proc)).equals(
        null
      )
      const file = join(dir, 'usage.json')
      const total = install({ TS_MODEL_USAGE: file }, target, proc)
      expect(JSON.parse(readFileSync(file, 'utf8')).requests).equals(0)
      await target.fetch('https://api.example/v1/messages', {
        method: 'POST',
        body: JSON.stringify({ model: 'claude-haiku-5-5' })
      })
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(total?.input).equals(4)
      expect(JSON.parse(readFileSync(file, 'utf8')).input).equals(4)
    })

    it('makes an exit wait for an answer still being read, so its spend is kept', async function () {
      let finish = (): void => {}
      const target = {
        fetch: async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                finish = () => {
                  controller.enqueue(
                    new TextEncoder().encode(
                      JSON.stringify({ usage: { input_tokens: 6 } })
                    )
                  )
                  controller.close()
                }
              }
            })
          )
      }
      const exits: Array<number | undefined> = []
      const proc = {
        exit: (code?: number) => {
          exits.push(code)
        }
      }
      const file = join(dir, 'late.json')
      install({ TS_MODEL_USAGE: file }, target, proc)
      await target.fetch('https://api.example/v1/messages', {
        method: 'POST',
        body: JSON.stringify({ model: 'claude-haiku-5-5' })
      })
      proc.exit(3)
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(exits).deep.equals([])
      finish()
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(exits).deep.equals([3])
      expect(JSON.parse(readFileSync(file, 'utf8')).input).equals(6)
      proc.exit(0)
      expect(exits).deep.equals([3, 0])
    })
  })

  describe('modelReporter', function () {
    const log = reporters.Base.consoleLog

    beforeEach(function () {
      reporters.Base.consoleLog = () => {}
    })

    afterEach(function () {
      reporters.Base.consoleLog = log
      delete process.env.TS_MODEL_CASES
    })

    const fakeRunner = (): EventEmitter & { stats: Record<string, number> } =>
      Object.assign(new EventEmitter(), {
        stats: { passes: 3, failures: 1, pending: 2, tests: 6, duration: 5 }
      })

    it("writes the run's cases to TS_MODEL_CASES when it ends", function () {
      const file = join(dir, 'cases.json')
      process.env.TS_MODEL_CASES = file
      const runner = fakeRunner()
      expect(new ModelReporter(runner, {})).instanceOf(reporters.Spec)
      const test = {
        title: 'a case',
        fullTitle: () => 'a case',
        titlePath: () => ['a case'],
        slow: () => 75,
        duration: 1,
        parent: { titlePath: () => [] }
      }
      runner.emit('pass', test)
      runner.emit('pass', test)
      runner.emit('fail', test, new Error('no'))
      // A failed hook is no case: it is counted on its own.
      runner.emit(
        'fail',
        { ...test, type: 'hook', title: '"before all" hook' },
        new Error('hook')
      )
      runner.emit('pending', test)
      runner.emit('end')
      expect(JSON.parse(readFileSync(file, 'utf8'))).deep.equals({
        passed: 2,
        failed: 1,
        skipped: 1,
        hooksFailed: 1
      })
    })

    it('writes nothing without TS_MODEL_CASES', function () {
      const runner = fakeRunner()
      expect(new ModelReporter(runner, {})).instanceOf(reporters.Spec)
      runner.emit('end')
      expect(globSync(join(dir, '*'))).deep.equals([])
    })
  })
})
