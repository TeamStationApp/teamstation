import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { Box, MotionSamples } from '../../core/motion'
import {
  FAKE_PNG,
  fakeWeb,
  here,
  type MeshSession,
  meshSession
} from '../umpires/web.test'
import { checkPictured, motionPage, picturedPage } from './motionPage'

/** A browser that runs a step's script here, and answers `data` instead when given. */
const browser = (data?: unknown): Parameters<typeof motionPage>[0] => ({
  evalBrowserScript: async ({ script }: { script: string }) => ({
    // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
    data: data ?? (new Function(script)() as unknown)
  })
})

describe('the motion check’s page of a Mason browser', function () {
  it('answers what a script is, null for one with no value', async function () {
    const page = motionPage(browser())
    expect(await page.evaluate('({ a: [1, 2] })')).deep.equals({ a: [1, 2] })
    expect(await page.evaluate('undefined')).equals(null)
  })

  it('says what the page answered when that is no script’s value', async function () {
    let error: unknown
    await motionPage(browser(7))
      .evaluate('1')
      .catch((caught: unknown) => {
        error = caught
      })
    expect(String(error)).includes('The page answered 7')
  })

  it('pictures the page at rest, and draws a strip in another browser', async function () {
    const scripts: string[] = []
    const page = picturedPage(
      { ...browser(), screenshot: async () => new Uint8Array([1, 2, 3]) },
      async () => ({
        evalBrowserScript: async ({ script }) => {
          scripts.push(script)
          return { data: '{"value":true}' }
        },
        screenshot: async () => new Uint8Array([4, 5])
      })
    )
    const cdp = await page.createCDPSession!()
    expect(
      await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 70 })
    ).deep.equals({ data: 'AQID' })
    expect(await cdp.send('Page.stopScreencast')).equals(undefined)
    const strip = await page.browser!().newPage()
    await strip.setContent('<div style="display:flex">one</div>')
    const dir = await mkdtemp(join(tmpdir(), 'strip-'))
    const path = join(dir, 'strip.png')
    await strip.screenshot({ path, fullPage: true })
    await strip.close()
    expect(scripts.join()).includes('display:flex;flex-wrap:wrap')
    expect([...(await readFile(path))]).deep.equals([4, 5])
    await rm(dir, { recursive: true })
  })
})

/** What a check's sampler sees of its change: one card, by its height in each frame. */
export const MOVES = {
  eased: [500, 490, 482, 476, 472, 470, 470],
  snapped: [500, 500, 100, 100, 100],
  still: [500, 500, 500]
}

/**
 * A mesh browser over JSDOM for a motion check: its sampler answers the next
 * of `changes` for each check, the page is at rest whenever it is asked, and
 * `screenshot` is the device's. Its `page` throws, as a mesh browser's does.
 * With `inNode` its page reads are called in Node (`here`), one browser at a
 * time.
 */
export function motionWeb(
  changes: number[][],
  {
    card = 'card',
    html = '',
    inNode = false
  }: { card?: string; html?: string; inNode?: boolean } = {}
): MeshSession {
  const web = fakeWeb(html)
  const win = web.dom.window as unknown as Record<string, any>
  const left = [...changes]
  const plain = web.m.evalBrowserScript
  web.m.screenshot = async () => FAKE_PNG
  web.m.evalBrowserScript = async (value: { script: string }) => {
    if (!value.script.includes('new MutationObserver'))
      return await plain(value)
    web.calls.push(['sampler', value.script])
    let began = 0
    win.__motion = {
      quietFor: () => 1e6,
      reset: () => {
        began = win.performance.now()
      },
      halt: () => undefined,
      stop: (): MotionSamples => ({
        frames: left.shift()!.map((top, i) => {
          const box: Box = [10, top, 100, 20, 1, 1]
          return { t: began + i * 16, boxes: { a: box } }
        }),
        tracks: { a: { label: card, text: true } },
        viewport: { width: 400, height: 800 }
      })
    }
    return { data: '{"value":null}' }
  }
  return meshSession(inNode ? here(web) : web)
}

describe('a motion check on a Mason browser', function () {
  const dir = (): string => mkdtempSync(join(tmpdir(), 'pictured-'))
  const act = async (): Promise<void> => undefined
  const quick = { quietMs: 0, stripAlways: true }

  it('keeps its strip as a page of pictures, and opens no browser for it', async function () {
    const { m, calls } = motionWeb([MOVES.eased], { card: 'Save <b> & go' })
    const report = await checkPictured(m, 'a <card> & its words', act, {
      ...quick,
      dir: dir()
    })
    expect(report.flags).deep.equals([])
    expect(report.changed).equals(true)
    expect(report.strip).equals(report.report.replace('.json', '-strip.html'))
    const strip = readFileSync(report.strip!, 'utf8')
    const png = `data:image/png;base64,${FAKE_PNG.toString('base64')}`
    expect(strip.split(png)).lengthOf(3)
    expect(strip).match(
      /at rest before.*DRAWN.*ms, drawn.*screenshot, at rest after/s
    )
    expect(strip).includes('a &lt;card> &amp; its words')
    expect(strip).includes('Save &lt;b> &amp; go')
    expect(strip).not.includes('<card>')
    expect(strip).not.includes('<b>')
    // Only its page's scripts were run: nothing was opened or tapped.
    expect([...new Set(calls.map(([name]) => name))].sort()).deep.equals([
      'evalBrowserScript',
      'sampler'
    ])
    // Each frame is read as it is painted.
    expect(String(calls.find(([name]) => name === 'sampler')?.[1])).includes(
      'if (true) {'
    )
  })

  it('draws a clean check only when asked, and a flagged one unless told not to', async function () {
    const { m } = motionWeb([MOVES.eased, MOVES.snapped, MOVES.snapped])
    const out = dir()
    const clean = await checkPictured(m, 'eased', act, { quietMs: 0, dir: out })
    expect(clean.strip).equals(undefined)
    const flagged = await checkPictured(m, 'snapped', act, {
      quietMs: 0,
      dir: out
    })
    expect(flagged.flags.map(({ kind }) => kind)).deep.equals(['snap'])
    expect(existsSync(flagged.strip!)).equals(true)
    const none = await checkPictured(m, 'no strip', act, {
      ...quick,
      strip: false,
      dir: out
    })
    expect(none.strip).equals(undefined)
    expect(readdirSync(out).filter(file => file.endsWith('.html'))).deep.equals(
      ['snapped-strip.html']
    )
  })

  it('says which picture could not be taken, and the check stands', async function () {
    const { m } = motionWeb([MOVES.eased])
    let asked = 0
    m.screenshot = async () => {
      asked++
      if (asked === 1) throw new Error('no picture')
      return FAKE_PNG
    }
    const report = await checkPictured(m, 'eased', act, {
      ...quick,
      dir: dir()
    })
    expect(report.changed).equals(true)
    const strip = readFileSync(report.strip!, 'utf8')
    expect(strip).includes('at rest before: none could be taken')
    expect(strip).not.includes('at rest after: none')
    expect(strip).includes('<img')
  })

  it('films nothing, whatever MOTION_FILM says', async function () {
    const before = process.env.MOTION_FILM
    process.env.MOTION_FILM = '1'
    try {
      const { m } = motionWeb([MOVES.eased])
      const report = await checkPictured(m, 'eased', act, {
        ...quick,
        dir: dir()
      })
      expect(report).not.property('filmed')
      expect(existsSync(report.strip!)).equals(true)
    } finally {
      if (before === undefined) delete process.env.MOTION_FILM
      else process.env.MOTION_FILM = before
    }
  })

  it('keeps the strip of each check of one label, and of one that throws on its flag', async function () {
    const { m } = motionWeb([MOVES.eased, MOVES.snapped])
    const out = dir()
    await checkPictured(m, 'card', act, { ...quick, dir: out })
    const error = await checkPictured(m, 'card', act, {
      ...quick,
      strict: true,
      dir: out
    }).then(
      () => undefined,
      (caught: unknown) => String(caught)
    )
    expect(error).includes('motion check "card": 1 flag(s)')
    expect(readdirSync(out).sort()).deep.equals([
      'card-2-strip.html',
      'card-2.json',
      'card-strip.html',
      'card.json'
    ])
  })
})
