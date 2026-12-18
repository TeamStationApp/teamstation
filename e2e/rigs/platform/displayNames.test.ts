import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { HarnessContext } from '../../core/spec'
import { type FakeWeb, fakeWeb, here, meshSession } from '../umpires/web.test'
import {
  leavesReading,
  leavesWith,
  openChat,
  openPicker,
  openSettled,
  picturesOf,
  rowOf,
  tileBeside,
  tilesOf
} from './displayNames'

const PICTURE = 'https://media.example.test/pictures/lakes.png'

/**
 * A mesh browser over JSDOM. JSDOM lays nothing out, so each element is
 * given the band of the nearest box carrying `data-top` and `data-height`: a
 * list's rows, one under the other.
 */
function bandedWeb(html: string): FakeWeb {
  const web = fakeWeb(html)
  const { prototype } = web.dom.window.Element
  prototype.checkVisibility = () => true
  prototype.getBoundingClientRect = function (this: Element) {
    const banded = this.closest('[data-top]')
    const top = Number(banded?.getAttribute('data-top') ?? 0)
    const height = Number(banded?.getAttribute('data-height') ?? 0)
    const box: Partial<DOMRect> = {
      top,
      bottom: top + height,
      left: 0,
      right: 400,
      width: banded === null ? 0 : 400,
      height
    }
    return box as DOMRect
  }
  return web
}

/** Runs `read` over `here(web)`, with the page's `HTMLImageElement`, which `here` does not set. */
async function inNode<T>(
  web: FakeWeb,
  read: (web: FakeWeb) => Promise<T>
): Promise<T> {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'HTMLImageElement')
  Object.defineProperty(globalThis, 'HTMLImageElement', {
    value: web.dom.window.HTMLImageElement,
    configurable: true
  })
  try {
    return await read(here(web))
  } finally {
    if (before === undefined)
      Reflect.deleteProperty(globalThis, 'HTMLImageElement')
    else Object.defineProperty(globalThis, 'HTMLImageElement', before)
  }
}

/**
 * Runs `run` with every sleep shorter than 5 s recorded and over at once;
 * a longer timer is `web.evaluate`'s own bound, and is left alone.
 */
async function sleeps(run: () => Promise<void>): Promise<number[]> {
  const slept: number[] = []
  const native = globalThis.setTimeout
  globalThis.setTimeout = ((done: () => void, ms = 0) => {
    if (ms >= 5000) return native(done, ms)
    slept.push(ms)
    return native(done, 0)
  }) as typeof setTimeout
  try {
    await run()
  } finally {
    globalThis.setTimeout = native
  }
  return slept
}

const context = {
  stack: { origin: 'https://stack.example.test' }
} as unknown as HarnessContext

/** Rows as the app draws them: the name in a box of its own beside the tile. */
const LIST =
  '<div data-top="0" data-height="200">' +
  // A division drawing its league's picture, as React Native Web does: a
  // background and an image.
  '<div data-top="0" data-height="40">' +
  `<div><div style="background-image: url(&quot;${PICTURE}&quot;)"></div>` +
  `<img src="${PICTURE}"></div>` +
  '<div><span>Demo Regular n0nce</span></div></div>' +
  // A team with its initials.
  '<div data-top="50" data-height="40">' +
  '<div data-testid="emblem"><div>DH</div></div>' +
  '<div><span>Demo Hawks n0nce</span></div></div>' +
  // A person whose name and line under it share a column beside the tile.
  '<div data-top="100" data-height="40">' +
  '<div data-testid="emblem"><div>CR</div></div>' +
  '<div><div><span>Cal Ripken</span></div><span>Guardians: Ken Griffey</span></div></div>' +
  // A row with no tile at all.
  '<div data-top="150" data-height="40">' +
  '<div><span>Tileless</span></div><div><span>3 teams</span></div></div>' +
  '</div>'

describe('tileBeside', function () {
  it('finds the picture beside a name in a box of its own', async function () {
    const tile = await tileBeside(
      bandedWeb(LIST),
      'Demo Regular n0nce',
      'lakes.png'
    )
    expect(tile.pictures.length).greaterThan(0)
    for (const source of tile.pictures) expect(source).includes(PICTURE)
    expect(tile.letters).deep.equals([])
  })

  it('finds the letters beside a name, past the column it shares', async function () {
    const web = bandedWeb(LIST)
    expect(await tileBeside(web, 'Demo Hawks n0nce', 'lakes.png')).deep.equals({
      pictures: [],
      letters: ['DH']
    })
    expect(await tileBeside(web, 'Cal Ripken', 'lakes.png')).deep.equals({
      pictures: [],
      letters: ['CR']
    })
  })

  it('takes no other row’s tile for a row without one', async function () {
    const web = bandedWeb(LIST)
    const none = { pictures: [], letters: [] }
    expect(await tileBeside(web, 'Tileless', 'lakes.png')).deep.equals(none)
    expect(await tileBeside(web, 'Nobody', 'lakes.png')).deep.equals(none)
  })
})

describe('the display names pages', function () {
  it('reads tiles, pictures, leaves and rows alike from source and in Node', async function () {
    const web = bandedWeb(LIST)
    const reads: Array<[(page: FakeWeb) => Promise<unknown>, unknown]> = [
      [
        async page => await leavesWith(page, 'n0nce'),
        ['Demo Regular n0nce', 'Demo Hawks n0nce']
      ],
      [async page => await leavesReading(page, 'Tileless'), 1],
      [
        async page =>
          (await tilesOf(page, 'DH', '[data-testid="emblem"]')).length,
        1
      ],
      [
        async page => (await picturesOf(page, 'lakes.png')).length,
        // The background and the image.
        2
      ],
      [async page => await picturesOf(page, 'other.png'), []],
      [async page => await rowOf(page, 'Tileless'), 'Tileless3 teams'],
      [async page => await rowOf(page, 'Nobody'), ''],
      [
        async page => await tileBeside(page, 'Demo Regular n0nce', 'lakes.png'),
        { pictures: [`url("${PICTURE}")`, PICTURE], letters: [] }
      ],
      [
        async page => await tileBeside(page, 'Cal Ripken', 'lakes.png'),
        { pictures: [], letters: ['CR'] }
      ],
      [
        async page => await tileBeside(page, 'Tileless', 'lakes.png'),
        { pictures: [], letters: [] }
      ],
      [
        async page => await tileBeside(page, 'Nobody', 'lakes.png'),
        { pictures: [], letters: [] }
      ]
    ]
    for (const [read, answer] of reads) {
      expect(await read(web), String(read)).deep.equals(answer)
      expect(await inNode(web, read), String(read)).deep.equals(answer)
    }
  })

  it('opens chat past its age question, then leaves it 500 ms', async function () {
    const web = meshSession(
      fakeWeb('<p>I’m 18 or Older</p><p>Start conversation</p>')
    )
    const slept = await sleeps(async () => {
      await openChat(context, web, '/chat/new', 'Start conversation')
    })
    expect(slept).deep.equals([500])
    expect(web.calls.filter(([name]) => name === 'tapOn')).deep.equals([
      ['tapOn', { text: 'I’m 18 or Older', timeout: 15000 }]
    ])
    expect(web.calls[0]).deep.equals([
      'openLink',
      { link: 'https://stack.example.test/chat/new' }
    ])
  })

  it('opens chat, its picker and a settled page with no question asked', async function () {
    const web = here(
      fakeWeb('<p>Start conversation</p><input aria-label="Name">')
    )
    const slept = await sleeps(async () => {
      await openPicker(context, web, 'Ken')
      await openSettled(context, web, '/teams/t_1', 'Start conversation')
    })
    expect(slept).deep.equals([500, 500])
    expect(web.dom.window.document.querySelector('input')!.value).equals('Ken')
  })

  it('waits for the pictures shown to load before a settled page answers', async function () {
    const web = bandedWeb(LIST)
    // The images load 1 s in: those on screen and those the wait makes for
    // a background alike.
    const image = web.dom.window.HTMLImageElement.prototype
    Object.defineProperty(image, 'complete', {
      get: () => web.clock.now >= 1000,
      configurable: true
    })
    Object.defineProperty(image, 'naturalWidth', {
      get: () => (web.clock.now >= 1000 ? 256 : 0),
      configurable: true
    })
    const slept = await sleeps(async () => {
      await openSettled(context, web, '/groups/division/s_1', 'Demo Regular')
    })
    expect(slept).deep.equals([500])
    expect(web.clock.now).equals(1000)
    const loaded = here(web)
    await openSettled(context, loaded, '/groups/division/s_1', 'Demo Regular')
  })

  it('fails a settled page after 10 s, naming each picture that did not load', async function () {
    const web = bandedWeb(LIST)
    let error: unknown
    const slept = await sleeps(async () => {
      try {
        await openSettled(context, web, '/groups/division/s_1', 'Demo Regular')
      } catch (caught) {
        error = caught
      }
    })
    expect(slept).deep.equals([500])
    // The background's picture, loaded again, and the image's own source.
    expect(String(error)).contains(
      `pictures shown that did not load within 10000 ms: ${PICTURE}, ${PICTURE}`
    )
    expect(web.clock.now).equals(10000)
  })

  it('gives chat 30 s to show what it waits for', async function () {
    const web = fakeWeb('<p>Loading</p>')
    let error: unknown
    await openChat(context, web, '/chat', 'Demo Hawks').catch(
      (caught: unknown) => {
        error = caught
      }
    )
    expect(String(error)).contains('was not true within 30000 ms')
    expect(web.clock.now).equals(30000)
  })
})
