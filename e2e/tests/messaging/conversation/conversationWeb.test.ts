import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, afterEach, beforeEach, describe, it } from 'mocha'
import { PNG } from 'pngjs'

import type { MaestroDevice } from '../../../core/maestro'
import type {
  NetworkExchange,
  NetworkLog,
  NetworkRequestEntry
} from '../../../core/networkLog'
import { BlockedError, isAssertion } from '../../../core/result'
import {
  fingerSwipe,
  openFromPage,
  pageRequests,
  type PointerSteps,
  signInInPage,
  submitWhileBusy,
  textPoint,
  textPointInPage,
  type WebFrame,
  type WebSteps,
  webSteps,
  type WebUi
} from './conversationWeb'

const TOUCH: WebFrame = { width: 390, height: 844, dpr: 2, coarse: true }

type Json = Record<string, unknown>

/** A PNG of one colour, `width` by `height`. */
const picture = (width: number, height: number): Buffer =>
  PNG.sync.write(new PNG({ width, height }))

/** What a page that has loaded the app answers of its document. */
const LOADED: Json = {
  origin: 'https://app.example.test',
  state: 'complete',
  failed: false,
  left: false,
  words: ''
}

interface Page {
  steps: WebSteps
  ui: WebUi & { steps: Json[] }
  /** What Mason was sent, in order. */
  sent: unknown[]
  /** What the page answers of its frame; a test changes it. */
  read: Json
  frames: WebFrame[]
}

/** The steps on a page that takes each size and preference it is given, unless `options` say otherwise. */
function page(
  options: {
    /** Runs at each read of the page, before it answers. */
    onRead?: (read: Json, reads: number) => void | Promise<void>
    /** Changes the frame the page takes. */
    takes?: (frame: Json) => Json
    shot?: () => Buffer
    /** Whether the page ignores this colour scheme. */
    ignores?: (scheme: string) => boolean
    /** How long a resize may take. */
    resizeMs?: number
  } = {}
): Page {
  const sent: unknown[] = []
  const frames: WebFrame[] = []
  const media: Record<string, string> = {
    'prefers-color-scheme': 'light',
    'prefers-reduced-motion': 'no-preference'
  }
  const read: Json = { ...TOUCH, scale: 1, scrollX: 0, scrollY: 0 }
  let reads = 0
  const m = {
    openLink: async (value: Json) => {
      sent.push(value)
    },
    setViewport: async (value: Json) => {
      sent.push(value)
      const taken = {
        width: value.width,
        height: value.height,
        dpr: value.deviceScaleFactor,
        coarse: value.mobile === true
      }
      Object.assign(read, options.takes?.(taken) ?? taken)
    },
    setDeviceEmulation: async (value: {
      mediaFeatures: Record<string, string>
    }) => {
      sent.push(value.mediaFeatures)
      if (
        options.ignores?.(value.mediaFeatures['prefers-color-scheme']) === true
      )
        return
      Object.assign(media, value.mediaFeatures)
    },
    evalBrowserScript: async ({ script }: { script: string }) =>
      script.includes('innerWidth')
        ? { data: JSON.stringify([read.width, read.height]) }
        : {
            data: JSON.stringify(
              options.ignores?.(
                /prefers-color-scheme: (\w+)/.exec(script)?.[1] ?? ''
              ) === true
                ? ['(prefers-color-scheme)']
                : []
            )
          },
    screenshot: async () => (options.shot ?? (() => picture(780, 1688)))()
  }
  const ui = {
    surface: 'web-touch',
    deadline: AbortSignal.timeout(60_000),
    steps: [] as Json[],
    fixture: { webUrl: 'https://app.example.test/' },
    coldOpen: async (path: string) => {
      sent.push({ settled: path })
    },
    dom: async (script: string, signal?: AbortSignal) => {
      signal?.throwIfAborted()
      if (script.includes('location.assign')) {
        sent.push({ script })
        return { opening: true }
      }
      if (script.includes('readyState')) return LOADED
      if (script.includes('prefers-color-scheme'))
        return {
          dark: media['prefers-color-scheme'] === 'dark',
          motion: media['prefers-reduced-motion'] === 'reduce',
          transparency: false
        }
      await options.onRead?.(read, ++reads)
      return { ...read }
    }
  } as unknown as Page['ui']
  return {
    steps: webSteps(
      m as unknown as MaestroDevice,
      ui,
      TOUCH,
      frame => {
        frames.push(frame)
      },
      { resizeMs: options.resizeMs }
    ),
    ui,
    sent,
    read,
    frames
  }
}

const failure = async (act: Promise<unknown>): Promise<Error> =>
  await act.then(
    () => {
      throw new Error('it did not fail')
    },
    (error: unknown) => error as Error
  )

/** Runs `act` with a clock that jumps a second at each reading. */
async function hurried<T>(act: () => Promise<T>): Promise<T> {
  const now = Date.now
  let jumped = 0
  Date.now = () => now() + (jumped += 1000)
  try {
    return await act()
  } finally {
    Date.now = now
  }
}

describe('conversationWeb: a browser page through Mason', function () {
  const dir = mkdtempSync(join(tmpdir(), 'conversation-web-'))
  after(function () {
    rmSync(dir, { recursive: true, force: true })
  })
  let shots = 0
  const file = (): string => join(dir, `shot-${++shots}.png`)

  describe('resize', function () {
    it('keeps the pixel scale and the phone’s layout, and tells the UI its new frame', async function () {
      const { steps, sent, frames, ui } = page()
      await steps.resize(390, 600)
      expect(sent).deep.equals([
        { width: 390, height: 600, deviceScaleFactor: 2, mobile: true }
      ])
      expect(frames).deep.equals([{ ...TOUCH, height: 600 }])
      expect(ui.steps.at(-1)?.outcome).equals('passed')
    })

    it('waits out a layout the page is still leaving', async function () {
      let last = 0
      const { steps, ui } = page({
        onRead: (read, reads) => {
          last = reads
          read.scale = reads === 1 ? 0.7 : 1
        }
      })
      await steps.resize(390, 600)
      expect(last).equals(2)
      expect(ui.steps.at(-1)?.outcome).equals('passed')
    })

    for (const [what, wrong] of Object.entries({
      width: { width: 561 },
      height: { height: 701 },
      'pixel scale': { dpr: 1 },
      pointer: { coarse: false },
      zoom: { scale: 0.7 }
    }))
      it('fails a page that keeps another ' + what, async function () {
        const { steps, frames, ui } = page({
          takes: frame => ({ ...frame, ...wrong })
        })
        const error = await hurried(
          async () => await failure(steps.resize(390, 600))
        )
        expect(error.message).contains(
          'Actual resized viewport/pointer/pixel scale differs'
        )
        expect(error).not.instanceOf(BlockedError)
        expect(ui.steps.at(-1)?.outcome).equals('failed')
        expect(ui.steps.at(-1)?.actual).deep.includes(wrong)
        expect(frames).deep.equals([])
      })

    it('ends a page that stays wrong in the failed check, not in a read its limit cut off', async function () {
      // One read, a pause longer than the limit, and the last read.
      const { steps, ui } = page({
        resizeMs: 50,
        takes: frame => ({ ...frame, dpr: 1 })
      })
      const error = await failure(steps.resize(390, 600))
      expect(isAssertion(error)).equals(true)
      expect(ui.steps).length(1)
      expect(ui.steps[0].outcome).equals('failed')
      expect(ui.steps[0].actual).deep.includes({ dpr: 1 })
    })

    it('waits out a page that took the size and is still laid out wider', async function () {
      const { steps, ui, frames } = page({
        takes: frame => ({ ...frame, width: 561 }),
        onRead: (read, reads) => {
          if (reads === 2) read.width = 390
        }
      })
      await steps.resize(390, 600)
      expect(ui.steps.at(-1)?.outcome).equals('passed')
      expect(frames).deep.equals([{ ...TOUCH, height: 600 }])
    })

    it('is Blocked when Mason refused the size, whatever the page reads later', async function () {
      const { steps, ui, frames } = page({
        takes: () => {
          throw new Error(
            'setViewport: the page did not take the size 390x600, it is at 390x844: context deadline exceeded'
          )
        },
        onRead: read => {
          read.height = 600
        }
      })
      const error = await hurried(
        async () => await failure(steps.resize(390, 600))
      )
      expect(error).instanceOf(BlockedError)
      expect(error.message).contains('the page did not take the size 390x600')
      expect(ui.steps).deep.equals([])
      expect(frames).deep.equals([])
    })

    it('is Blocked in a browser without the step', async function () {
      const { steps, ui } = page({
        takes: () => {
          throw new BlockedError('mason-gap:browser-resize: no such step')
        }
      })
      expect(await failure(steps.resize(390, 600))).instanceOf(BlockedError)
      expect(ui.steps).deep.equals([])
    })

    it('passes on a read that failed', async function () {
      const { steps } = page({
        onRead: () => {
          throw new Error('the page is gone')
        }
      })
      expect((await failure(steps.resize(390, 600))).message).equals(
        'the page is gone'
      )
    })
  })

  describe('captureImage', function () {
    it('keeps the page’s picture at its exact raster', async function () {
      const { steps, ui } = page()
      const path = file()
      const kept = await steps.captureImage(path)
      expect(readFileSync(path).equals(picture(780, 1688))).equals(true)
      expect(kept).deep.includes({ format: 'PNG', width: 780, height: 1688 })
      expect(kept.sha256).equals(kept.rawSha256)
      expect(ui.steps.at(-1)?.outcome).equals('passed')
    })

    it('expects the raster of the size the page was last given', async function () {
      const { steps } = page({ shot: () => picture(780, 1200) })
      await steps.resize(390, 600)
      expect(await steps.captureImage(file())).deep.includes({ height: 1200 })
    })

    const faults: Array<[string, Parameters<typeof page>[0], string]> = [
      [
        'a picture of another raster',
        { shot: () => picture(390, 844) },
        'differ from the exact measured browser raster'
      ],
      [
        'bytes that are no PNG',
        { shot: () => Buffer.from([255, 216, 255, 0]) },
        'must be actual PNG bytes'
      ],
      [
        'a page that scrolled while it was taken',
        {
          onRead: (read, reads) => {
            read.scrollY = reads === 1 ? 0 : 12
          }
        },
        'Read-only capture changed'
      ],
      [
        'a page that is not the size it was given',
        {
          onRead: read => {
            read.width = 561
          }
        },
        'differs from its measured frame'
      ],
      [
        'a page that answers no size',
        {
          onRead: read => {
            delete read.height
          }
        },
        'capture geometry required'
      ]
    ]
    for (const [what, options, words] of faults)
      it('fails ' + what, async function () {
        const { steps } = page(options)
        expect((await failure(steps.captureImage(file()))).message).contains(
          words
        )
      })
  })

  describe('variant', function () {
    const LIGHT = { 'prefers-color-scheme': 'light' }

    it('sweeps in dark, then puts light back', async function () {
      const { steps, sent, ui } = page()
      let during: unknown[] = []
      await steps.variant('dark', async () => {
        during = [...sent]
      })
      const dark = { 'prefers-color-scheme': 'dark' }
      expect(during).deep.equals([dark])
      expect(sent).deep.equals([dark, LIGHT])
      expect(ui.steps.at(-1)).deep.includes({
        variant: 'dark',
        outcome: 'passed',
        osPreferenceApplied: true
      })
    })

    it('puts light back after a sweep that failed', async function () {
      const { steps, sent, ui } = page()
      const error = await failure(
        steps.variant('light', async () => {
          throw new Error('the sweep failed')
        })
      )
      expect(error.message).equals('the sweep failed')
      expect(sent).deep.equals([LIGHT, LIGHT])
      expect(ui.steps.at(-1)?.outcome).equals('failed')
      expect(ui.steps.at(-1)).not.to.have.property('restoreError')
    })

    it('keeps the sweep’s own error when light is not put back either', async function () {
      const { steps, ui } = page({ ignores: scheme => scheme === 'light' })
      const lost = new assert.AssertionError({ message: 'the sweep failed' })
      const error = await failure(
        steps.variant('dark', async () => {
          throw lost
        })
      )
      expect(error).equals(lost)
      expect(isAssertion(error)).equals(true)
      expect(String(error.cause)).contains('did not set')
      expect(ui.steps).length(1)
      expect(ui.steps[0].outcome).equals('failed')
      expect(ui.steps[0].restoreError).contains('did not set')
    })

    it('fails, never Blocked, when the sweep passed and light is not put back', async function () {
      const { steps, ui } = page({ ignores: scheme => scheme === 'light' })
      const error = await failure(steps.variant('dark', async () => {}))
      expect(error).not.instanceOf(BlockedError)
      expect(error.message).contains('the browser was not put back in light')
      expect(ui.steps[0].outcome).equals('failed')
      expect(ui.steps[0]).not.to.have.property('restoredAt')
    })

    it('stays Blocked when the browser refuses the scheme and is back in light', async function () {
      const { steps } = page({ ignores: scheme => scheme === 'dark' })
      const error = await failure(steps.variant('dark', async () => {}))
      expect(error).instanceOf(BlockedError)
    })

    it('refuses the variants no browser takes', async function () {
      const { steps, sent } = page()
      expect(
        (await failure(steps.variant('large-text', async () => {}))).message
      ).contains('No browser runs the accessibility variant large-text')
      expect(sent).deep.equals([])
    })
  })

  describe('coldOpen', function () {
    it('has the page open the link itself after beforeLaunch, never waiting for its held requests', async function () {
      const { steps, ui, sent } = page()
      await steps.coldOpen('/chat/cnv_a', async () => {
        sent.push('held')
      })
      expect(sent).deep.equals([
        { link: 'about:blank' },
        'held',
        {
          script:
            'window.__coldOpenLeft=true;setTimeout(()=>{location.assign("https:\\u002f\\u002fapp.example.test\\u002fchat\\u002fcnv_a")},0);return {opening:true}'
        }
      ])
      expect(ui.steps).to.have.length(1)
      expect(ui.steps[0]).to.include({
        name: 'Real cold workspace lifecycle',
        platform: 'web-touch',
        path: '/chat/cnv_a',
        keysReset: false,
        navigations: 1
      })
    })

    it('never opens the link when beforeLaunch fails', async function () {
      const { steps, ui, sent } = page()
      const error = await failure(
        steps.coldOpen('/chat/cnv_a', () => {
          throw new Error('the rule was refused')
        })
      )
      expect(error.message).equals('the rule was refused')
      expect(sent).deep.equals([{ link: 'about:blank' }])
      expect(ui.steps).deep.equals([])
    })

    it('opens as the chat UI does when nothing runs before the page', async function () {
      const { steps, sent } = page()
      await steps.coldOpen('/chat')
      expect(sent).deep.equals([{ settled: '/chat' }])
    })
  })

  describe('openFromPage', function () {
    const LINK = 'https://app.example.test/chat/cnv_a'
    const BLANK = { ...LOADED, origin: 'null', left: true }
    const ERROR_PAGE = {
      ...LOADED,
      origin: 'null',
      failed: true,
      words: 'This site can’t be reached\nERR_CONNECTION_REFUSED'
    }

    /** A script that gets no answer: it ends with its signal. */
    const unanswered = async (signal?: AbortSignal): Promise<Json> =>
      await new Promise((resolve, reject) => {
        signal?.addEventListener('abort', () => {
          reject(signal.reason)
        })
      })

    /** A page whose document reads answer `documents` in turn, the last one for good; it counts both kinds of script. */
    const pageOf = (
      ...documents: Array<Json | Error>
    ): {
      open: (
        limitMs?: number,
        navigate?: (nth: number, signal?: AbortSignal) => Promise<Json>,
        againMs?: number
      ) => Promise<number>
      reads: () => number
      navigations: () => number
      stop: AbortController
    } => {
      let reads = 0
      let navigations = 0
      const stop = new AbortController()
      let navigate = async (
        nth: number,
        signal?: AbortSignal
      ): Promise<Json> => ({ opening: true })
      const ui = {
        deadline: stop.signal,
        dom: async (script: string, signal?: AbortSignal) => {
          if (script.includes('location.assign'))
            return await navigate(++navigations, signal)
          const answer = documents[Math.min(reads++, documents.length - 1)]
          if (answer instanceof Error) throw answer
          return answer
        }
      }
      return {
        // With no wait before it, a second navigation comes before the next read whatever the machine's load.
        open: async (limitMs = 5000, answer = navigate, againMs = 0) => {
          navigate = answer
          return await openFromPage(ui, LINK, {
            limitMs,
            answerMs: 20,
            pauseMs: 1,
            againMs
          })
        },
        reads: () => reads,
        navigations: () => navigations,
        stop
      }
    }

    it('waits while the page is still at about:blank, then for its document to load', async function () {
      const page = pageOf(BLANK, BLANK, { ...LOADED, state: 'loading' }, LOADED)
      expect(await page.open()).equals(1)
      expect(page.reads()).equals(4)
      expect(page.navigations()).equals(1)
    })

    it('reads again after a read its document took with it', async function () {
      const page = pageOf(new Error('Execution context was destroyed'), LOADED)
      expect(await page.open()).equals(1)
      expect(page.reads()).equals(2)
    })

    it('navigates once more from an error page, which it may still read while it leaves', async function () {
      const page = pageOf(
        BLANK,
        ERROR_PAGE,
        { ...ERROR_PAGE, left: true },
        LOADED
      )
      expect(await page.open()).equals(2)
      expect(page.navigations()).equals(2)
    })

    for (const [words, named] of [
      [ERROR_PAGE.words, 'ERR_CONNECTION_REFUSED'],
      ['', 'the browser shows its error page']
    ])
      it(
        'names the navigation that failed twice, as no failed check: ' + named,
        async function () {
          const page = pageOf({ ...ERROR_PAGE, words })
          const error = await failure(page.open())
          expect(error.message).equals(
            `The navigation to ${LINK} failed twice: ${named}`
          )
          expect(isAssertion(error)).equals(false)
          expect(page.navigations()).equals(2)
        }
      )

    it('gives up at its limit, as no failed check, with what it last read', async function () {
      for (const [last, words] of [
        [BLANK, '"origin":"null"'],
        [new Error('the page is gone'), 'the page is gone']
      ] as const) {
        const error = await failure(pageOf(last).open(20))
        expect(error.message).contains('did not load within 20 ms')
        expect(error.message).contains(words)
        expect(isAssertion(error)).equals(false)
      }
    })

    /** Mason's refusal of a script that failed in the page, which the harness would count as a failed check. */
    const scriptFailed = (): Error =>
      Object.assign(new Error('the script failed in the page'), {
        name: 'MasonError',
        code: 'COMMAND_FAILED'
      })

    it('reads the page after a navigation script that failed, as the page may be loading', async function () {
      const page = pageOf({ ...LOADED, state: 'loading' }, LOADED)
      const navigations = await page.open(5000, async () => {
        throw scriptFailed()
      })
      expect(navigations).equals(1)
      expect(page.navigations()).equals(1)
    })

    it('navigates again when a failed or unanswered script left the page at about:blank', async function () {
      for (const first of [
        async () => {
          throw scriptFailed()
        },
        unanswered
      ]) {
        const page = pageOf({ ...BLANK, left: false }, LOADED)
        const navigations = await page.open(5000, async (nth, signal) =>
          nth === 1 ? await first(signal) : { opening: true }
        )
        expect(navigations).equals(2)
        expect(page.navigations()).equals(2)
      }
    })

    it('reads on when the second navigation script fails as the error page goes', async function () {
      const page = pageOf(ERROR_PAGE, LOADED)
      const navigations = await page.open(5000, async nth => {
        if (nth === 2) throw scriptFailed()
        return { opening: true }
      })
      expect(navigations).equals(2)
    })

    it('leaves a page alone that loads by itself before the second navigation', async function () {
      const page = pageOf(ERROR_PAGE, { ...LOADED, state: 'loading' }, LOADED)
      expect(await page.open(5000, undefined, 4000)).equals(1)
      expect(page.navigations()).equals(1)
    })

    it('reads on when the page that loaded by itself is left by the second navigation', async function () {
      const page = pageOf(ERROR_PAGE, { ...LOADED, left: true }, LOADED)
      expect(await page.open()).equals(2)
      expect(page.reads()).equals(3)
      expect(page.navigations()).equals(2)
    })

    it('names the navigation whose script failed twice, as no failed check', async function () {
      const page = pageOf({ ...BLANK, left: false })
      const error = await failure(
        page.open(5000, async () => {
          throw scriptFailed()
        })
      )
      expect(error.message).equals(
        `The navigation to ${LINK} failed twice: MasonError: the script failed in the page`
      )
      expect(isAssertion(error)).equals(false)
      expect(page.navigations()).equals(2)
    })

    it('gives up at its limit when no script is answered', async function () {
      const page = pageOf(BLANK)
      const error = await failure(
        page.open(50, async (nth, signal) => await unanswered(signal))
      )
      expect(error.message).contains('did not load within 50 ms')
      expect(error.message).contains('TimeoutError')
      expect(isAssertion(error)).equals(false)
    })

    it('names the page it last read beside the read its limit cut off', async function () {
      const page = pageOf(
        { ...LOADED, state: 'interactive' },
        new Error('request aborted')
      )
      const { message } = await failure(page.open(300))
      expect(message).contains('"state":"interactive"')
      expect(message).contains('last failure: Error: request aborted')
    })

    it('says so when both navigations left the page at about:blank', async function () {
      const page = pageOf({ ...BLANK, left: false })
      expect((await failure(page.open())).message).equals(
        `The navigation to ${LINK} failed twice: the page did not leave about:blank`
      )
    })

    it('ends with the run’s deadline', async function () {
      const page = pageOf(BLANK)
      page.stop.abort(new Error('the run is over'))
      expect((await failure(page.open())).message).equals('the run is over')
      expect(page.reads()).equals(0)
    })
  })

  it('is Blocked without a script before the page, and runs no check', async function () {
    const { steps, sent } = page()
    const error = await failure(
      steps.withoutWasm(async () => {
        throw new Error('the check ran')
      })
    )
    expect(error).instanceOf(BlockedError)
    expect(error.message).contains('mason-gap:browser-init-script: mason#80')
    expect(sent).deep.equals([])
  })

  it('strokes a touch page with a finger, clear of its bars', async function () {
    for (const [direction, start, end] of [
      ['DOWN', 253, 591],
      ['UP', 591, 253]
    ] as const) {
      const calls: Array<[string, Json]> = []
      const call = (name: string) => async (at: object) => {
        calls.push([name, { ...at }])
      }
      const m: PointerSteps = {
        pointerDown: call('down'),
        pointerMove: call('move'),
        pointerUp: call('up')
      }
      await fingerSwipe(m, TOUCH, { direction, duration: 8 })
      const at = (y: number): Json => ({ x: 195, y, pointerType: 'touch' })
      expect(calls[0]).deep.equals(['down', at(start)])
      expect(calls.at(-2)).deep.equals(['move', at(end)])
      expect(calls.at(-1)).deep.equals(['up', { pointerType: 'touch' }])
      expect(
        calls.map(([name]) => name).filter(name => name === 'move')
      ).length(8)
    }
  })

  it('ends a stroke inside the page, wherever it starts', async function () {
    for (const [direction, start, end] of [
      ['UP', 169, 84],
      ['DOWN', 700, 760]
    ] as const) {
      const ys: unknown[] = []
      const at = async (point: { y?: number }): Promise<void> => {
        ys.push(point.y)
      }
      await fingerSwipe(
        { pointerDown: at, pointerMove: at, pointerUp: async () => {} },
        TOUCH,
        { direction, duration: 8 },
        { x: 120, y: start }
      )
      expect(ys[0]).equals(start)
      expect(ys.at(-1)).equals(end)
    }
  })

  it('submits the refused form again, though its field let go of the keyboard', async function () {
    // The steps' own waits, of one to two seconds before each press.
    this.timeout(15_000)
    // The app's own field: one line, which blurs at the Enter that submits it.
    document.body.innerHTML =
      '<input type="password"><p>Password verification is busy. Please try again</p>'
    Object.defineProperty(document.body, 'innerText', {
      configurable: true,
      get: () => document.body.textContent
    })
    const field = document.querySelector('input')!
    let sent = 0
    const m = {
      pressKey: async ({ key }: { key: string }) => {
        expect(key).equals('ENTER')
        if (document.activeElement !== field) return
        field.blur()
        // Refused once more, then signed in.
        if (++sent === 2) document.body.innerHTML = '<p>Chat</p>'
      }
    }
    const ui = {
      coldOpen: async () => {},
      dom: async (script: string) =>
        signInInPage(script.endsWith('(true)')) as unknown as Json
    }
    try {
      const { submitWhileBusy: again } = webSteps(
        m as unknown as MaestroDevice,
        ui as unknown as Page['ui'],
        TOUCH,
        () => {}
      )
      expect(await again()).equals(2)
      expect(sent).equals(2)
      expect(signInInPage(true)).deep.equals({
        form: false,
        busy: false,
        focused: false
      })
    } finally {
      delete (document.body as unknown as Json).innerText
      document.body.innerHTML = ''
    }
  })

  it('starts a stroke where it is told, on text under no button', async function () {
    const ys: unknown[] = []
    const at = async (point: { y?: number }): Promise<void> => {
      ys.push(point.y)
    }
    const m: PointerSteps = {
      pointerDown: at,
      pointerMove: at,
      pointerUp: async () => {}
    }
    const start = await textPoint({ dom: async () => ({ x: 120, y: 169 }) })
    await fingerSwipe(m, TOUCH, { direction: 'DOWN', duration: 8 }, start)
    expect(ys[0]).equals(169)
    expect(ys.at(-1)).equals(507)
    expect(
      (await failure(textPoint({ dom: async () => ({}) }))).message
    ).contains('under no button required')
  })

  describe('textPointInPage', function () {
    const original = Object.getOwnPropertyDescriptor(
      document,
      'elementFromPoint'
    )
    beforeEach(function () {
      document.body.innerHTML =
        '<div data-testid="chat-message-history">' +
        '<p id="day">Today</p>' +
        '<div data-testid="chat-bubble-msg_a"><span id="text">Rain plan</span>' +
        '<button><b id="inside">Reply</b></button></div></div>' +
        '<div data-testid="chat-bubble-msg_b"><i id="outside">Preview</i></div>'
    })
    afterEach(function () {
      document.body.innerHTML = ''
      if (original == null)
        delete (document as unknown as Json).elementFromPoint
      else Object.defineProperty(document, 'elementFromPoint', original)
    })

    /** What the page answers when `at` names the element under each point. */
    const read = (
      at: (x: number, y: number) => string | undefined
    ): { found: Json; asked: Array<[number, number]> } => {
      const asked: Array<[number, number]> = []
      Object.defineProperty(document, 'elementFromPoint', {
        configurable: true,
        value: (x: number, y: number) => {
          asked.push([x, y])
          const id = at(x, y)
          return id == null ? null : document.getElementById(id)
        }
      })
      return { found: textPointInPage(), asked }
    }
    const top = Math.round(window.innerHeight * 0.2)
    const middle = Math.round(window.innerWidth * 0.5)
    const left = Math.round(window.innerWidth * 0.3)

    it('answers the first point on a message’s text', function () {
      expect(read(() => 'text').found).deep.equals({ x: middle, y: top })
    })

    it('passes over a button in a message, other rows and what is outside the list', function () {
      for (const other of ['inside', 'day', 'outside', undefined])
        expect(
          read((x, y) => (x === left && y === top + 20 ? 'text' : other)).found,
          String(other)
        ).deep.equals({ x: left, y: top + 20 })
    })

    it('looks only between the page’s bars and its middle, and answers none when there is none', function () {
      const { found, asked } = read(() => 'inside')
      expect(found).deep.equals({})
      const ys = asked.map(([, y]) => y)
      expect(Math.min(...ys)).equals(top)
      expect(Math.max(...ys)).lessThan(window.innerHeight * 0.5)
    })

    it('is what the page is sent', async function () {
      let sent = ''
      await textPoint({
        dom: async script => {
          sent = script
          return { x: 1, y: 2 }
        }
      })
      expect(sent).contains(textPointInPage.toString())
    })
  })

  it('submits a sign-in again only while the API refuses it as busy', async function () {
    const run = async (answers: Json[]): Promise<[number, number]> => {
      let submitted = 0
      let read = 0
      const again = await submitWhileBusy(
        {
          dom: async () => answers[Math.min(read++, answers.length - 1)]
        },
        async () => {
          submitted++
        },
        { budgetMs: 200, pauseMs: 4 }
      )
      return [again, submitted]
    }
    const busy = { form: true, busy: true, focused: true }
    const elsewhere = { form: true, busy: true, focused: false }
    const waiting = { form: true, busy: false }
    const gone = { form: false, busy: false }
    expect(await run([gone])).deep.equals([0, 0])
    expect(
      await run([busy, busy, waiting, busy, busy, waiting, gone])
    ).deep.equals([2, 2])
    // Signed in, or no longer refused, by the end of the wait: no press.
    expect(await run([busy, gone])).deep.equals([0, 0])
    expect(await run([busy, waiting, gone])).deep.equals([0, 0])
    // An Enter outside the field sends nothing, so none is pressed or counted.
    expect(await run([busy, elsewhere, gone])).deep.equals([0, 0])
    // Another refusal keeps the form up: nothing is sent again.
    expect(await run([waiting])).deep.equals([0, 0])
  })

  describe('pageRequests', function () {
    const APP = 'https://stack.example.test'

    /** A network log of `urls`, whose matching is Mason's own: text the address holds. */
    function log(urls: string[]): Pick<NetworkLog, 'mark' | 'exchanges'> {
      const sent = (url: string, seq: number): NetworkExchange => {
        const request: NetworkRequestEntry = {
          type: 'request',
          seq,
          time: '2026-01-01T00:00:00.000Z',
          requestId: String(seq),
          method: 'GET',
          url,
          resourceType: 'Fetch',
          source: 'page'
        }
        return {
          seq,
          method: 'GET',
          path: new URL(url).pathname,
          url,
          request
        }
      }
      return {
        mark: async () => urls.length,
        exchanges: async (match, options) =>
          urls
            .map(sent)
            .slice(options?.since ?? 0)
            .filter(
              ({ url, request }) =>
                url.includes(match.url) && (match.where?.(request) ?? true)
            )
      }
    }

    it('answers the requests to other hosts since a position', async function () {
      const urls = [APP + '/chat', 'https://media.example.test/early']
      const requests = pageRequests(APP)
      requests.observe(log(urls))
      const mark = await requests.mark()
      urls.push(
        APP + '/api/v1/chat',
        `blob:${APP}/00000000`,
        'https://media.example.test/late?key=1'
      )
      expect(await requests.since(mark)).deep.equals([
        { method: 'GET', path: '/late' }
      ])
      expect(await requests.since(0)).length(2)
    })

    it('answers none only from a log that saw the page ask the app', async function () {
      const requests = pageRequests(APP)
      requests.observe(log([APP + '/chat']))
      expect(await requests.since(1)).deep.equals([])
      requests.observe(log([]))
      expect((await failure(requests.since(0))).message).contains(
        'cannot show what the page never sent'
      )
    })

    it('answers none from a mark the log still holds, whatever it let go of before it', async function () {
      const urls = [APP + '/chat']
      const held = log(urls)
      let gone = 0
      const requests = pageRequests(APP)
      requests.observe({
        mark: held.mark,
        exchanges: async (match, options) => {
          if ((options?.since ?? 0) < gone)
            throw new Error('let go of entries since the mark')
          return await held.exchanges(match, options)
        }
      })
      await requests.mark()
      urls.push(APP + '/api/v1/chat')
      const mark = await requests.mark()
      gone = 1
      expect(await requests.since(mark)).deep.equals([])
      // The window itself has to be whole.
      expect((await failure(requests.since(0))).message).contains('let go of')
      urls.push('https://media.example.test/late')
      expect(await requests.since(mark)).deep.equals([
        { method: 'GET', path: '/late' }
      ])
    })

    it('never takes a log that had let go before it was first read as one that records', async function () {
      const requests = pageRequests(APP)
      requests.observe({
        mark: async () => 5,
        exchanges: async (match, options) => {
          if ((options?.since ?? 0) < 5)
            throw new Error('let go of entries since the mark')
          return []
        }
      })
      expect(await requests.mark()).equals(5)
      expect((await failure(requests.since(5))).message).contains('let go of')
    })

    it('has none in a run with no browser', async function () {
      const requests = pageRequests(APP)
      expect(await requests.mark()).equals(0)
      expect(await requests.since(0)).deep.equals([])
    })
  })
})
