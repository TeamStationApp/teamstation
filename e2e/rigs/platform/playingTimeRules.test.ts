import { expect } from 'chai'
import { describe, it } from 'mocha'

import { isWaitTimeout } from '../../core/masonPage'
import type { HarnessContext } from '../../core/spec'
import { type FakeWeb, fakeWeb, here } from '../umpires/web.test'
import {
  bodyText,
  choose,
  DIVISION_SUBTITLE,
  drag,
  expectPlaced,
  grayed,
  holds,
  labels,
  openRules,
  openSettings,
  pillTabs,
  placed,
  readRules,
  save,
  showMiddle,
  shown,
  showTop,
  steppers,
  switched,
  toggle
} from './playingTimeRules'

const LIMIT = 'Catcher Inning Limit'

/**
 * A rules screen: two switches, a pill at its row's right with `None`
 * chosen, and a stepper. `data-box` is an element's left, top, right and
 * bottom.
 */
const RULES = `
  <p>${DIVISION_SUBTITLE}</p>
  <input type="checkbox" role="switch" aria-label="Require Defensive Playing Time" checked>
  <input type="checkbox" role="switch" aria-label="No Consecutive Sits" disabled>
  <div data-box="0,0,400,60" style="padding-right: 10px">
    <div data-box="10,0,200,60"><span>${LIMIT}</span></div>
    <div role="tablist" aria-label="${LIMIT}" data-testid="segmented-pill" data-box="210,10,390,50">
      <div data-testid="segmented-pill-fill" data-box="300,10,390,50"></div>
      <div role="tab" aria-label="3" aria-selected="false" data-box="210,10,300,50" style="padding-left: 5px"><span>3</span></div>
      <div role="tab" aria-label="None" aria-selected="true" data-box="300,10,390,50" style="padding-left: 20px"><span>None</span></div>
    </div>
  </div>
  <div data-box="0,100,400,160" style="padding-right: 10px">
    <div data-box="10,100,150,160">Max Sits Per Game</div>
    <div data-box="300,110,390,150">
      <div role="button" aria-label="Increase Max Sits Per Game">+</div>
    </div>
  </div>
  <div role="button" aria-label="Playing Time Rules, Off">Playing Time Rules</div>
  <div role="button">Save</div>`

/** `html` laid out by its `data-box`es, with what JSDOM lacks stubbed. */
function rulesWeb(html = RULES): FakeWeb {
  const web = fakeWeb(html)
  const win = web.dom.window
  win.Element.prototype.getBoundingClientRect = function (this: Element) {
    const [left, top, right, bottom] = String(
      this.getAttribute('data-box') ?? '0,0,0,0'
    )
      .split(',')
      .map(Number)
    const box: Partial<DOMRect> = {
      left,
      top,
      right,
      bottom,
      width: right - left,
      height: bottom - top
    }
    return box as DOMRect
  }
  // A name whose title takes two lines, the first in two runs.
  win.Range.prototype.getClientRects = () =>
    [{ top: 0 }, { top: 0.2 }, { top: 20 }] as unknown as DOMRectList
  win.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    web.calls.push(['scrollIntoView', this.getAttribute('aria-label')])
  }
  web.m.dragAndDrop = async (value: unknown) => {
    web.calls.push(['dragAndDrop', value])
  }
  return web
}

/** Runs `run` with every sleep shorter than 5 s over at once. */
async function quick<T>(run: () => Promise<T>): Promise<T> {
  const native = globalThis.setTimeout
  globalThis.setTimeout = ((done: () => void, ms = 0) =>
    native(done, ms >= 5000 ? ms : 0)) as typeof setTimeout
  try {
    return await run()
  } finally {
    globalThis.setTimeout = native
  }
}

/** A context that keeps each checkpoint's name. */
function context(): { ctx: HarnessContext; names: string[] } {
  const names: string[] = []
  const ctx = {
    stack: { origin: 'https://stack.example.test' },
    checkpoint: async (name: string) => {
      names.push(name)
    }
  } as unknown as HarnessContext
  return { ctx, names }
}

/** What `run` threw. */
async function thrown(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
  } catch (error) {
    return error
  }
  throw new Error('nothing was thrown')
}

describe('the playing time rules rig', function () {
  it('reads switches, pills, steppers and text, from source and in Node', async function () {
    for (const web of [rulesWeb(), here(rulesWeb())]) {
      expect(await switched(web, 'Require Defensive Playing Time')).equals(true)
      expect(await switched(web, 'No Consecutive Sits')).equals(false)
      expect(await grayed(web)).deep.equals(['No Consecutive Sits'])
      expect(await holds(web, LIMIT)).deep.equals({
        selected: 'None',
        disabled: false
      })
      expect(await labels(web, LIMIT)).deep.equals(['3', 'None'])
      expect(await shown(web, LIMIT)).equals(true)
      expect(await shown(web, 'Division Tracking')).equals(false)
      expect(await bodyText(web)).contains(DIVISION_SUBTITLE)
      // The pill's round end is 20 px: 5 px of padding does not clear it.
      expect(await pillTabs(web)).deep.equals([
        { text: '3', fits: true, clear: false },
        { text: 'None', fits: true, clear: true }
      ])
      expect(await steppers(web)).deep.equals([
        {
          row: 'Increase Max Sits Per Game',
          right: true,
          placed: true,
          nameWidth: 140
        }
      ])
      expect(await quick(async () => await placed(web))).deep.equals([
        {
          row: LIMIT,
          right: true,
          clear: true,
          below: false,
          covers: true,
          nameWidth: 190,
          lines: 2
        }
      ])
      await quick(async () => {
        await expectPlaced(web)
        await expectPlaced(web, true)
      })
    }
  })

  it('breaks on a switch or a pill the page lacks, as $eval did', async function () {
    const web = rulesWeb('')
    for (const read of [
      async () => await switched(web, 'Gone'),
      async () => await holds(web, 'Gone')
    ]) {
      const error = await thrown(read)
      expect(String(error)).contains('web.evaluate: ')
      expect(isWaitTimeout(error)).equals(false)
    }
  })

  it('opens settings and rules, saves, and numbers a repeated checkpoint', async function () {
    const web = rulesWeb()
    const { ctx, names } = context()
    await quick(async () => {
      await openSettings(ctx, web, 'division', 'sea_1')
      await openRules(web, 'Off', DIVISION_SUBTITLE)
      await toggle(web, 'No Consecutive Sits')
      await save(ctx, web, 'division')
      await save(ctx, here(web), 'division')
    })
    expect(names).deep.equals([
      'division-settings',
      'division-rules-saved',
      // `here` answers another session, so its count starts afresh.
      'division-rules-saved'
    ])
    await openSettings(ctx, web, 'division', 'sea_1')
    expect(names.at(-1)).equals('division-settings-2')
    expect(
      web.calls.filter(([name]) => name === 'tapOn').map(([, value]) => value)
    ).deep.equals([
      {
        css: '[role="button"][aria-label="Playing Time Rules, Off"]',
        timeout: 15000
      },
      {
        css: '[role="switch"][aria-label="No Consecutive Sits"]',
        timeout: 15000
      },
      { text: 'Save', role: 'button', timeout: 15000 },
      { text: 'Save', role: 'button', timeout: 15000 }
    ])
  })

  it('chooses, drags, and shows the top and the middle', async function () {
    const web = rulesWeb()
    await quick(async () => {
      await choose(web, LIMIT, 'None')
      await drag(web, LIMIT, '3', 'None')
      await showMiddle(web, `[aria-label="${LIMIT}"]`)
      await showTop(web, DIVISION_SUBTITLE)
    })
    expect(web.calls.map(([name]) => name)).includes.members([
      'tapOn',
      'dragAndDrop',
      'scrollIntoView'
    ])
    expect(web.clock.now).equals(0)
  })

  it('gives each wait 30 s, and runs out as a failed check', async function () {
    const { ctx } = context()
    const waits: Array<[string, (web: FakeWeb) => Promise<void>]> = [
      [
        'openRules',
        async web => {
          await openRules(web, 'Off', DIVISION_SUBTITLE)
        }
      ],
      [
        'choose',
        async web => {
          await choose(web, LIMIT, '3')
        }
      ],
      [
        'drag',
        async web => {
          await drag(web, LIMIT, 'None', '3')
        }
      ],
      [
        'showMiddle',
        async web => {
          await showMiddle(web, '#gone')
        }
      ],
      [
        'save',
        async web => {
          await save(ctx, web, 'team')
        }
      ]
    ]
    for (const [name, wait] of waits) {
      const web = rulesWeb('<p>Loading</p>')
      const error = await thrown(async () => {
        await wait(web)
      })
      expect(
        isWaitTimeout(error) && error.lastError === undefined,
        name
      ).equals(true)
      expect(web.clock.now, name).equals(30000)
    }
    // Its row is there, but the rules never load.
    const unloaded = rulesWeb(
      `<p>${DIVISION_SUBTITLE}</p><div role="button" aria-label="Playing Time Rules, Off"></div>`
    )
    const error = await thrown(async () => {
      await openRules(unloaded, 'Off', DIVISION_SUBTITLE)
    })
    expect(isWaitTimeout(error)).equals(true)
  })

  it('reads the stored rules through the page’s API', async function () {
    const web = rulesWeb('')
    const asked: string[] = []
    const win = web.dom.window as unknown as Record<string, unknown>
    win.fetch = async (where: string) => {
      asked.push(where)
      return {
        status: 200,
        text: async () =>
          '{"playingTimeRules":null,"divisionPlayingTimeRules":null}'
      }
    }
    expect((await readRules(web, 'division', 'sea_1')).playingTimeRules).equals(
      null
    )
    await readRules(web, 'team', 't_1')
    expect(asked).deep.equals(['/api/v1/divisions/sea_1', '/api/v1/teams/t_1'])
  })
})
