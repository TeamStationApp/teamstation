import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { PlaysApp } from '../plays/playsApp'
import { type FakeMason, fakeMason } from '../scoring/fakeMason'
import type { LinkedSentence } from './clipGame'
import {
  burnedSecond,
  clipView,
  controls,
  copiesSeen,
  linksInView,
  tapSentence,
  watchCopies
} from './clipWeb'

/** An element's place for `data-box`, which `recapPage` gives jsdom. */
const box = (x: number, y: number, w: number, h: number): string =>
  `data-box="${x},${y},${w},${h}"`

const PILLS =
  `<div data-testid="pill-band" ${box(0, 50, 393, 60)}></div>` +
  `<div data-testid="pill-band-glass" ${box(0, 0, 393, 114)}></div>` +
  `<div data-testid="gameSection"><div role="tablist" ${box(16, 56, 361, 44)}></div></div>`

const sentence = (text: string, y: number, x = 16): string =>
  `<div dir="auto" ${box(x, y, 200, 20)}>` +
  `<span role="link" dir="auto" ${box(x, y, 200, 20)}>${text}</span></div>`

const article = (inner: string): string =>
  `<div id="scroller" style="overflow-y: auto"><div data-testid="recap-article">${inner}</div></div>`

const player = (inner = ''): string =>
  `<div data-testid="recap-player"><div ${box(0, 114, 393, 221)}><video></video></div>${inner}</div>`

/** The recap page's `html` in a Mason browser with no puppeteer page. */
function recapPage(html: string): { app: PlaysApp; fake: FakeMason } {
  const fake = fakeMason(html)
  const { window } = fake
  window.innerHeight = 852
  // jsdom lays nothing out: an element is where its `data-box` says.
  const rectOf = (node: Element): DOMRect => {
    const [x, y, w, h] = (node.getAttribute('data-box') ?? '0,0,0,0')
      .split(',')
      .map(Number)
    return new window.DOMRect(x, y, w, h)
  }
  window.DOMRect ??= class {
    left: number
    top: number
    right: number
    bottom: number
    constructor(
      public x: number,
      public y: number,
      public width: number,
      public height: number
    ) {
      this.left = x
      this.top = y
      this.right = x + width
      this.bottom = y + height
    }
  }
  window.Element.prototype.getBoundingClientRect = function (this: Element) {
    return rectOf(this)
  }
  window.Element.prototype.getClientRects = function (this: Element) {
    return [rectOf(this)]
  }
  // The topmost is the last drawn there, as with no z-index set.
  window.document.elementFromPoint = (x: number, y: number) =>
    Array.from<Element>(window.document.querySelectorAll('[data-box]'))
      .filter(node => {
        const { left, top, right, bottom } = rectOf(node)
        return x >= left && x < right && y >= top && y < bottom
      })
      .pop() ?? null
  const app = { m: fake.m, web: fake.session } as unknown as PlaysApp
  return { app, fake }
}

/** Gives an element's read-only properties values of its own. */
function give(
  { dom }: FakeMason,
  selector: string,
  values: Record<string, unknown>
): void {
  const node = dom.window.document.querySelector(selector)
  for (const [name, value] of Object.entries(values))
    Object.defineProperty(node, name, { value, configurable: true })
}

const taps = ({ steps }: FakeMason): unknown[] =>
  steps.filter(([name]) => name === 'tapOn').map(([, options]) => options)

async function failureOf(act: Promise<unknown>): Promise<string> {
  try {
    await act
  } catch (error) {
    return (error as Error).message
  }
  return 'it did not fail'
}

const link = (text: string): LinkedSentence => ({
  text,
  play: 1,
  start: 10,
  end: 20
})

describe('clipView', function () {
  it('reads the page with no player open', async function () {
    const { app, fake } = recapPage(
      PILLS +
        article(
          sentence('A linked one.', 300) +
            `<div dir="auto" ${box(16, 340, 200, 20)}>A plain one.</div>`
        )
    )
    give(fake, '#scroller', {
      scrollTop: 120,
      scrollHeight: 2000,
      clientHeight: 852
    })
    expect(await clipView(app)).deep.equals({
      scroll: 120,
      scrollEnd: 1148,
      pillsBottom: 100,
      bandBottom: 110,
      glassBottom: 114,
      player: null,
      video: null,
      covered: false,
      waiting: false,
      message: null,
      tops: { 'A linked one.': 300, 'A plain one.': 340 },
      links: ['A linked one.']
    })
  })

  it('reads a player and its picture', async function () {
    const { app, fake } = recapPage(PILLS + player() + article(''))
    give(fake, 'video', {
      currentTime: 12.5,
      paused: false,
      muted: true,
      playbackRate: 1,
      readyState: 4
    })
    const view = await clipView(app)
    expect(view.player).deep.equals({ x: 0, y: 114, w: 393, h: 221 })
    expect(view.video).deep.equals({
      at: 12.5,
      paused: false,
      muted: true,
      rate: 1,
      ready: 4
    })
    expect([view.covered, view.waiting, view.message]).deep.equals([
      false,
      false,
      null
    ])
  })

  it('reads the cover, the spinner and a message in the place of a picture', async function () {
    const { app } = recapPage(
      '<div data-testid="recap-player"><div data-testid="recap-clip-cover"></div>' +
        '<div data-testid="recap-clip-waiting"></div>' +
        '<div data-testid="recap-clip-message">This video is gone.</div></div>'
    )
    const view = await clipView(app)
    expect([view.player, view.video]).deep.equals([null, null])
    expect([view.covered, view.waiting, view.message]).deep.equals([
      true,
      true,
      'This video is gone.'
    ])
  })
})

describe('linksInView', function () {
  it('leaves out what is under the pills, under the foot bar or no link', async function () {
    // Clear of the pills is below 140, clear of the foot bar above 722.
    const { app } = recapPage(
      PILLS +
        article(
          sentence('Lower.', 721) +
            sentence('Under the pills.', 140) +
            sentence('Upper.', 141) +
            sentence('Under the bar.', 722) +
            `<div dir="auto" ${box(16, 400, 200, 20)}>Plain.</div>`
        )
    )
    const wanted = [
      'Lower.',
      'Under the pills.',
      'Upper.',
      'Under the bar.',
      'Plain.'
    ].map(link)
    expect((await linksInView(app, wanted)).map(({ text }) => text)).deep.equal(
      ['Upper.', 'Lower.']
    )
  })
})

describe('tapSentence', function () {
  it("taps the link's middle", async function () {
    const { app, fake } = recapPage(
      article(sentence('Another.', 200) + sentence('This one.', 300, 21))
    )
    await tapSentence(app, 'This one.')
    expect(taps(fake)).deep.equals([{ point: '121,310' }])
  })

  it('fails for a sentence that is no link, and taps nothing', async function () {
    const { app, fake } = recapPage(
      article(`<div dir="auto" ${box(16, 300, 200, 20)}>Plain.</div>`)
    )
    expect(await failureOf(tapSentence(app, 'Plain.'))).equals(
      '"Plain." is not a link'
    )
    expect(taps(fake)).deep.equals([])
  })

  it('fails for a link something lies over, and taps nothing', async function () {
    const { app, fake } = recapPage(
      article(sentence('This one.', 300)) +
        `<div ${box(0, 290, 393, 60)}></div>`
    )
    expect(await failureOf(tapSentence(app, 'This one.'))).equals(
      'something lies over "This one."'
    )
    expect(taps(fake)).deep.equals([])
  })
})

describe('watchCopies', function () {
  it('notes how opaque each of two copies is, frame by frame', async function () {
    // The faded one is inside a box that fades too; its link is not a copy.
    const { app, fake } = recapPage(
      article(
        '<div style="opacity: 0.5"><div dir="auto" style="opacity: 0.5">Twice.</div></div>' +
          '<div dir="auto" style="opacity: 1"><span role="link" dir="auto" style="opacity: 1">Twice.</span></div>' +
          '<div dir="auto" style="opacity: 1">Once.</div>'
      )
    )
    await watchCopies(app, 'Twice.')
    const frame = async (): Promise<void> => {
      await new Promise(resolve => fake.window.requestAnimationFrame(resolve))
    }
    await frame()
    fake.window.document.querySelector('[dir="auto"]').remove()
    await frame()
    const frames = await copiesSeen(app)
    expect(frames[0]).deep.equals([0.25, 1])
    expect(frames[frames.length - 1]).deep.equals([1])
    fake.dom.window.close()
  })
})

describe('controls', function () {
  const cases = [
    ['1', 'shown'],
    ['0', 'hidden'],
    ['0.4', 'fading']
  ]
  for (const [opacity, expected] of cases) {
    it(`reads opacity ${opacity} as ${expected}`, async function () {
      const { app } = recapPage(
        player(
          `<div style="opacity: ${opacity}"><div data-testid="zoneIcon-play"></div></div>`
        )
      )
      expect(await controls(app)).equals(expected)
    })
  }

  it('reads a player with no controls as hidden', async function () {
    expect(await controls(recapPage(player()).app)).equals('hidden')
  })
})

describe('burnedSecond', function () {
  it('is undefined with no film', async function () {
    expect(await burnedSecond(recapPage(article('')).app)).equals(undefined)
  })

  it('is undefined for a picture of another width', async function () {
    const { app, fake } = recapPage(player())
    give(fake, 'video', { videoWidth: 1280 })
    expect(await burnedSecond(app)).equals(undefined)
  })

  it('reads the frame number without its last digit', async function () {
    const { app, fake } = recapPage(player())
    give(fake, 'video', { videoWidth: 640 })
    // `testsrc2`'s own 4 and 5, a byte a row, in the line's 2nd and 3rd cells.
    const cells: Record<number, string> = {
      1: '00000c1c3c6cccfe0c0c0c1e00000000',
      2: '0000fec0c0c0fc060606c67c00000000'
    }
    const data = new Uint8ClampedArray(96 * 16 * 4)
    for (const [cell, shape] of Object.entries(cells))
      Buffer.from(shape, 'hex').forEach((row, y) => {
        for (let x = 0; x < 8; x++)
          if (((row >> (7 - x)) & 1) === 1)
            data.set([255, 160, 0, 255], (y * 96 + Number(cell) * 8 + x) * 4)
      })
    const drawn: unknown[][] = []
    fake.window.HTMLCanvasElement.prototype.getContext = () => ({
      drawImage: (_film: unknown, ...at: unknown[]) => {
        drawn.push(at)
      },
      getImageData: () => ({ data })
    })
    // Frame 450 or so, at 30 a second.
    expect(await burnedSecond(app)).equals(15)
    expect(drawn).deep.equals([[4, 20, 96, 16, 0, 0, 96, 16]])
  })
})
