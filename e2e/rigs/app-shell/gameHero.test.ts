import { AssertionError, expect } from 'chai'
import { describe, it } from 'mocha'

import { isWaitTimeout } from '../../core/masonPage'
import { type FakeWeb, fakeWeb, here, meshSession } from '../umpires/web.test'
import {
  actionTop,
  measurePills,
  measureRow,
  readHeroCard,
  sectionPills,
  shownText,
  waitForPath,
  waitForText
} from './gameHero'

/** A label a selector built from it would break on. */
const ODD = 'Say "Hi"] now'

/** One hero action: a button, its pill, and the pill's label. */
const action = (id: string, label: string): string =>
  `<div id="${id}" role="button" aria-label="${label.replace(/"/g, '&quot;')}"><div id="${id}-pill" style="padding-left: 12px; padding-right: 10px; background-color: rgb(1, 2, 3)"><span>${label}</span></div></div>`

/** A game page over a covered one, which keeps its own hero. */
const GAME = `
  <div data-scene-role="under">
    <div data-testid="event-hero"><div>Covered</div></div>
    <div data-testid="game-hero-actions">${action('covered', 'Covered')}</div>
    <div aria-label="Game sections"><div role="tab">Covered</div></div>
  </div>
  <div data-scene-role="top">
    <div id="card" data-testid="event-hero"><div id="home">Harbor Seals</div><div></div><div id="date">Sat, Jun 6</div></div>
    <div id="row" data-testid="game-hero-actions" style="padding-left: 16px; column-gap: 8px">${action('score', 'Score')}${action('odd', ODD)}<div id="bare" role="button"></div></div>
    <div aria-label="Game sections"><div id="info" role="tab" aria-label="Info">i</div><div id="box" role="button">Box score</div></div>
  </div>`

type Box = [x: number, y: number, width: number, height: number]

/** Where each element of `GAME` is drawn. */
const BOXES: Record<string, Box> = {
  card: [10, 20, 300, 100],
  home: [20, 30, 100, 16],
  date: [20, 50, 80, 14],
  row: [10, 130, 300, 48],
  score: [26, 130, 70, 48],
  'score-pill': [26, 136, 70, 36],
  odd: [104, 131, 90, 48],
  info: [10, 200, 40, 30],
  box: [60, 201, 80, 30]
}

/** `html` in a fake browser with the geometry jsdom lacks. */
function game(html = GAME, url?: string): FakeWeb {
  const web = fakeWeb(html, url)
  const win = web.dom.window
  const rect = ([x, y, width, height]: Box): DOMRect =>
    ({
      x,
      y,
      left: x,
      top: y,
      width,
      height,
      right: x + width,
      bottom: y + height
    }) as unknown as DOMRect
  win.HTMLElement.prototype.getBoundingClientRect = function (
    this: HTMLElement
  ) {
    return rect(BOXES[this.id] ?? [0, 0, 0, 0])
  }
  win.Range.prototype.getBoundingClientRect = () => rect([0, 0, 33, 12])
  win.HTMLCanvasElement.prototype.getContext = (() => ({
    font: '',
    measureText: (text: string) => ({ width: text.length * 7 })
  })) as unknown as HTMLCanvasElement['getContext']
  return web
}

/** Runs `check` as Mason runs a read, and once in Node so coverage counts it. */
async function both(
  check: (web: FakeWeb) => Promise<void>,
  html?: string
): Promise<void> {
  await check(meshSession(game(html)))
  await check(here(game(html)))
}

/** What `wait` rejected with. */
async function failure(wait: Promise<unknown>): Promise<unknown> {
  return await wait.then(
    () => undefined,
    (error: unknown) => error
  )
}

describe('the game hero rig', function () {
  it("measures the top scene's action row", async function () {
    await both(async web => {
      const button = { padding: 12, color: 'rgb(1, 2, 3)', textWidth: 33 }
      expect(await measureRow(web)).deep.equals({
        width: web.dom.window.innerWidth,
        left: 10,
        rowWidth: 300,
        padding: 16,
        gap: 8,
        slots: [
          { top: 130, width: 70 },
          { top: 131, width: 90 },
          { top: 0, width: 0 }
        ],
        buttons: [
          { label: 'Score', left: 26, top: 130, width: 70, ...button },
          { label: ODD, left: 104, top: 131, width: 90, ...button },
          {
            label: '',
            left: 0,
            top: 0,
            width: 0,
            textWidth: 0,
            padding: 0,
            color: ''
          }
        ]
      })
    })
  })

  it('measures the pills asked for that the page has', async function () {
    await both(async web => {
      const { innerWidth, pills } = await measurePills(web, [
        'Score',
        'Coach',
        ODD
      ])
      expect(innerWidth).equals(web.dom.window.innerWidth)
      expect(pills.map(pill => pill.name)).deep.equals(['Score', ODD])
      expect(pills[0]).deep.equals({
        label: 'Score',
        name: 'Score',
        left: 26,
        right: 96,
        height: 48,
        shellHeight: 36,
        padding: 12,
        contentWidth: 48,
        textWidth: 35
      })
    })
  })

  it('leaves out a button with no pill', async function () {
    await both(async web => {
      expect((await measurePills(web, ['Score'])).pills).deep.equals([])
    }, '<div data-testid="game-hero-actions"><div role="button" aria-label="Score"></div></div>')
  })

  it("reads the hero card's box and each run of text", async function () {
    await both(async web => {
      expect(await readHeroCard(web)).deep.equals({
        box: { x: 10, y: 20, width: 300, height: 100 },
        all: 'Harbor SealsSat, Jun 6',
        texts: [
          { text: 'Harbor Seals', x: 20, y: 30, right: 120, bottom: 46 },
          { text: 'Sat, Jun 6', x: 20, y: 50, right: 100, bottom: 64 }
        ]
      })
    })
  })

  it('reads the section pills, by name or by text', async function () {
    await both(async web => {
      expect(await sectionPills(web)).deep.equals([
        { label: 'Info', left: 10, top: 200 },
        { label: 'Box score', left: 60, top: 201 }
      ])
    })
  })

  it("finds an action's top by its label, whatever the label holds", async function () {
    await both(async web => {
      expect(await actionTop(web, 'Score')).equals(130)
      expect(await actionTop(web, ODD)).equals(131)
      expect(await actionTop(web, 'Coach')).equals(undefined)
    })
  })

  it('answers nothing on a page with no hero', async function () {
    await both(async web => {
      expect(await measureRow(web)).equals(null)
      expect((await measurePills(web, ['Score'])).pills).deep.equals([])
      expect(await readHeroCard(web)).equals(null)
      expect(await sectionPills(web)).deep.equals([])
      expect(await actionTop(web, 'Score')).equals(undefined)
    }, '<p>Home</p>')
  })

  it('measures a hero on a page with no covered scene', async function () {
    await both(async web => {
      expect((await readHeroCard(web))?.all).equals('Alone')
    }, '<div data-testid="event-hero"><div>Alone</div></div>')
  })

  it('reads the shown text, and waits for text until its deadline', async function () {
    await both(async web => {
      expect(await shownText(web)).contains('Harbor Seals')
      await waitForText(web, 'Harbor Seals')
    })
    const web = game()
    const error = await failure(waitForText(web, 'Full game scoring', 1000))
    expect(isWaitTimeout(error)).equals(true)
    // The page answered to the end, so this is a failed check.
    expect((error as { lastError?: unknown }).lastError).equals(undefined)
    expect(web.clock.now).equals(1000)
  })

  it("waits until the address's path matches", async function () {
    const web = game(GAME, 'https://stack.example.test/games/gam_1?tab=info')
    await waitForPath(web, path => path === '/games/gam_1', 'the game')
    const error = await failure(
      waitForPath(web, path => path.includes('/teams/'), 'the team page', 0)
    )
    expect(error).instanceOf(AssertionError)
    expect(String(error))
      .contains('Timed out waiting for the team page')
      .and.contains('/games/gam_1')
  })

  it('waits for a path through a read the navigation breaks, and ends on the error of one that stays broken', async function () {
    const web = game(GAME, 'https://stack.example.test/teams/tea_1')
    const read = web.m.evalBrowserScript
    let reads = 0
    web.m.evalBrowserScript = async (value: { script: string }) => {
      reads += 1
      if (reads === 1) throw new Error('Execution context was destroyed')
      return await read(value)
    }
    await waitForPath(web, path => path.includes('/teams/'), 'the team page')
    expect(reads).equals(2)

    web.m.evalBrowserScript = async () => {
      throw new Error('the page is gone')
    }
    const error = await failure(
      waitForPath(web, () => true, 'the team page', 0)
    )
    expect(error).not.instanceOf(AssertionError)
    expect(String(error)).contains('the page is gone')
  })
})
