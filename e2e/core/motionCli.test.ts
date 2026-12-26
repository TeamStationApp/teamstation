import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  exitCode,
  type JobBrowser,
  type JobPage,
  launchError,
  launchOptions,
  needsBrowser,
  parseArgs,
  refusal,
  runJob,
  SETUP,
  summaryOf,
  UNCHANGED,
  unsettled
} from './motionCli'

const viewport = { width: 402, height: 874 }

type Frames = Array<{ t: number; boxes: Record<string, number[]> }>

/**
 * A browser whose pages answer each `stop()` with the next of `stops` (the
 * last one repeats): by default `a` snaps (`moves`), or eases a few pixels.
 * Its contexts are numbered in the log as they are created. `extra` joins
 * each page.
 */
function fakeBrowser(
  moves: boolean,
  stops: Frames[] = [
    [
      { t: -10, boxes: { a: [0, 500, 10, 10, 1, 1] } },
      { t: 10, boxes: { a: [0, moves ? 100 : 496, 10, 10, 1, 1] } },
      { t: 30, boxes: { a: [0, moves ? 100 : 492, 10, 10, 1, 1] } }
    ]
  ],
  extra: object = {}
): { browser: JobBrowser; log: string[] } {
  const log: string[] = []
  let stopped = 0
  let contexts = 0
  const newPage = async (context: number): Promise<JobPage> => {
    const page = {
      goto: async (url: string) => log.push(`goto ${url} in ${context}`),
      setViewport: async (v: object) =>
        log.push(`viewport ${JSON.stringify(v)}`),
      emulateMediaFeatures: async (f: Array<{ value: string }>) =>
        log.push(`media ${f[0].value}`),
      close: async () => log.push('close page'),
      evaluate: async (script: string) => {
        if (script === 'performance.now()') return 0
        if (script === 'window.__motion.quietFor()') return 1000
        if (script === 'window.__motion.stop()')
          return {
            frames: stops[Math.min(stopped++, stops.length - 1)],
            tracks: { a: { label: 'a', text: false } },
            viewport
          }
        return undefined
      },
      ...extra
    }
    return page as unknown as JobPage
  }
  const browser: JobBrowser = {
    createBrowserContext: async () => {
      const context = ++contexts
      return {
        newPage: async () => await newPage(context),
        close: async () => log.push(`close ${context}`)
      }
    },
    close: async () => undefined
  }
  return { browser, log }
}

describe('motionCli', () => {
  it('runs each step in each mode and reports its flags', async () => {
    const { browser, log } = fakeBrowser(true)
    const lines: string[] = []
    const out = mkdtempSync(join(tmpdir(), 'motion-job-'))
    const results = await runJob(
      {
        url: 'http://localhost/x',
        quietMs: 0,
        setup: async () => log.push('setup'),
        steps: [
          {
            label: 'remove',
            prepare: async () => log.push('prepare'),
            act: async () => log.push('act')
          },
          {
            label: 'only reduced',
            modes: ['reduced'],
            act: async () => log.push('act2')
          }
        ]
      },
      browser,
      out,
      ['motion', 'reduced'],
      line => lines.push(line)
    )
    expect(
      results.map(r => `${r.mode} ${r.label} ${r.report?.flags.length}`)
    ).to.deep.equal([
      'motion remove 1',
      'reduced remove 1',
      'reduced only reduced 1'
    ])
    expect(log.filter(l => l.startsWith('media'))).to.deep.equal([
      'media no-preference',
      'media reduce'
    ])
    expect(log).to.include(`viewport ${JSON.stringify(viewport)}`)
    // Each mode in a fresh browser context, closed after its steps.
    expect(log.filter(l => /^(goto|close)/.test(l))).to.deep.equal([
      'goto http://localhost/x in 1',
      'close 1',
      'goto http://localhost/x in 2',
      'close 2'
    ])
    expect(lines[0]).to.match(
      /^FLAG motion {2}remove: snap: a's top jumped 400 px/
    )
    expect(exitCode(results)).to.equal(1)
  })

  it('draws a clean step’s strip only for a job that asks for one', async () => {
    for (const stripAlways of [true, undefined]) {
      // One screencast frame, and no page to draw a strip of it on.
      const { browser } = fakeBrowser(false, undefined, {
        createCDPSession: async () => {
          let give: (event: object) => void = () => undefined
          return {
            on: (_name: string, handler: typeof give) => {
              give = handler
            },
            send: async (method: string) => {
              if (method === 'Page.startScreencast')
                give({
                  data: '',
                  sessionId: 1,
                  metadata: { timestamp: Date.now() / 1000 + 0.05 }
                })
            },
            detach: async () => undefined
          }
        },
        browser: () => ({
          newPage: async () => {
            throw new Error('asked for a strip')
          }
        })
      })
      const out = mkdtempSync(join(tmpdir(), 'motion-job-'))
      const [result] = await runJob(
        {
          url: 'u',
          quietMs: 0,
          stripAlways,
          steps: [{ label: 'still', act: async () => undefined }]
        },
        browser,
        out,
        ['motion'],
        () => undefined
      )
      expect(result.report?.flags).to.deep.equal([])
      expect(result.report?.stripError).to.equal(
        stripAlways === true ? 'asked for a strip' : undefined
      )
    }
  })

  it('says in its line and its summary when the page never went still', async () => {
    const { browser } = fakeBrowser(false)
    const lines: string[] = []
    const out = mkdtempSync(join(tmpdir(), 'motion-job-'))
    // No time to settle: both waits give up at once.
    const results = await runJob(
      {
        url: 'u',
        maxMs: 0,
        steps: [{ label: 'spin', act: async () => undefined }]
      },
      browser,
      out,
      ['motion'],
      line => lines.push(line)
    )
    expect(lines[0]).to.equal(
      'ok   motion  spin: 3 frames, clean (never settled before or after the action: its first or last frame may be mid-motion)'
    )
    expect(summaryOf(results)).to.deep.equal([
      {
        mode: 'motion',
        label: 'spin',
        error: undefined,
        flags: 0,
        settled: { before: false, after: false },
        changed: true,
        report: join(out, 'motion', 'spin-motion.json'),
        strip: undefined
      }
    ])
    const report = results[0].report!
    const said = (before: boolean, after: boolean): string =>
      unsettled({ ...report, settled: { before, after } })
    expect(said(true, true)).to.equal('')
    expect(said(false, true)).to.match(/never settled before the action:/)
    expect(said(true, false)).to.match(/never settled after the action:/)
  })

  it('passes a clean job and reports a step that throws', async () => {
    const { browser } = fakeBrowser(false)
    const lines: string[] = []
    const out = mkdtempSync(join(tmpdir(), 'motion-job-'))
    const clean = await runJob(
      {
        url: 'u',
        viewport,
        quietMs: 0,
        steps: [{ label: 'ok', act: async () => undefined }]
      },
      browser,
      out,
      ['motion'],
      line => lines.push(line)
    )
    expect(exitCode(clean)).to.equal(0)
    expect(lines[0]).to.match(/^ok {3}motion {2}ok: 3 frames, clean/)
    const broken = await runJob(
      {
        url: 'u',
        quietMs: 0,
        steps: [
          {
            label: 'bad',
            act: async () => {
              throw new Error('no button')
            }
          }
        ]
      },
      browser,
      out,
      ['motion'],
      line => lines.push(line)
    )
    expect(broken[0].error).to.equal('no button')
    expect(exitCode(broken)).to.equal(2)
    const thrown = await runJob(
      {
        url: 'u',
        quietMs: 0,
        steps: [
          {
            label: 'bad',
            act: async () => {
              throw 'plain' // eslint-disable-line @typescript-eslint/only-throw-error
            }
          }
        ]
      },
      browser,
      out,
      ['motion'],
      line => lines.push(line)
    )
    expect(thrown[0].error).to.equal('plain')
  })

  it('reports a step whose action changed nothing as an error, not clean', async () => {
    const still = { a: [0, 500, 10, 10, 1, 1] }
    const { browser } = fakeBrowser(false, [
      [
        { t: -10, boxes: still },
        { t: 10, boxes: still },
        { t: 30, boxes: still }
      ]
    ])
    const lines: string[] = []
    const results = await runJob(
      {
        url: 'u',
        quietMs: 0,
        steps: [{ label: 'tap the disabled save', act: async () => undefined }]
      },
      browser,
      mkdtempSync(join(tmpdir(), 'motion-job-')),
      ['motion'],
      line => lines.push(line)
    )
    expect(results[0].error).to.equal(UNCHANGED)
    expect(results[0].report?.changed).to.equal(false)
    expect(lines).to.deep.equal([
      `ERR  motion  tap the disabled save: ${UNCHANGED}, 3 frames`
    ])
    expect(summaryOf(results)[0]).to.include({
      error: UNCHANGED,
      changed: false
    })
    expect(exitCode(results)).to.equal(2)
  })

  it('calls a one-frame exit an exit snap when an earlier step entered with frames', async () => {
    const { browser } = fakeBrowser(false, [
      [
        { t: -10, boxes: {} },
        { t: 10, boxes: { a: [0, 100, 10, 10, 0.3, 1] } },
        { t: 30, boxes: { a: [0, 100, 10, 10, 0.8, 1] } },
        { t: 50, boxes: { a: [0, 100, 10, 10, 1, 1] } }
      ],
      [
        { t: -10, boxes: { a: [0, 100, 10, 10, 1, 1] } },
        { t: 10, boxes: {} }
      ]
    ])
    const results = await runJob(
      {
        url: 'u',
        quietMs: 0,
        steps: [
          { label: 'open', act: async () => undefined },
          { label: 'close', act: async () => undefined }
        ]
      },
      browser,
      mkdtempSync(join(tmpdir(), 'motion-job-')),
      ['motion'],
      () => undefined
    )
    expect(results.map(r => r.report?.flags.map(f => f.kind))).to.deep.equal([
      [],
      ['exit-snap']
    ])
  })

  it('reports a page it could not set up and still runs the other mode', async () => {
    const { browser, log } = fakeBrowser(false)
    const lines: string[] = []
    let opened = 0
    const results = await runJob(
      {
        url: 'u',
        quietMs: 0,
        setup: async () => {
          if (opened++ === 0) throw new Error('sign-in failed')
        },
        steps: [{ label: 'ok', act: async () => undefined }]
      },
      browser,
      mkdtempSync(join(tmpdir(), 'motion-job-')),
      ['motion', 'reduced'],
      line => lines.push(line)
    )
    expect(
      results.map(r => `${r.mode} ${r.label} ${r.error ?? 'ran'}`)
    ).to.deep.equal([`motion ${SETUP} sign-in failed`, 'reduced ok ran'])
    expect(lines[0]).to.equal(`ERR  motion  ${SETUP}: sign-in failed`)
    // The failed mode's context is closed at once, the other's after its steps.
    expect(log.filter(l => l.startsWith('close'))).to.deep.equal([
      'close 1',
      'close 2'
    ])
    expect(exitCode(results)).to.equal(2)
  })

  it('reads its arguments', () => {
    const a = parseArgs(['job.ts', '--out', 'o', '--mode', 'reduced'])
    expect(a).to.deep.equal({
      job: resolve('job.ts'),
      out: resolve('o'),
      modes: ['reduced']
    })
    expect(parseArgs(['job.ts']).modes).to.deep.equal(['motion', 'reduced'])
    expect(parseArgs(['job.ts']).out).to.match(/motion-check\//)
    expect(() => parseArgs([])).to.throw(/usage/)
    expect(() => parseArgs(['a', 'b'])).to.throw(/unexpected argument b/)
    expect(() => parseArgs(['a', '--mode', 'x'])).to.throw(
      /--mode is motion, reduced or both/
    )
  })

  it('refuses a Mac unless overridden', () => {
    expect(refusal('darwin', {})).to.match(/runs on a test machine/)
    expect(refusal('darwin', { MOTION_CHECK_LOCAL: '1' })).to.equal(null)
    expect(refusal('linux', {})).to.equal(null)
  })

  it('launches without the sandbox only as root or when asked', () => {
    expect(launchOptions(0, {}).args).to.deep.equal(['--no-sandbox'])
    expect(launchOptions(501, {}).args).to.deep.equal([])
    expect(
      launchOptions(501, { MOTION_CHECK_NO_SANDBOX: '1' }).args
    ).to.deep.equal(['--no-sandbox'])
    expect(
      launchOptions(501, { MOTION_CHECK_NO_SANDBOX: '0' }).args
    ).to.deep.equal([])
    expect(launchOptions(undefined, {}).headless).to.equal(true)
  })

  it('names the sandbox opt-in in a launch error about the sandbox', () => {
    expect(launchError('No usable sandbox!')).to.equal(
      'No usable sandbox! (MOTION_CHECK_NO_SANDBOX=1 runs Chrome without its sandbox)'
    )
    expect(launchError('Failed to launch')).to.equal('Failed to launch')
  })

  it('installs Chrome only when it is missing and none is named', () => {
    expect(needsBrowser('/x/chrome', () => false, {})).to.equal(true)
    expect(needsBrowser('/x/chrome', () => true, {})).to.equal(false)
    expect(
      needsBrowser('/x/chrome', () => false, {
        PUPPETEER_EXECUTABLE_PATH: '/y'
      })
    ).to.equal(false)
  })
})
