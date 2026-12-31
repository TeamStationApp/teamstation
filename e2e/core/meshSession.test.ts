import { expect } from 'chai'
import { describe, it } from 'mocha'

import { PageSizeKept, resizePage } from './meshSession'
import { BlockedError, isAssertion } from './result'

const REFUSED =
  'setViewport: the page did not take the size 390x844, it is at 1280x800: context deadline exceeded'
const PHONE = { width: 390, height: 844 }
/** A step Mason ran and could not do. */
function refusal(said: string): Error {
  return Object.assign(new Error(said), {
    name: 'MasonError',
    code: 'COMMAND_FAILED'
  })
}

/** Holds that `error` is the test breaking, in Mason's own words, and no failed check. */
function expectBroken(error: unknown, said: string): void {
  expect((error as Error).message).equals(`resizePage: ${said}`)
  expect(error).not.instanceOf(BlockedError)
  expect(isAssertion(error as Error), said).equals(false)
}

const atOnce = async (): Promise<void> => {}

/**
 * A Mason browser whose page answers `drawn`, or the last size it took.
 * Each entry of `errors` is what one `setViewport` fails with, in order.
 */
function browser(
  options: { errors?: Error[]; drawn?: string; named?: boolean } = {}
): { m: any; sent: unknown[] } {
  const errors = [...(options.errors ?? [])]
  const sent: unknown[] = []
  let page = '[1280,800]'
  const step = async (value: {
    width: number
    height: number
  }): Promise<void> => {
    sent.push(value)
    const error = errors.shift()
    if (error != null) throw error
    page = JSON.stringify([value.width, value.height])
  }
  return {
    sent,
    m: {
      evalBrowserScript: async () => ({ data: options.drawn ?? page }),
      ...(options.named === true
        ? {
            command: async (name: string, value: any) => {
              expect(name).equals('setViewport')
              await step(value)
            }
          }
        : { setViewport: step })
    }
  }
}

async function thrown(act: Promise<unknown>): Promise<unknown> {
  return await act.then(
    () => undefined,
    (error: unknown) => error
  )
}

describe('resizePage', function () {
  it('asks for a phone’s layout only when the size does', async function () {
    const { m, sent } = browser()
    await resizePage(m, { ...PHONE, mobile: true })
    await resizePage(m, { ...PHONE, mobile: false })
    expect(sent).deep.equals([{ ...PHONE, mobile: true }, PHONE])
  })

  it('names the device pixels of each CSS pixel only when the size does', async function () {
    const { m, sent } = browser()
    await resizePage(m, { ...PHONE, deviceScaleFactor: 2 })
    await resizePage(m, PHONE)
    expect(sent).deep.equals([{ ...PHONE, deviceScaleFactor: 2 }, PHONE])
  })

  it('gives the page the size asked for in one step, by the client’s method or by its name', async function () {
    for (const named of [false, true]) {
      const { m, sent } = browser({ named })
      await resizePage(m, PHONE)
      expect(sent).deep.equals([PHONE])
    }
  })

  it('sends the step again to a page too busy to take the size', async function () {
    const { m, sent } = browser({ errors: [new Error(REFUSED)] })
    await resizePage(m, PHONE, { pause: atOnce })
    expect(sent).deep.equals([PHONE, PHONE])
  })

  it('is Blocked with Mason’s error once a page has refused for ten seconds', async function () {
    const { m, sent } = browser({
      errors: Array.from({ length: 20 }, () => new Error(REFUSED))
    })
    // Mason's step waits 2 s for the page before it gives up.
    const error = await thrown(
      resizePage(m, PHONE, {
        clock: () => 1_000 + sent.length * 2_000,
        pause: atOnce,
        keptReadMs: 20
      })
    )
    expect(error).instanceOf(BlockedError)
    expect(error).not.instanceOf(PageSizeKept)
    expect((error as Error).message).equals(
      `mason-gap:browser-resize: ${REFUSED}`
    )
    expect(sent).length(5)
  })

  it('sends the step again to a page too busy to answer, and breaks the test with Mason’s words when it never does', async function () {
    for (const said of [
      'setViewport: context deadline exceeded',
      'setViewport: the page did not take the size 390x844, it is at 0x0: context deadline exceeded',
      'setViewport: the page did not answer',
      'setViewport: another read or resize of the page is running'
    ]) {
      const once = browser({ errors: [new Error(said)] })
      await resizePage(once.m, PHONE, { pause: atOnce })
      expect(once.sent, said).length(2)
      const busy = refusal(said)
      const { m, sent } = browser({
        errors: Array.from({ length: 20 }, () => busy)
      })
      expect(isAssertion(busy)).equals(true)
      expectBroken(
        await thrown(
          resizePage(m, PHONE, {
            clock: () => 1_000 + sent.length * 2_000,
            pause: atOnce,
            keptReadMs: 20
          })
        ),
        said
      )
      expect(sent, said).length(5)
    }
  })

  it('breaks the test, not Blocked, when the page that last read at its old size answers nothing or has the size by then', async function () {
    const refused = refusal(REFUSED)
    const reads: Array<() => Promise<unknown>> = [
      async () => {
        throw new Error('the page did not answer')
      },
      // Mason sets a script no limit of its own: a stuck page never settles it.
      async () => await new Promise(() => {}),
      async () => ({ data: '[390,844]' })
    ]
    for (const evalBrowserScript of reads) {
      const { m, sent } = browser({
        errors: Array.from({ length: 20 }, () => refused)
      })
      m.evalBrowserScript = evalBrowserScript
      expectBroken(
        await thrown(
          resizePage(m, PHONE, {
            clock: () => 1_000 + sent.length * 2_000,
            pause: atOnce,
            keptReadMs: 20
          })
        ),
        REFUSED
      )
    }
  })

  it('is Blocked when the page answers another size than it was given', async function () {
    const { m } = browser({ drawn: '[500,844]' })
    const error = await thrown(resizePage(m, PHONE))
    expect(error).instanceOf(PageSizeKept)
    expect((error as Error).message).equals(
      'mason-gap:browser-resize: asked 390x844, the page is 500x844'
    )
  })

  it('breaks the test when Mason cannot do the step at all, or cannot read the size after it', async function () {
    const refused = 'setViewport: no such target'
    const step = browser({ errors: [refusal(refused)] })
    expectBroken(await thrown(resizePage(step.m, PHONE)), refused)
    expect(step.sent).length(1)
    const read = browser()
    read.m.evalBrowserScript = async () => {
      throw refusal('evalBrowserScript: context deadline exceeded')
    }
    expectBroken(
      await thrown(resizePage(read.m, PHONE)),
      'evalBrowserScript: context deadline exceeded'
    )
  })

  it('is Blocked on a daemon without the step, and lets a lost browser’s own error through', async function () {
    const missing = browser({
      errors: [new Error('unknown command: setViewport')]
    })
    const gap = await thrown(resizePage(missing.m, PHONE))
    expect(gap).instanceOf(BlockedError)
    expect(gap).not.instanceOf(PageSizeKept)
    expect((gap as Error).message).equals(
      'mason-gap:browser-resize: Error: unknown command: setViewport'
    )
    const lost = new Error('the browser is gone')
    const other = browser({ errors: [lost] })
    expect(await thrown(resizePage(other.m, PHONE))).equals(lost)
    expect(other.sent).length(1)
  })
})
