import { expect } from 'chai'
import { describe, it } from 'mocha'

import { isAssertion } from '../../core/result'
import {
  type FakeWeb,
  fakeWeb,
  here,
  type MeshSession,
  meshSession
} from '../umpires/web.test'
import {
  affiliationsBelowAddEmail,
  affiliationsInView,
  affiliationsText,
  hasLabel,
  leafCount,
  pillAndCount,
  playerRowLabel,
  sectionCount,
  switchesOf
} from './peopleSections'

type Box = [left: number, top: number, width: number, height: number]

/** `html` in a fake browser, each element with an id drawn at its box. */
function drawn(html: string, boxes: Record<string, Box> = {}): FakeWeb {
  const web = fakeWeb(html, 'https://stack.example.test/account')
  web.dom.window.HTMLElement.prototype.getBoundingClientRect = function (
    this: HTMLElement
  ) {
    const [left, top, width, height] = boxes[this.id] ?? [0, 0, 0, 0]
    return {
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height
    } as unknown as DOMRect
  }
  return web
}

/** Runs `check` as Mason runs a read, and once in Node so coverage counts it. */
async function both(
  make: () => FakeWeb,
  check: (web: MeshSession) => Promise<void>
): Promise<void> {
  await check(meshSession(make()))
  await check(meshSession(here(make())))
}

/** Two sections, each with its count, and a button in neither. */
const SECTIONS = `
  <section><header><b>Staff</b><i id="count" data-testid="settings-pill-count">3</i></header>
    <p><button id="add" aria-label="Add staff">Add</button></p></section>
  <section><i data-testid="settings-pill-count">7</i><button aria-label="Add player">Add</button></section>`
const LONE = '<button aria-label="Lone">Lone</button>'

/** Account: its Add email address, and the Affiliations under it. */
const ACCOUNT = `
  <div id="email" role="button">Add email address</div>
  <h2 id="heading">AFFILIATIONS</h2>
  <div id="list" data-testid="account-affiliations"><div id="row" aria-label="Open Ada Lee, Demo Hawks">Ada Lee</div></div>`
const IN_ORDER: Record<string, Box> = {
  email: [10, 100, 200, 40],
  heading: [10, 160, 200, 20],
  list: [10, 200, 300, 100]
}

describe('the people sections rig', function () {
  it('counts the leaves reading a text, not the lines naming it', async function () {
    await both(
      () =>
        drawn('<p><b>Ada Lee</b></p><i>Ada Lee</i><u>Ada Lee, Demo Hawks</u>'),
      async web => {
        expect(await leafCount(web, 'Ada Lee')).equals(2)
        expect(await leafCount(web, 'Uma Lee')).equals(0)
      }
    )
  })

  it('knows a label on the page', async function () {
    await both(
      () => drawn('<i aria-label="Say &quot;Hi&quot;"></i>'),
      async web => {
        expect(await hasLabel(web, 'Say "Hi"')).equals(true)
        expect(await hasLabel(web, 'Say')).equals(false)
      }
    )
  })

  it("reads the count of an element's own section", async function () {
    await both(
      () => drawn(SECTIONS + LONE),
      async web => {
        expect(await sectionCount(web, '[aria-label="Add staff"]')).equals('3')
        expect(await sectionCount(web, '[aria-label="Add player"]')).equals('7')
        expect(await sectionCount(web, '#gone')).equals(null)
      }
    )
    await both(
      () => drawn(LONE),
      async web => {
        expect(await sectionCount(web, '[aria-label="Lone"]')).equals(null)
      }
    )
  })

  it('measures an add pill and its count', async function () {
    await both(
      () =>
        drawn(SECTIONS, { add: [200, 10, 60, 32], count: [80, 14, 20, 24] }),
      async web => {
        expect(await pillAndCount(web, 'Add staff')).deep.equals({
          pill: { left: 200, top: 10, width: 60, height: 32 },
          count: { left: 80, top: 14, width: 20, height: 24 }
        })
        expect(await pillAndCount(web, 'Add nobody')).equals(null)
      }
    )
    await both(
      () => drawn(LONE),
      async web => {
        expect(await pillAndCount(web, 'Lone')).equals(null)
      }
    )
  })

  it('reads switches, native and drawn', async function () {
    await both(
      () =>
        drawn(
          '<input type="checkbox" role="switch" aria-label="Coach" checked disabled><div role="switch" aria-label="Scorer" aria-checked="true" aria-disabled="true"></div><div role="switch" aria-checked="false"></div>'
        ),
      async web => {
        expect(await switchesOf(web)).deep.equals([
          { label: 'Coach', on: true, locked: true },
          { label: 'Scorer', on: true, locked: true },
          { label: null, on: false, locked: false }
        ])
      }
    )
  })

  it('reads the Affiliations list once it is drawn', async function () {
    await both(
      () => drawn(ACCOUNT),
      async web => {
        expect(await affiliationsText(web)).equals('Ada Lee')
      }
    )
  })

  it('an Affiliations list never drawn is a failed check', async function () {
    const real = Date.now
    // Each look at the clock is a minute on, so the wait takes one read.
    let now = real()
    Date.now = () => (now += 60_000)
    try {
      const error = await affiliationsText(meshSession(drawn(''))).then(
        () => new Error('it did not fail'),
        (caught: unknown) => caught as Error
      )
      expect(isAssertion(error)).equals(true)
      expect(String(error)).contains('the Affiliations list')
    } finally {
      Date.now = real
    }
  })

  it('knows whether Affiliations is below Add email address', async function () {
    const cases: Array<[string, Record<string, Box>, boolean]> = [
      [ACCOUNT, IN_ORDER, true],
      [ACCOUNT, { ...IN_ORDER, email: [10, 400, 200, 40] }, false],
      ['<div role="button">Add email address</div>', {}, false],
      ['<div data-testid="account-affiliations"></div>', {}, false]
    ]
    for (const [html, boxes, below] of cases)
      await both(
        () => drawn(html, boxes),
        async web => {
          expect(await affiliationsBelowAddEmail(web)).equals(below)
        }
      )
  })

  it('reads the label of the row that opens a player', async function () {
    await both(
      () => drawn(ACCOUNT),
      async web => {
        expect(await playerRowLabel(web, 'Ada')).equals(
          'Open Ada Lee, Demo Hawks'
        )
        expect(await playerRowLabel(web, 'Uma')).equals(null)
      }
    )
  })

  it('knows whether the whole of Affiliations is in view and uncovered', async function () {
    /** The account drawn at `boxes`, under a bar covering the top `bar` px. */
    const under =
      (bar: number, boxes = IN_ORDER, html = ACCOUNT) =>
      (): FakeWeb => {
        const web = drawn(html, boxes)
        const { document } = web.dom.window
        document.elementFromPoint = (x: number, y: number) => {
          if (y < bar) return document.body
          const hit = Object.entries(boxes).find(
            ([, [left, top, width, height]]) =>
              x >= left && x < left + width && y >= top && y < top + height
          )
          return hit === undefined ? null : document.getElementById(hit[0])
        }
        return web
      }
    const cases: Array<[string, () => FakeWeb, boolean]> = [
      ['in view', under(60), true],
      ['its heading under the bar', under(180), false],
      [
        'past the end of the window',
        under(60, { ...IN_ORDER, list: [10, 200, 300, 5000] }),
        false
      ],
      [
        'above the window',
        under(0, { ...IN_ORDER, heading: [10, -30, 200, 20] }),
        false
      ],
      ['not drawn', under(60, IN_ORDER, ''), false]
    ]
    for (const [name, make, inView] of cases)
      await both(make, async web => {
        expect(await affiliationsInView(web), name).equals(inView)
      })
  })
})
