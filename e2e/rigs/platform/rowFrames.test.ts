import { expect } from 'chai'
import { describe, it } from 'mocha'

import { type FakeWeb, fakeWeb, meshSession } from '../umpires/web.test'
import {
  badgeProblem,
  easeProblem,
  rowSeries,
  type RowsFrame,
  type SeenBadge,
  type SeenRow,
  slideProblem,
  slideStart,
  steadyProblem,
  watchRows
} from './rowFrames'

const row = (
  id: number,
  name: string,
  top: number,
  more: Partial<SeenRow> = {}
): SeenRow => ({
  id,
  name,
  top,
  height: 72,
  nameHeight: 21,
  slide: null,
  badges: [],
  ...more
})
const frame = (...rows: SeenRow[]): RowsFrame => ({
  t: 0,
  rows,
  header: { height: 24, titleTop: 0 },
  below: 200
})

describe('what a recorded value did', () => {
  it('passes one that goes through values between its ends and stops at the last', () => {
    expect(easeProblem('a height', [83, 83, 80, 75, 72.4, 72])).equals(
      undefined
    )
    expect(easeProblem('a row that comes', [0, 0, 20, 60, 72])).equals(
      undefined
    )
    expect(easeProblem('a row that goes', [72, 40, 9, 0])).equals(undefined)
  })

  it('names one that jumps, passes an end, does not change or was never drawn', () => {
    expect(easeProblem('a height', [83, 83, 72, 72])).equals(
      'a height jumped from 83.0px to 72.0px with no frame between'
    )
    expect(easeProblem('a height', [83, 76, 70, 72])).equals(
      'a height went 2.0px past its end, from 83.0px to 72.0px'
    )
    expect(easeProblem('a height', [72, 78, 85, 83])).equals(
      'a height went 2.0px past its end, from 72.0px to 83.0px'
    )
    expect(easeProblem('a height', [72, 72, 72])).equals(
      'a height did not change (72.0px to 72.0px, 3 frames)'
    )
    expect(easeProblem('a height', [])).equals('a height was never drawn')
  })

  it('names a name drawn squashed', () => {
    expect(steadyProblem('a name', [21, 21.3, 21])).equals(undefined)
    expect(steadyProblem('a name', [21, 18.2, 21])).equals(
      'a name went between 18.2px and 21.0px'
    )
    expect(steadyProblem('a name', [])).equals('a name was never drawn')
  })
})

describe('one row through the frames', () => {
  it('is followed by its element, with no height while it is not there', () => {
    const frames = [
      frame(row(1, 'Babe Ruth', 0)),
      frame(row(2, 'Mike Piazza', 0, { height: 9 }), row(1, 'Babe Ruth', 9)),
      frame(row(2, 'Mike Piazza', 0), row(1, 'Ty Cobb', 73))
    ]
    expect(rowSeries(frames, 'Mike Piazza', 'height')).deep.equals([0, 9, 72])
    expect(rowSeries(frames, 'Ty Cobb', 'top')).deep.equals([0, 9, 73])
    expect(
      rowSeries([...frames].reverse(), 'Mike Piazza', 'height')
    ).deep.equals([72, 9, 0])
    expect(rowSeries(frames, 'Aaron Judge', 'top')).deep.equals([])
  })
})

describe('where a slide began', () => {
  /** Two rows trade places; the one now above has grown by `grown` since. */
  const trade = (off: number, grown = 0): RowsFrame[] => [
    frame(row(1, 'Babe Ruth', 100), row(2, 'Ty Cobb', 173)),
    frame(
      // A quarter played: three quarters of the way left.
      row(2, 'Ty Cobb', 100 + (73 + off) * 0.75, {
        height: 72 + grown,
        slide: { played: 0.25, by: (73 + off) * 0.75 }
      }),
      row(1, 'Babe Ruth', 173 + grown - 73 * 0.75, {
        slide: { played: 0.25, by: -73 * 0.75 }
      })
    ),
    frame(row(2, 'Ty Cobb', 100, { height: 83 }), row(1, 'Babe Ruth', 184))
  ]

  it('is where the rows stood, by the slide’s own clock', () => {
    for (const grown of [0, 4]) {
      expect(slideProblem(trade(0, grown), 'Ty Cobb')).equals(undefined)
      expect(slideProblem(trade(0, grown), 'Babe Ruth')).equals(undefined)
    }
    expect(slideStart(trade(0, 4), 'Babe Ruth')).deep.equals({
      stood: 100,
      began: 100,
      played: 0.25
    })
    expect(
      easeProblem('Ty Cobb', rowSeries(trade(0), 'Ty Cobb', 'top'))
    ).equals(undefined)
  })

  it('names one that began elsewhere, and a row that did not slide', () => {
    expect(slideProblem(trade(11), 'Ty Cobb')).equals(
      "Ty Cobb's row began its slide 11.0px from where it stood (184.0px, not 173.0px)"
    )
    const [before, , after] = trade(0)
    expect(slideProblem([before, after], 'Ty Cobb')).equals(
      "Ty Cobb's row did not slide"
    )
    // Already sliding as the recording starts, it was never seen to stand.
    expect(slideProblem(trade(0).slice(1), 'Ty Cobb')).equals(
      "Ty Cobb's row did not slide"
    )
  })
})

describe('a badge that changes its place in its row', () => {
  const badge = (more: Partial<SeenBadge>): SeenBadge => ({
    label: 'League admin',
    left: 80,
    top: 42,
    opacity: 1,
    leaving: false,
    ...more
  })
  const drawn = (...badges: SeenBadge[]): RowsFrame =>
    frame(row(1, 'Ty Cobb', 100, { badges }))
  const beside = { left: 250, top: 16 }

  it('passes an old one that fades where it stood as the new one fades in', () => {
    expect(
      badgeProblem(
        [
          drawn(badge({})),
          drawn(
            badge({ ...beside, opacity: 0.2 }),
            badge({ leaving: true, opacity: 0.7 })
          ),
          drawn(badge(beside))
        ],
        'Ty Cobb'
      )
    ).equals(undefined)
  })

  it('names one that swaps at once, or moves as it fades', () => {
    expect(
      badgeProblem([drawn(badge({})), drawn(badge(beside))], 'Ty Cobb')
    ).equals("Ty Cobb's old badge was not seen to leave")
    expect(
      badgeProblem(
        [drawn(badge({})), drawn(badge(beside), badge({ leaving: true }))],
        'Ty Cobb'
      )
    ).equals("Ty Cobb's new badge was whole at once, in no frame faint")
    expect(
      badgeProblem(
        [
          drawn(badge({})),
          drawn(
            badge({ ...beside, opacity: 0.2 }),
            badge({ leaving: true, top: 30 })
          )
        ],
        'Ty Cobb'
      )
    ).equals("Ty Cobb's old badge moved 12.0px as it faded")
  })
})

describe('the page’s own recording', () => {
  const person = (name: string, badge: string, gone = false): string =>
    `<div ${gone ? 'aria-hidden="true"' : ''} style="opacity: 0.5">
      <i data-testid="emblem"><b dir="auto">BR</b></i><b dir="auto">${name}</b>
      ${badge === '' ? '' : `<i data-testid="settings-pill-badge" style="opacity: 0.5">${badge}</i>`}
    </div>`
  const PAGE = `<section><h2><b dir="auto">ADMINS</b></h2><div>
      <div id="one">${person('Babe Ruth', 'League admin')}${person('Ty Cobb', '', true)}</div>
      <hr><div id="two">${person('Mike Piazza', '')}</div>
    </div></section>
    <section><b dir="auto">STAFF</b></section>`
  /** jsdom lays nothing out, plays no animation and draws no frame. */
  const page = (html: string, laidOut = true): FakeWeb => {
    const web = fakeWeb(html)
    const win = web.dom.window as unknown as Record<string, any>
    Object.defineProperty(win.HTMLElement.prototype, 'offsetParent', {
      get: () => (laidOut ? win.document.body : null)
    })
    win.Element.prototype.getAnimations = function (this: Element): unknown[] {
      const other = { animationName: 'spin', effect: null }
      if (this.id !== 'one') return [other]
      const effect = { getComputedTiming: () => ({ progress: 0.25 }) }
      return [other, { animationName: 'REA-LAYOUT-3', effect }]
    }
    win.DOMMatrix = class {
      m42 = 54
    }
    win.MessageChannel = class {
      port1: { onmessage: (() => void) | null } = { onmessage: null }
      port2 = {
        postMessage: () => {
          this.port1.onmessage!()
        }
      }
    }
    const waiting: Array<() => void> = []
    win.requestAnimationFrame = (draw: () => void) => waiting.push(draw)
    win.drawFrame = () => {
      waiting.splice(0).forEach(draw => {
        draw()
      })
    }
    return web
  }
  const record = async (web: FakeWeb, draws: number): Promise<RowsFrame[]> => {
    const session = meshSession(web)
    const stop = await watchRows(session, 'ADMINS', 'STAFF')
    const win = web.dom.window as unknown as { drawFrame: () => void }
    for (let i = 0; i < draws; i++) win.drawFrame()
    const frames = await stop()
    // Told to stop, it draws no more.
    win.drawFrame()
    win.drawFrame()
    expect(await stop()).deep.equals([])
    return frames
  }

  it('reads each row, its slide and its badges, once a frame', async () => {
    const frames = await record(page(PAGE), 3)
    expect(frames).has.length(3)
    const [first, second] = frames[2].rows
    expect(first).deep.include({
      id: 1,
      name: 'Babe Ruth',
      slide: { played: 0.25, by: 54 }
    })
    expect(first.badges).deep.equals([
      { label: 'League admin', left: 0, top: 0, opacity: 0.25, leaving: false }
    ])
    expect(second).deep.include({
      id: 2,
      name: 'Mike Piazza',
      slide: null,
      badges: []
    })
  })

  it('does not take a row under another screen, hidden whole, for one that leaves', async () => {
    const [first] = (
      await record(page(`<main aria-hidden="true">${PAGE}</main>`), 1)
    )[0].rows
    expect(first.name).equals('Babe Ruth')
    expect(first.badges.map(badge => badge.leaving)).deep.equals([false])
  })

  it('leaves out frames in which the list is not laid out', async () => {
    expect(await record(page(PAGE, false), 2)).deep.equals([])
    const empty = '<b dir="auto">ADMINS</b><b dir="auto">STAFF</b>'
    expect((await record(page(empty), 1))[0].rows).deep.equals([])
  })
})
