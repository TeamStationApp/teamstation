import { expect } from 'chai'
import { describe, it } from 'mocha'

import { type FakeWeb, fakeWeb, meshSession } from '../umpires/web.test'
import {
  focusBefore,
  focusedLabel,
  holdReads,
  letGo,
  letGoOncePressed,
  opened,
  untilHeld,
  watchFocus
} from './heldList'

const PAGE = `<div id="app"></div>
  <i tabindex="0" aria-label="Back"></i>
  <i tabindex="0" aria-label="Babe Ruth"></i>`

/** A page whose React tree holds a client, and that answers every read. */
function page(): {
  web: FakeWeb
  reads: string[]
  read: (url: string) => void
  drawFrame: () => void
} {
  const web = fakeWeb(PAGE)
  const win = web.dom.window as unknown as Record<string, any>
  const reads: string[] = []
  win.Request = class {
    constructor(readonly url: string) {}
  }
  win.fetch = async (url: string) => {
    reads.push(url)
  }
  const client = { doFetch: win.fetch }
  win.document.querySelector('#app').__reactContainer$1 = {
    stateNode: { current: { memoizedProps: { client } } }
  }
  Object.defineProperty(win.HTMLElement.prototype, 'offsetParent', {
    get: () => win.document.body
  })
  const waiting: Array<() => void> = []
  win.requestAnimationFrame = (draw: () => void) => waiting.push(draw)
  return {
    web,
    reads,
    read: url => {
      client.doFetch(url).catch(() => undefined)
    },
    drawFrame: () => {
      waiting.splice(0).forEach(draw => {
        draw()
      })
    }
  }
}
const soon = async (ms = 0): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

describe('a list whose read is held', () => {
  it('waits until it is let go, and holds no other read', async () => {
    const { web, reads, read } = page()
    const session = meshSession(web)
    await holdReads(session, '/people')
    read('/divisions/div_1/people')
    read('/me')
    await untilHeld(session)
    await soon()
    expect(reads).deep.equals(['/me'])
    await letGo(session)
    await soon()
    expect(reads).deep.equals(['/me', '/divisions/div_1/people'])
    // Held again, in the same page.
    await holdReads(session, '/people')
    read('/people')
    await soon()
    expect(reads).has.length(2)
  })

  it('goes once the pointer is down, and counts the screens opened', async () => {
    const { web, reads, read } = page()
    const session = meshSession(web)
    await holdReads(session, '/people')
    read('/people')
    await letGoOncePressed(session, 5)
    await soon(10)
    expect(reads).deep.equals([])
    const { document, history, Event } = web.dom.window
    document.dispatchEvent(new Event('pointerdown'))
    await soon(20)
    expect(reads).deep.equals(['/people'])
    expect(await opened(session)).equals(0)
    history.pushState({}, '', '/people/usr_1')
    expect(await opened(session)).equals(1)
  })
})

describe('the focus of a row', () => {
  it('is reached by one Tab, and is watched frame by frame', async () => {
    const { web, drawFrame } = page()
    const session = meshSession(web)
    await focusBefore(session, 'Babe Ruth')
    expect(await focusedLabel(session)).equals('Back')
    const stop = await watchFocus(session)
    drawFrame()
    web.dom.window.document
      .querySelector<HTMLElement>('[aria-label="Babe Ruth"]')!
      .focus()
    drawFrame()
    expect(await stop()).deep.equals({ frames: 2, lost: 1 })
    drawFrame()
    expect(await stop()).deep.equals({ frames: 0, lost: 0 })
    let said = ''
    await focusBefore(session, 'Ty Cobb').catch((error: unknown) => {
      said = String(error)
    })
    expect(said).contains('nothing to focus before "Ty Cobb"')
  })
})
