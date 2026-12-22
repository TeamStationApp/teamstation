import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { MaestroDevice } from './maestro'
import {
  evalBody,
  evalValue,
  exitCode,
  type JobBrowser,
  LEASE_SEC,
  masonBrowser,
  masonMotionPage,
  type Media,
  NO_REDUCED_MOTION,
  parseArgs,
  runJob,
  SETUP,
  stripOf,
  summaryOf,
  UNCHANGED,
  unsettled
} from './motionCli'

const viewport = { width: 402, height: 874 }

type Frames = Array<{ t: number; boxes: Record<string, number[]> }>

/**
 * A browser whose pages answer each `stop()` with the next of `stops` (the
 * last one repeats): by default `a` snaps (`moves`), or eases a few pixels.
 * Its sessions are numbered in the log as they are opened; `refuse` names
 * a mode it cannot run.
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
  refuse?: 'motion' | 'reduced'
): { browser: JobBrowser; log: string[] } {
  const log: string[] = []
  let stopped = 0
  let sessions = 0
  const evaluate = async (script: string): Promise<unknown> => {
    if (script === 'performance.now()') return 0
    if (script === 'window.__motion.quietFor()') return 1000
    if (script === 'window.__motion.stop()')
      return {
        frames: stops[Math.min(stopped++, stops.length - 1)],
        tracks: { a: { label: 'a', text: false } },
        viewport
      }
    return undefined
  }
  const browser: JobBrowser = {
    cannotRun: mode => (mode === refuse ? `no ${mode} here` : null),
    open: async (mode, page) => {
      const session = ++sessions
      log.push(
        `open ${mode} ${page.url} ${JSON.stringify(page.viewport)} as ${session}`
      )
      return {
        page: { device: {} as unknown as MaestroDevice, evaluate },
        motion: { evaluate },
        close: async () => log.push(`close ${session}`)
      }
    }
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
        url: 'https://example.test/x',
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
    // Each mode in a fresh browser at the default viewport, closed after its steps.
    expect(log.filter(l => /^(open|close)/.test(l))).to.deep.equal([
      `open motion https://example.test/x ${JSON.stringify(viewport)} as 1`,
      'close 1',
      `open reduced https://example.test/x ${JSON.stringify(viewport)} as 2`,
      'close 2'
    ])
    expect(lines[0]).to.match(
      /^FLAG motion {2}remove: snap: a's top jumped 400 px/
    )
    expect(exitCode(results)).to.equal(1)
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

  it('fails each step of a mode the browser cannot run, unrun and never clean', async () => {
    const { browser, log } = fakeBrowser(false, undefined, 'reduced')
    const lines: string[] = []
    const results = await runJob(
      {
        url: 'u',
        quietMs: 0,
        steps: [
          { label: 'open', act: async () => undefined },
          {
            label: 'only motion',
            modes: ['motion'],
            act: async () => undefined
          },
          { label: 'close', act: async () => undefined }
        ]
      },
      browser,
      mkdtempSync(join(tmpdir(), 'motion-job-')),
      ['motion', 'reduced'],
      line => lines.push(line)
    )
    expect(
      results.map(r => `${r.mode} ${r.label} ${r.error ?? 'ran'}`)
    ).to.deep.equal([
      'motion open ran',
      'motion only motion ran',
      'motion close ran',
      'reduced open no reduced here',
      'reduced close no reduced here'
    ])
    expect(lines.slice(3)).to.deep.equal([
      'ERR  reduced open: no reduced here',
      'ERR  reduced close: no reduced here'
    ])
    // No browser is opened for the mode that cannot run.
    expect(log.filter(l => l.startsWith('open'))).to.have.length(1)
    expect(exitCode(results)).to.equal(2)
  })

  it('wraps a script for evalBrowserScript and reads its value back', () => {
    expect(evalBody(' window.__motion.stop(); ')).to.equal(
      'return JSON.stringify({ v: await (\nwindow.__motion.stop()\n) })'
    )
    expect(evalValue({ data: '{"v":{"a":1}}' })).to.deep.equal({ a: 1 })
    expect(evalValue({ data: '{}' })).to.equal(undefined)
    expect(evalValue({ data: '' })).to.equal(undefined)
    expect(evalValue({})).to.equal(undefined)
  })

  it('reads the frames and label of the strip checkMotion asks for', () => {
    const jpeg = Buffer.from('jpeg').toString('base64')
    const html = `<html><body><div style="padding:4px">a &lt; b &amp; c</div><div style="display:flex"><figure><img src="data:image/jpeg;base64,${jpeg}"><figcaption>-16 ms</figcaption></figure><figure><img src="data:image/jpeg;base64,${jpeg}"><figcaption>33 ms</figcaption></figure></div></body></html>`
    const strip = stripOf(html)
    expect(strip.label).to.equal('a < b & c')
    expect(strip.frames.map(f => [f.caption, f.jpeg.toString()])).to.deep.equal(
      [
        ['-16 ms', 'jpeg'],
        ['33 ms', 'jpeg']
      ]
    )
    expect(stripOf('<p>none</p>')).to.deep.equal({ label: '', frames: [] })
  })

  /** A Mason device that logs its commands and answers a recording and a script. */
  function fakeDevice(log: string[], fail?: string): MaestroDevice {
    return {
      evalBrowserScript: async (body: string) => {
        log.push(`eval ${body.includes('performance.now()') ? 'now' : 'other'}`)
        return { data: '{"v":7}' }
      },
      startRecording: async (name: string) => log.push(`record ${name}`),
      stopRecording: async () => {
        log.push('stop')
        return { data: { path: 'recordings/motion-1.mp4', frames: 2 } }
      },
      artifact: async (path: string) => {
        log.push(`fetch ${path}`)
        return Buffer.from('mp4')
      },
      openLink: async (url: string) => {
        log.push(`open ${url}`)
        if (fail === 'open') throw new Error('page failed to load')
      },
      release: async () => log.push('release')
    } as unknown as MaestroDevice
  }

  it('samples a Mason browser over evalBrowserScript, with a recording for the screencast and strips by ffmpeg', async () => {
    const log: string[] = []
    const scratch = mkdtempSync(join(tmpdir(), 'motion-mason-'))
    const media: Media = {
      frames: mp4 => {
        log.push(`decode ${mp4 === join(scratch, 'motion-1.mp4')}`)
        return [
          { ms: 0, jpeg: Buffer.from('f0') },
          { ms: 40, jpeg: Buffer.from('f1') }
        ]
      },
      strip: (file, label, frames) =>
        log.push(
          `strip ${file} ${label} ${frames.map(f => f.caption).join(',')}`
        )
    }
    const page = masonMotionPage(fakeDevice(log), media, scratch, () => 1000)
    expect(await page.evaluate('performance.now()')).to.equal(7)
    const cdp = await page.createCDPSession!()
    const frames: Array<{ data: string; timestamp?: number }> = []
    cdp.on('Page.screencastFrame', e =>
      frames.push({ data: e.data, timestamp: e.metadata.timestamp })
    )
    await cdp.send('Page.stopScreencast') // nothing recording: nothing to fetch
    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 70,
      maxWidth: 480,
      everyNthFrame: 1
    })
    await cdp.send('Page.screencastFrameAck', { sessionId: 0 })
    await cdp.send('Page.stopScreencast')
    await cdp.detach()
    expect(frames).to.deep.equal([
      { data: Buffer.from('f0').toString('base64'), timestamp: 1 },
      { data: Buffer.from('f1').toString('base64'), timestamp: 1.04 }
    ])
    const strip = await page.browser!().newPage()
    await strip.setContent(
      `<div>step</div><img src="data:image/jpeg;base64,${frames[0].data}"><figcaption>0 ms</figcaption>`
    )
    await strip.screenshot({ path: 'out.png', fullPage: true })
    await strip.close()
    expect(log).to.deep.equal([
      'eval now',
      'record motion-1',
      'stop',
      'fetch recordings/motion-1.mp4',
      'decode true',
      'strip out.png step 0 ms'
    ])
  })

  it('leases a hub browser per mode, opens the job there and releases it', async () => {
    const log: string[] = []
    const leases: Array<Record<string, unknown>> = []
    const target = {
      lease: async (options: Record<string, unknown>) => {
        leases.push(options)
        return fakeDevice(log, leases.length === 2 ? 'open' : undefined)
      },
      close: async () => undefined
    }
    const media: Media = { frames: () => [], strip: () => undefined }
    const browser = masonBrowser(
      target,
      'motion-check job.ts @test',
      media,
      '/x'
    )
    expect(browser.cannotRun('motion')).to.equal(null)
    expect(browser.cannotRun('reduced')).to.equal(NO_REDUCED_MOTION)
    const session = await browser.open('motion', {
      url: 'https://example.test/a',
      viewport
    })
    expect(leases[0]).to.deep.equal({
      select: { platform: 'web', kind: 'browser' },
      ttlSec: LEASE_SEC,
      holder: 'motion-check job.ts @test',
      attach: {
        platform: 'web',
        appId: 'about:blank',
        url: 'about:blank',
        extra: { windowSize: '402x874' }
      }
    })
    expect(await session.page.evaluate('1')).to.equal(7)
    await session.close()
    // A page that fails to load releases its lease before the error goes on.
    let error: unknown
    await browser
      .open('motion', { url: 'https://example.test/b', viewport })
      .catch((e: unknown) => (error = e))
    expect((error as Error).message).to.equal('page failed to load')
    expect(log).to.deep.equal([
      'open https://example.test/a',
      'eval other',
      'release',
      'open https://example.test/b',
      'release'
    ])
  })

  it('applies reduced motion in one place once Mason can', async () => {
    const log: string[] = []
    const target = {
      lease: async () => fakeDevice(log),
      close: async () => undefined
    }
    const browser = masonBrowser(
      target,
      'h',
      { frames: () => [], strip: () => undefined },
      '/x',
      async () => log.push('reduce')
    )
    expect(browser.cannotRun('reduced')).to.equal(null)
    await browser.open('reduced', { url: 'https://example.test/', viewport })
    expect(log).to.deep.equal(['reduce', 'open https://example.test/'])
  })
})
