import { expect } from 'chai'
import { describe, it } from 'mocha'
import { runInNewContext } from 'vm'

import { BlockedError } from '../core/result'
import { fakeMicrophone } from './fakeMicrophone'
import {
  openTessPage,
  PINNED_CLOCK,
  tessBrowser,
  tessEmulation,
  toneWav
} from './tessWeb'

/** A page Tess's helper scripts can run in. */
function fakePage(): {
  run: (script: string) => void
  loaded: () => void
  styles: string[]
  microphone: () => Promise<unknown>
} {
  const styles: string[] = []
  const onLoaded: Array<() => void> = []
  const mediaDevices = { getUserMedia: async (): Promise<unknown> => 'real' }
  const context = {
    window: {},
    navigator: { mediaDevices },
    atob,
    Uint8Array,
    AudioContext: class {
      createMediaStreamDestination(): { stream: string } {
        return { stream: 'fake' }
      }
    },
    document: {
      addEventListener: (type: string, listen: () => void) => {
        if (type === 'DOMContentLoaded') onLoaded.push(listen)
      },
      createElement: () => ({ textContent: '' }),
      head: {
        appendChild: (style: { textContent: string }) =>
          styles.push(style.textContent)
      }
    }
  }
  return {
    run: script => runInNewContext(script, context),
    loaded: () => {
      for (const listen of onLoaded) listen()
    },
    styles,
    microphone: async () => await mediaDevices.getUserMedia()
  }
}

describe('tessWeb', function () {
  it('fakes the microphone before the page and hides the caret once it is parsed', async function () {
    const { beforeLoad } = tessEmulation()
    const page = fakePage()
    page.run(beforeLoad!)
    expect(await page.microphone()).equals('fake')
    expect(page.styles).deep.equals([])
    page.loaded()
    expect(page.styles).to.have.length(1)
    expect(page.styles[0]).includes('caret-color: transparent')
  })

  it('asks for nothing before the page when its helpers go in after the load', function () {
    expect(
      tessEmulation({ liveClock: true, video: true, afterLoad: true })
    ).deep.equals({ timeZone: 'America/Los_Angeles', h264: true })
  })

  it('pins the clock unless it runs live, and asks for video only when it plays', function () {
    const pinned = tessEmulation()
    expect(pinned.clock).equals(PINNED_CLOCK)
    expect(pinned).not.to.have.property('h264')
    const live = tessEmulation({ liveClock: true, video: true })
    expect(live).not.to.have.property('clock')
    expect(live.h264).equals(true)
    expect(live.beforeLoad).to.be.a('string')
  })

  /** A leased Mason browser: its own page is Blocked. */
  function masonBrowser(steps: string[], run: (script: string) => void): any {
    return {
      m: {
        openBrowser: async ({ url }: { url: string }) => {
          steps.push(`open ${url}`)
        },
        evalBrowserScript: async ({ script }: { script: string }) => {
          steps.push('caret')
          run(script)
        }
      },
      web: {
        evaluate: async (put: unknown, tone: unknown) => {
          expect(put).equals(fakeMicrophone)
          expect(tone).equals(toneWav())
          steps.push('microphone')
        }
      },
      get page() {
        throw new BlockedError('no page')
      }
    }
  }

  it('hides the caret, then fakes the microphone, in a page once it is open', async function () {
    const page = fakePage()
    const steps: string[] = []
    const session = masonBrowser(steps, page.run)
    await openTessPage(session, 'https://e2e.example.test/', {
      afterLoad: true
    })
    expect(steps).deep.equals([
      'open https://e2e.example.test/',
      'caret',
      'microphone'
    ])
    expect(page.styles).to.have.length(1)
  })

  it('adds nothing to an open page whose helpers went in before it', async function () {
    const steps: string[] = []
    const session = masonBrowser(steps, () => {})
    await openTessPage(session, 'https://e2e.example.test/')
    expect(steps).deep.equals(['open https://e2e.example.test/'])
  })

  it('reads the page through Mason only when its helpers go in after the load', async function () {
    const asked: unknown[] = []
    const ctx = {
      browser: async (size: unknown, emulation: unknown) => {
        asked.push([size, emulation])
        return masonBrowser([], () => {})
      }
    }
    const late = await tessBrowser(ctx, { liveClock: true, afterLoad: true })
    expect(typeof late.page.evaluate).equals('function')
    const early = await tessBrowser(ctx, { width: 1024, height: 700 })
    expect(() => early.page).throws(BlockedError)
    expect(asked).deep.equals([
      [
        { width: 1536, height: 900 },
        tessEmulation({ liveClock: true, afterLoad: true })
      ],
      [{ width: 1024, height: 700 }, tessEmulation()]
    ])
  })
})
