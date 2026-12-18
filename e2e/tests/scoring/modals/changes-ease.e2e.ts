import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'

import type { FixtureManifest } from '../../../core/fixtures'
import type { HarnessContext, WebSession } from '../../../core/spec'
import { defineHarness } from '../../../core/spec'
import { appFetchThroughWindow } from '../../../rigs/appFetch'
import { dropRunner } from '../../../rigs/fieldPointer'
import {
  openErrorCredit,
  openReasons,
  openWhoPutOut,
  PHONE,
  sheetStill
} from '../../../rigs/scoring/decisionSheets'
import {
  flashProblem,
  slowTimers,
  watchDrawnPart
} from '../../../rigs/scoring/drawnPart'
import {
  colorsCross,
  normalMotion,
  SLOWER,
  slowMotion
} from '../../../rigs/scoring/motionSteps'
import { MotionWalk } from '../../../rigs/scoring/motionWalk'
import { oneWayProblem, turnBack, watchTop } from '../../../rigs/scoring/oneWay'
import {
  basesOf,
  gone,
  labelled,
  labelStarts,
  overrideBases,
  type Scoring,
  shown,
  tap,
  withScoring
} from '../../../rigs/scoring/port/home-runs-a'
import {
  openRosters,
  type Rosters,
  WORLD
} from '../../../rigs/scoring/port/rosters-and-defense'
import { micAtRest } from '../../../rigs/scoring/rosterFooter'
import { openScoringBrowser, pageFor } from '../../../rigs/scoring/scoringPage'
import { thumbProblem, watchThumb } from '../../../rigs/scoring/selectorThumb'
import { openShortRosters } from '../../../rigs/scoring/shortWindow'
import { openWebScorer, type WebScorer } from '../../../rigs/scoring/webScorer'

/**
 * The changes of the scoring sheets, the roster editor's sheets and the
 * coach's that no other row judges frame by frame: each sheet as it comes
 * and as it goes, and what changes in one while it is up. A walk goes on past
 * a flag and names them all at its end.
 */

const SHEET = '[data-testid="Scoring sheet"]'

/** Save or Discard Changes. */
const QUESTION = '[data-testid="Unsaved changes"]'

/** The menu a sheet is chosen from, which leaves as the sheet comes. */
const MENU = [
  'scoring-menu',
  'scoring-menu-label',
  'Dismiss scoring menu',
  'Exit Current Game',
  'Settings',
  'Overrides',
  'End Half Inning',
  'Set Team Rosters',
  'Swap Home and Away',
  'End Game',
  /^resets all game plays$/
]

/**
 * A sheet, its scrim and what it asks. The field's own controls, which change
 * with the play under a sheet over it, are not the sheet's to ease.
 */
const SHEET_ALONE =
  /^(Scoring sheet|Dismiss sheet|Error by|Putout by|Yes, send back)/

/** The search field's own button, which stands there only over words. */
const SEARCH_CLEAR = ['Clear search', 'close', 'Search players']

/** Of a player's settings, the message and a field above it, not Save's spinner. */
const SAVED = /^(Saved\.|Jersey number)$/

/**
 * The tabs of the roster sheet's first frame, which measure themselves in it:
 * it stands wholly under the window's edge.
 */
const TABS = [
  /^Roster selector (fit|thumb)$/,
  'Scoring selector outline',
  'Roster',
  'Lineup',
  'Defense'
]

/** Scrolls a control into view first, so that a press scrolls nothing as it is judged. */
async function bring(r: Rosters, label: string): Promise<void> {
  await r.page.evaluate(
    `document.querySelector(${JSON.stringify(`[aria-label="${label}"]`)})?.scrollIntoView({ block: 'center' })`
  )
  await r.idle()
}

/** Holds the page's reads whose path `window.__hold` matches until let go. */
const HOLD = `(() => {
  if (window.__letGo != null) return
  const own = window.fetch.bind(window)
  let waiting = []
  window.__held = () => waiting.length
  window.__letGo = () => {
    window.__hold = null
    const now = waiting
    waiting = []
    now.forEach(go => { go() })
  }
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : String(input && input.url ? input.url : input)
    const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase()
    if (method !== 'GET' || window.__hold == null || !new RegExp(window.__hold).test(url))
      return own(input, init)
    return new Promise(resolve => { waiting.push(resolve) }).then(() => own(input, init))
  }
})()`

type Page = WebSession['page']

async function hold(page: Page, reads: string): Promise<void> {
  await appFetchThroughWindow(page)
  await page.evaluate(HOLD)
  await page.evaluate(`window.__hold = ${JSON.stringify(reads)}`)
}

async function letGo(page: Page): Promise<void> {
  await page.evaluate('window.__letGo()')
}

/** The scoring screen afresh, with nothing up, its motion slowed. */
async function afresh(s: Scoring): Promise<void> {
  await s.scorer.go(s.path)
  await shown(s, labelled('Open scoring menu'), 60000)
  await slowMotion(s.page)
}

async function decisionWalk(s: Scoring, walk: MotionWalk): Promise<void> {
  const again = async (): Promise<void> => {
    await afresh(s)
  }
  const cancelled = (option: string) => async () => {
    await tap(s, 'Cancel')
    await gone(s, option)
  }
  await overrideBases(s, basesOf(1))
  await slowMotion(s.page)
  await walk.part(
    'the tiebreaker',
    async () => {
      const setup = labelled('Place runner on base')
      const runner = labelStarts('Select runner')
      await shown(s, `${labelled('Ball')}:not([aria-disabled="true"])`, 30000)
      await tap(s, 'More')
      await shown(s, labelled('Place a Runner (Tiebreaker)'))
      await walk.step(
        'tiebreaker setup slides up',
        async () => {
          await tap(s, 'Place a Runner (Tiebreaker)')
          await shown(s, setup)
        },
        { only: /^Scoring sheet|^Place runner on base$|^Set Outs/ }
      )
      await sheetStill(s)
      await walk.step('setup gives way to the bases', async () => {
        await tap(s, 'Place runner on base')
        await gone(s, setup)
        await shown(s, labelled('Place runner on 2B'))
      })
      await walk.step('the bases give way to the runners', async () => {
        await tap(s, 'Place runner on 2B')
        await shown(s, runner)
      })
      await sheetStill(s)
      await walk.step('the runners slide down to the bases', async () => {
        await tap(s, 'Cancel')
        await gone(s, runner)
      })
      await walk.step(
        'placing the runner is left',
        async () => {
          await tap(s, 'Cancel runner placement')
          await gone(s, labelled('Place runner on 2B'))
        },
        // The scoring controls' own row is back with the play.
        { ignore: ['walk-up-row', 'Dictation', 'mic_off'] }
      )
    },
    again
  )
  await walk.part(
    'runner out',
    async () => {
      await tap(s, 'Ball')
      const out = labelled('Caught Stealing')
      await walk.step('runner out opens', async () => {
        await openReasons(s, 'Out')
      })
      await sheetStill(s)
      await walk.step('runner out leaves', cancelled(out))
    },
    again
  )
  await walk.part(
    'the option under a press',
    async () => {
      await openReasons(s, 'Safe')
      await sheetStill(s)
      const at = (await s.page.evaluate(
        `(() => { const r = document.querySelector('[aria-label="Steal"]').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`
      )) as { x: number; y: number }
      await colorsCross(
        s.page,
        labelled('Steal'),
        async () => {
          await s.m.pointerDown({ ...at, pointerType: 'mouse' })
        },
        ['fill']
      )
      // Off the option, so that letting go chooses nothing.
      await colorsCross(
        s.page,
        labelled('Steal'),
        async () => {
          await s.m.pointerMove({ x: at.x, y: 40, pointerType: 'mouse' })
          await s.m.pointerUp({ pointerType: 'mouse' })
        },
        ['fill']
      )
      walk.changes.push({
        label: 'an option’s fill eases under a press and back',
        result: 'clean'
      })
      await tap(s, 'Cancel')
      await gone(s, labelled('Steal'))
    },
    again
  )
  await walk.part(
    'who committed the error',
    async () => {
      const by = await openErrorCredit(s)
      await sheetStill(s)
      await walk.step('error credit leaves', cancelled(by), {
        only: SHEET_ALONE
      })
      await walk.step(
        'error credit opens',
        async () => {
          await tap(s, 'Finish defensive play')
          await shown(s, by, 30000)
        },
        { only: SHEET_ALONE }
      )
    },
    again
  )
}

/**
 * The Undo button's ticker, which runs its words round by itself, and the
 * button's own name, which is said and not drawn.
 */
const UNDO = ['scoring-control-label-motion', 'scoring-control-label', /^Undo /]
/**
 * The box that holds the place of a runner's Safe and Out, and names them: it
 * draws nothing, and what grows and fades is inside it. Its buttons are judged.
 */
const FIELD_BOX = /^Fielder's choice decision for /

/** A runner sent back after a pitch, on a game whose last play moved him. */
async function noticeWalk(scorer: WebScorer, walk: MotionWalk): Promise<void> {
  const s = { page: scorer.page }
  const ask = labelled('Yes, send back runner')
  const words = labelStarts('Runner did not advance')
  const field = scorer.field()
  await shown(s, `${labelled('Ball')}:not([aria-disabled="true"])`, 60000)
  await slowMotion(scorer.page)
  // The runner himself is put back at once, his name with him.
  await walk.step(
    'the question slides up',
    async () => {
      await dropRunner(field, 2, 'Safe', 'back')
      await shown(s, ask)
    },
    { only: SHEET_ALONE }
  )
  await sheetStill(s)
  // The notice goes of itself after five seconds, sooner than a second sample
  // could begin: one sample holds it coming and going.
  await walk.step(
    'the question slides down, and the notice fades in and out',
    async () => {
      await scorer.click('Yes, send back runner')
      await gone(s, ask)
      await shown(s, words)
      await gone(s, words, 20000)
    },
    { only: /^(Runner did not advance|Scoring sheet|Dismiss sheet)/ }
  )
}

async function putOutWalk(s: Scoring, walk: MotionWalk): Promise<void> {
  await overrideBases(s, basesOf(1))
  await walk.part(
    'who put him out',
    async () => {
      const by = await openWhoPutOut(s)
      await slowMotion(s.page)
      await sheetStill(s)
      await walk.step(
        'who put him out leaves',
        async () => {
          await tap(s, 'Cancel')
          await gone(s, by)
        },
        { ignore: [...UNDO, FIELD_BOX] }
      )
      await walk.step(
        'who put him out opens',
        async () => {
          await tap(s, 'Out Player 6')
          await shown(s, by)
        },
        { ignore: [...UNDO, FIELD_BOX] }
      )
    },
    async () => {
      await afresh(s)
    }
  )
}

/** The scoring screen of a roster rig afresh, its hint gone, its motion slowed. */
async function scorerReady(r: Rosters): Promise<void> {
  await r.scorer.go(`/games/${r.world.ids.game}/score`)
  await r.shown('[aria-label="Open scoring menu"]', 60000)
  await r.shown('[aria-label="OK"]', 5000).then(
    async () => {
      await r.tap('OK')
    },
    () => undefined
  )
  await slowMotion(r.page)
}

async function rosterWalk(r: Rosters, walk: MotionWalk): Promise<void> {
  const again = async (): Promise<void> => {
    await scorerReady(r)
    await r.rosters('Roster')
    await r.idle()
  }
  await walk.part(
    'the roster sheet',
    async () => {
      // The scorer's screen asks what the server offers as the sheet opens.
      await hold(r.page, '/api/v1/health$')
      await r.tap('Open scoring menu')
      await walk.step(
        'the roster sheet slides up',
        async () => {
          await r.tap('Set Team Rosters')
          await r.shown('[aria-label="Save Rosters"]')
        },
        { ignore: [...MENU, ...TABS] }
      )
      const held = (await r.page.evaluate('window.__held()')) as number
      if (held > 0)
        await walk.step('the scorekeeper’s microphone eases in', async () => {
          await letGo(r.page)
          await micAtRest(r.page)
        })
      else {
        await letGo(r.page)
        walk.changes.push({
          label: 'the scorekeeper’s microphone eases in',
          result: 'not reached',
          why: ['the sheet asked nothing of the server as it opened']
        })
      }
    },
    again
  )
  await r.tap('Roster')
  const FIRST = '[aria-label="First Name"]'
  const COUNT = '[aria-label="Number of placeholder players"]'
  await walk.part(
    'Create Player and its placeholder sheet',
    async () => {
      await r.shown('[aria-label="Create Player"]')
      await bring(r, 'Create Player')
      await walk.step('Create Player slides up', async () => {
        await r.tap('Create Player')
        await r.shown(FIRST)
      })
      await walk.step('the placeholder sheet slides up over it', async () => {
        await r.tap('Create Placeholder Player')
        await r.shown(COUNT)
      })
      await walk.step('the placeholder sheet slides down', async () => {
        await r.tap('Cancel')
        await r.gone(COUNT)
      })
      await walk.step('Create Player slides down', async () => {
        await r.tap('Cancel')
        await r.gone(FIRST)
      })
      await r.tap('Create Player')
      await r.shown(FIRST)
      await r.tap('Create Placeholder Player')
      await r.shown(COUNT)
      await r.idle()
      await walk.step(
        'Create closes the inner sheet, then the outer',
        async () => {
          await r.tap('Create')
          await r.gone(COUNT)
          await r.gone(FIRST)
        },
        { only: /^Scoring sheet/ }
      )
    },
    again
  )
  await walk.part(
    'Add Existing Player',
    async () => {
      await bring(r, 'Add Existing Player')
      await walk.step('Add Existing Player slides up', async () => {
        await r.tap('Add Existing Player')
        await r.shown('[aria-label="Search players"]')
      })
      await r.idle()
      await walk.step(
        'its list gives way to no match',
        async () => {
          await r.type('Search players', 'Zzzzz')
          await r.until('no match', () =>
            String(document.body.textContent).includes('No players match')
          )
        },
        { ignore: SEARCH_CLEAR }
      )
      await walk.step(
        'and comes back',
        async () => {
          await r.tap('Clear search')
          await r.until(
            'the message gone',
            () =>
              !String(document.body.textContent).includes('No players match')
          )
        },
        { ignore: SEARCH_CLEAR }
      )
      await walk.step('Add Existing Player slides down', async () => {
        await r.tap('Cancel')
        await r.gone('[aria-label="Search players"]')
      })
    },
    again
  )
  await walk.part(
    'the share sheet',
    async () => {
      await bring(r, 'Share or import team lineup')
      await walk.step('the share sheet slides up', async () => {
        await r.tap('Share or import team lineup')
        await r.shown('[aria-label="Generate QR to share lineup"]')
      })
      await walk.step('the share sheet slides down', async () => {
        await r.tap('Cancel')
        await r.gone('[aria-label="Generate QR to share lineup"]')
      })
    },
    again
  )
  await walk.part(
    'a keyboard reorder',
    async () => {
      await r.tap('Lineup')
      await r.idle()
      const css = '[data-roster-target^="lineup-"][data-roster-player]'
      const first = await r.read(
        (rows: string) =>
          String(
            document.querySelector(rows)!.getAttribute('data-roster-player')
          ),
        css
      )
      await r.m.evalBrowserScript({
        script: `document.querySelector('[aria-label^="Reorder "]').focus()`
      })
      await walk.step('the leadoff batter goes down two', async () => {
        for (const key of ['Space', 'ArrowDown', 'ArrowDown', 'Enter'])
          await r.key(key)
        await r.until(
          'him third',
          (rows: string, id: string) => {
            const third = [...document.querySelectorAll(rows)].slice(2, 3)
            return third.some(
              row => row.getAttribute('data-roster-player') === id
            )
          },
          [css, first]
        )
      })
    },
    again
  )
}

/** Add to Roster over Add Existing Player, whose search field fades under it. */
async function addWalk(scorer: WebScorer, walk: MotionWalk): Promise<void> {
  const s = { page: scorer.page }
  const ADD = labelled('Add to Roster')
  const offered = labelled('Choose Aaron J')
  await shown(s, labelled('Open scoring menu'), 60000)
  await scorer.click('Open scoring menu')
  await scorer.click('Set Team Rosters')
  await shown(s, labelled('Save Rosters'), 30000)
  await scorer.click('Home Team')
  await scorer.click('Add Existing Player')
  await shown(s, offered, 30000)
  await sheetStill(s)
  await slowMotion(scorer.page)
  await walk.step('Add to Roster slides up and the field fades', async () => {
    await scorer.click('Choose Aaron J')
    await shown(s, ADD)
  })
  await sheetStill(s)
  await walk.step(
    'Add to Roster slides down and the field fades back',
    async () => {
      await scorer.click('Cancel')
      await gone(s, ADD)
    }
  )
  await scorer.click('Choose Adley R')
  await shown(s, ADD)
  await sheetStill(s)
  await walk.step(
    'both sheets leave as they were once he is added',
    async () => {
      await scorer.click('Add to Roster')
      await gone(s, ADD)
      await gone(s, labelled('Search players'))
      await gone(s, '[data-testid="Candidate list"]')
    },
    { only: /^(Choose |Scoring sheet)/ }
  )
}

async function sheetWalk(r: Rosters, walk: MotionWalk): Promise<void> {
  const again = async (): Promise<void> => {
    await scorerReady(r)
  }
  await again()
  for (const [item, content, leave] of [
    ['Overrides', '[aria-label="Apply Override"]', 'Cancel'],
    ['Settings', '[aria-label="Pull down to close"]', 'Done'],
    ['End Half Inning', '[aria-label="Confirm End Half Inning"]', 'Cancel'],
    ['Swap Home and Away', '[data-testid="Scoring confirmation"]', 'Cancel'],
    ['End Game', '[aria-label="Confirm End Game"]', 'Cancel']
  ] as const)
    await walk.part(
      item,
      async () => {
        await r.tap('Open scoring menu')
        await walk.step(
          `${item} slides up`,
          async () => {
            await r.tap(item)
            await r.shown(content)
          },
          { ignore: MENU }
        )
        await r.idle()
        await r.still(SHEET)
        if (item === 'Overrides') {
          await walk.step('the number picker fades in', async () => {
            await r.tap('Inning')
            await r.shown('[role="dialog"] [aria-label="Done"]')
          })
          await walk.step('the number picker fades out', async () => {
            await r.tap('Done')
            await r.gone('[role="dialog"] [aria-label="Done"]')
          })
        }
        await walk.step(`${item} slides down`, async () => {
          await r.tap(leave)
          await r.gone(SHEET)
        })
      },
      again
    )
  await walk.part(
    'the tag history and its editor',
    async () => {
      await r.tap('Ball')
      await r.shown('[aria-label^="Undo Ball"]')
      const undo = await r.box('[aria-label^="Undo Ball"]')
      const at = { x: undo.x + undo.width / 2, y: undo.y + undo.height / 2 }
      // The history is a popover, which comes and goes at once.
      await r.down(at)
      await r.shown('[aria-label^="Tag event"]')
      await r.up()
      await walk.step(
        'the tag editor comes',
        async () => {
          await r.press('[aria-label^="Tag event"]', 'the ball')
          await r.shown('[aria-label="New tag"]')
        },
        { only: SHEET_ALONE }
      )
      await walk.step('the tag editor goes', async () => {
        await r.tap('Cancel')
        await r.gone('[aria-label="New tag"]')
      })
    },
    again
  )
}

/** Signs the world's coach in to a browser, by cookie. */
async function signInCoach(
  ctx: HarnessContext,
  web: WebSession
): Promise<{ world: FixtureManifest; page: Page }> {
  const world = await ctx.fixture('coach-plan')
  const { signInTestAccount } =
    await import('../../../../src/test/passwordFixtures')
  const { origin, hostname } = new URL(ctx.stack.origin)
  const token = await signInTestAccount(
    `${origin}/api/v1`,
    world.accounts.headCoach
  )
  await web.m.setCookies({
    cookies: [
      {
        name: 'ts_session',
        value: encodeURIComponent(token),
        domain: hostname,
        path: '/'
      }
    ]
  })
  return { world, page: pageFor(web) }
}

/** The world's coach on Coach Game, every read of the game held as asked. */
async function coachWalk(
  ctx: HarnessContext,
  web: WebSession,
  walk: MotionWalk
): Promise<void> {
  const { world, page } = await signInCoach(ctx, web)
  const { m } = web
  const { origin } = new URL(ctx.stack.origin)
  const { ids } = world
  const on = async (css: string, visible = true): Promise<void> => {
    await page.waitForSelector(css, { visible, timeout: 30000 })
  }
  const off = async (css: string): Promise<void> => {
    await page.waitForSelector(css, { hidden: true, timeout: 20000 })
  }
  const press = async (css: string): Promise<void> => {
    await m.tapOn({ css, timeout: 15000 })
  }
  const says = async (words: string, there = true): Promise<void> => {
    await page.waitForFunction(
      (text: string, wanted: boolean) =>
        document.body.innerText.includes(text) === wanted,
      { timeout: 20000 },
      words,
      there
    )
  }
  const SAVE = '[aria-label="Save Rosters"]'
  const game = async (): Promise<void> => {
    await m.openLink({ link: `${origin}/games/${ids.game}` })
    await on('[aria-label="Coach"]')
  }
  const editor = async (): Promise<void> => {
    await game()
    await press('[aria-label="Coach"]')
    await on(SAVE)
    await m.waitForAnimationToEnd()
    await slowMotion(page)
  }
  await walk.part(
    'Coach Game opens',
    async () => {
      await game()
      await hold(page, '/api/v1/games/[^/]+/(lineups|events)')
      await press('[aria-label="Coach"]')
      await on('[aria-label="Loading game"]')
      await m.waitForAnimationToEnd()
      await slowMotion(page)
      await walk.step(
        'Loading game gives way to the editor',
        async () => {
          await letGo(page)
          await on(SAVE)
        },
        // The screen's own title, outside what cross-fades.
        { ignore: ['Hosts'] }
      )
    },
    editor
  )
  const settingsPart = async (
    open: () => Promise<void>,
    close: (() => Promise<void>) | undefined,
    where: string
  ): Promise<void> => {
    const JERSEY = '[aria-label="Jersey number"]'
    const ADD = '[aria-label="E-mail address or name"]'
    const PERSON = '[aria-label^="Add Derek"]'
    const LINKED = '[aria-label^="Remove Derek"]'
    await hold(page, '/api/v1/(teams|users|players)/')
    if (close == null) await open()
    else await walk.step(`${where}: it comes, loading`, open)
    await walk.step(
      `${where}: the form takes the loading line’s place`,
      async () => {
        await letGo(page)
        await on(JERSEY)
      }
    )
    await walk.step(`${where}: an edit lights Save`, async () => {
      await press(JERSEY)
      await m.inputText({ text: '4' })
    })
    await walk.step(
      `${where}: Saved. grows in`,
      async () => {
        await press('[aria-label="Save"]')
        await says('Saved.')
      },
      { only: SAVED }
    )
    await page.evaluate(
      `document.querySelector('[aria-label="Change guardians and family"]').scrollIntoView({ block: 'center' })`
    )
    await m.waitForAnimationToEnd()
    await walk.step(`${where}: the guardians dialog fades in`, async () => {
      await press('[aria-label="Change guardians and family"]')
      await on(ADD)
    })
    if (close != null) {
      await press(ADD)
      await m.inputText({ text: 'Derek' })
      await on(PERSON)
      await m.waitForAnimationToEnd()
      await walk.step(
        `${where}: a guardian’s row and the note grow in`,
        async () => {
          await press(PERSON)
          await on(LINKED)
          await says('is linked.')
        },
        { only: /Derek|is linked/ }
      )
      await m.waitForAnimationToEnd()
      await press(ADD)
      await walk.step(
        `${where}: the note shrinks out as another name is typed`,
        async () => {
          await m.inputText({ text: 'z' })
          await says('is linked.', false)
        },
        { only: /Derek|is linked/ }
      )
      await m.waitForAnimationToEnd()
      await walk.step(
        `${where}: a guardian’s row shrinks out`,
        async () => {
          await press(LINKED)
          await off(LINKED)
        },
        { only: /Derek/ }
      )
      await m.waitForAnimationToEnd()
    }
    await walk.step(`${where}: the guardians dialog fades out`, async () => {
      await m.pressKey({ key: 'escape' })
      await off(ADD)
    })
    if (close != null)
      await walk.step(`${where}: it goes`, close, { only: SHEET_ALONE })
  }
  await walk.part(
    'Game roster help',
    async () => {
      const words = 'Toggle a player off'
      await press('[aria-label="Roster"][role="tab"]')
      await on('[aria-label="Game roster information"]')
      await m.waitForAnimationToEnd()
      await walk.step('Game roster help slides up', async () => {
        await press('[aria-label="Game roster information"]')
        await says(words)
      })
      await walk.step('Game roster help slides down', async () => {
        await press(`${SHEET} [aria-label="Done"]`)
        await says(words, false)
      })
    },
    editor
  )
  await walk.part(
    'the coach’s player settings',
    async () => {
      await press('[aria-label="Roster"][role="tab"]')
      await on('[aria-label*="edit settings"]')
      await m.waitForAnimationToEnd()
      await settingsPart(
        async () => {
          await press('[aria-label*="edit settings"]')
          await on(SHEET)
        },
        async () => {
          await press(`${SHEET} [aria-label="Cancel"]`)
          await off(SHEET)
        },
        'player settings sheet'
      )
    },
    editor
  )
  await walk.part(
    'the Plan tab’s sheets',
    async () => {
      await press('[aria-label="Plan"][role="tab"]')
      await on('[data-testid="Plan help"]')
      await m.waitForAnimationToEnd()
      const words = '[data-testid="Help sheet text"]'
      await walk.step('Plan help slides up', async () => {
        await press('[data-testid="Plan help"]')
        await on(words)
      })
      await walk.step('Plan help slides down', async () => {
        await press(`${SHEET} [aria-label="Done"]`)
        await off(words)
      })
      const ask = '[aria-label="Clear the whole plan?"]'
      await walk.step('Clear’s confirmation comes', async () => {
        await press('[data-testid="Plan clear"]')
        await on(ask)
      })
      await walk.step('Clear’s confirmation goes', async () => {
        await m.pressKey({ key: 'escape' })
        await off(ask)
      })
      const remove = '[data-testid="Plan delete inning confirm"]'
      await press('[data-testid="Plan add inning"]')
      await on('[data-testid="Plan inning 6"]')
      await m.waitForAnimationToEnd()
      await press('[data-testid="Plan inning 6"]')
      await on(remove)
      await m.waitForAnimationToEnd()
      await walk.step(
        'Delete, confirmed, leaves as it was',
        async () => {
          await press(remove)
          await off(remove)
        },
        { only: /^(Delete$|Plan delete inning confirm)/ }
      )
      await m.waitForAnimationToEnd()
      const confirm = '[data-testid="Plan clear confirm"]'
      await press('[data-testid="Plan clear"]')
      await on(confirm)
      await m.waitForAnimationToEnd()
      await walk.step(
        'Clear, confirmed, leaves as it was',
        async () => {
          await press(confirm)
          await off(ask)
        },
        { only: /^(Clear the whole plan|Plan clear confirm|Clear$)/ }
      )
    },
    editor
  )
  await walk.part(
    'the coach leaves with an edit',
    async () => {
      const keep = '[aria-label="Keep editing"]'
      await press('[aria-label="Lineup"][role="tab"]')
      await on('[aria-label="Clear Lineup"]')
      await press('[aria-label="Clear Lineup"]')
      await m.waitForAnimationToEnd()
      await walk.step('Save or Discard Changes comes', async () => {
        await press('[aria-label="Back"]')
        await on(keep)
      })
      await walk.step('Keep editing takes it away', async () => {
        await press(keep)
        await off(keep)
      })
    },
    editor
  )
  await walk.part(
    'leaving with an edit, a player’s settings open',
    async () => {
      const keep = '[aria-label="Keep editing"]'
      await press('[aria-label="Lineup"][role="tab"]')
      await press('[aria-label="Clear Lineup"]')
      await m.waitForAnimationToEnd()
      await press('[aria-label="Roster"][role="tab"]')
      await on('[aria-label*="edit settings"]')
      await m.waitForAnimationToEnd()
      await press('[aria-label*="edit settings"]')
      await on('[aria-label="Jersey number"]')
      await m.waitForAnimationToEnd()
      await walk.step(
        'Save or Discard Changes comes over the player settings',
        async () => {
          await page.evaluate('history.back()')
          await on(keep)
        }
      )
      await m.waitForAnimationToEnd()
      await walk.step(
        'Save takes the question away',
        async () => {
          await press(`${QUESTION} [aria-label="Save"]`)
          await off(keep)
        },
        // The page behind it, with the settings on it, gives way to the game's.
        { only: /^(Keep editing|Discard|Save or Discard)/ }
      )
    },
    editor
  )
  await walk.part(
    'the player screen’s Settings tab',
    async () => {
      await normalMotion(page)
      await m.openLink({
        link: `${origin}/players/${ids.home1User}?onTeam=${ids.homeTeam}`
      })
      await on('[aria-label="Player settings"]')
      await m.waitForAnimationToEnd()
      await slowMotion(page)
      await settingsPart(
        async () => {
          await press('[aria-label="Player settings"]')
          await page.waitForFunction('window.__held() > 0', { timeout: 15000 })
        },
        undefined,
        'player Settings tab'
      )
    },
    async () => undefined
  )
}

/** The header's own scroll box paints nothing: the box around it cuts it. */
const PAINTED = /^(?!Roster editor top$)/

/**
 * A header taller than its box, scrolled to its tabs, as the Defense tab opens
 * and closes, whose box is shorter: the tabs keep their place meanwhile.
 */
async function scrolledTabs(
  ctx: HarnessContext,
  page: Page,
  walk: MotionWalk,
  who: string,
  open: (tab: 'Defense' | 'Lineup') => Promise<void>
): Promise<void> {
  const top = `document.querySelector('[data-testid="Roster editor top"]')`
  const place = async (): Promise<{ scroll: number; tabs: number }> =>
    (await page.evaluate(`(() => {
      const box = ${top}
      const tabs = document.querySelector('[data-testid="Roster selector fit"]')
      return { scroll: box.scrollTop, tabs: tabs.getBoundingClientRect().top - box.getBoundingClientRect().top }
    })()`)) as { scroll: number; tabs: number }
  await page.evaluate(`(() => {
    const box = ${top}
    const tabs = document.querySelector('[data-testid="Roster selector fit"]')
    box.scrollTop += tabs.getBoundingClientRect().top - box.getBoundingClientRect().top + 4
  })()`)
  // The header is kept taller by a timer, as the box around it eases.
  await slowTimers(page, SLOWER)
  const places: Record<string, unknown> = { before: await place() }
  assert((await place()).scroll > 0, `${who}: the header is scrolled`)
  for (const tab of ['Defense', 'Lineup'] as const) {
    const label = `${who}: ${tab} opens under a scrolled header`
    const thumb = await watchThumb(page)
    const drawn = await watchDrawnPart(
      page,
      '[data-testid="Roster selector fit"]'
    )
    await walk.step(
      label,
      async () => {
        await open(tab)
      },
      { only: PAINTED }
    )
    const wrong = thumbProblem(await thumb(), tab, true)
    if (wrong != null)
      walk.changes.push({
        label: `${label}: the highlight`,
        result: 'flagged',
        why: [wrong]
      })
    const parts = await drawn()
    const flash = flashProblem(parts)
    if (flash != null)
      walk.changes.push({
        label: `${label}: how much of the tabs is drawn`,
        result: 'flagged',
        why: [flash]
      })
    places[tab] = { ...(await place()), drawn: parts }
  }
  places.ways = await oneWays(page, walk, who)
  writeFileSync(
    ctx.artifact(`scrolled-${who}.json`),
    JSON.stringify(places, null, 2) + '\n'
  )
}

/** Off the top, about the tabs' own place, and at the header's end. */
const SCROLLED = [20, 38, 42, 46, 58, 999]

/**
 * From wherever the header is scrolled to, the tabs move one way, up or down,
 * to where they end: into Defense, out of it, and turned back midway.
 */
async function oneWays(
  page: Page,
  walk: MotionWalk,
  who: string
): Promise<Record<string, number[]>> {
  const tabs = '[data-testid="Roster selector fit"]'
  const ways: Record<string, number[]> = {}
  // Not a tap from outside, which first scrolls a tab that is cut into view.
  const open = async (tab: string): Promise<void> => {
    await page.evaluate(
      `document.querySelector('[role="tab"][aria-label="${tab}"]').click()`
    )
  }
  const scroll = async (to: number): Promise<void> => {
    await page.evaluate(
      `document.querySelector('[data-testid="Roster editor top"]').scrollTop = ${to}`
    )
  }
  const settled = async (): Promise<void> => {
    await page.evaluate(`new Promise(done => {
      const began = performance.now()
      const look = () => performance.now() - began > 500 ? done() : requestAnimationFrame(look)
      requestAnimationFrame(look)
    })`)
  }
  const judge = (label: string, tops: number[]): void => {
    ways[label] = tops
    const wrong = oneWayProblem(tops)
    if (wrong != null)
      walk.changes.push({
        label: `${who}: ${label}: the tabs' way`,
        result: 'flagged',
        why: [wrong]
      })
  }
  for (const from of ['Lineup', 'Defense'] as const) {
    const to = from === 'Lineup' ? 'Defense' : 'Lineup'
    for (const at of SCROLLED) {
      await open(from)
      await settled()
      await scroll(at)
      let tops = await watchTop(page, tabs)
      await open(to)
      await settled()
      judge(`${to} from ${at} px`, await tops())
      await open(from)
      await settled()
      await scroll(at)
      tops = await watchTop(page, tabs)
      await turnBack(page, to, from, tabs)
      await settled()
      judge(`${to} from ${at} px, turned back`, await tops())
    }
  }
  await open('Lineup')
  await settled()
  return ways
}

export default defineHarness({
  id: 'scoring/modals/changes-ease',
  title:
    'Each scoring, roster and coach sheet comes and goes, and changes, without a jump',
  kind: 'e2e',
  covers: [
    'src/app/scoring/**',
    'src/app/screens/CoachGameScreen.tsx',
    'src/app/screens/PlayerSettingsTab.tsx',
    'src/app/components/GuardiansModal.tsx',
    'src/app/components/Reveal.tsx'
  ],
  stack: 'isolated',
  fixtures: [
    WORLD,
    'coach-plan',
    'prior-runner',
    'existing-player',
    'long-lists'
  ],
  exclusive: false,
  surfaces: {
    // The field draws in 3D: a GPU.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 15,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'decision-sheets': async ctx => {
      let walk: MotionWalk | undefined
      await withScoring(ctx, { size: PHONE }, async s => {
        walk = new MotionWalk(ctx, () => s.page)
        await decisionWalk(s, walk)
      })
      await withScoring(ctx, { size: PHONE }, async s => {
        const second = new MotionWalk(ctx, () => s.page)
        await putOutWalk(s, second)
        walk!.changes.push(...second.changes)
      })
      walk!.finish('changes-decisions.json')
    },
    'field-notice': async ctx => {
      const world = await ctx.fixture('prior-runner')
      const scorer = await openWebScorer(ctx, 'scorer', PHONE, { world })
      await scorer.go(`/games/${world.ids.pitched}/score`)
      const walk = new MotionWalk(ctx, () => scorer.page)
      await noticeWalk(scorer, walk)
      walk.finish('changes-notice.json')
    },
    'roster-sheets': async ctx => {
      const r = await openRosters(ctx, PHONE)
      await scorerReady(r)
      const walk = new MotionWalk(ctx, () => r.page)
      await rosterWalk(r, walk)
      walk.finish('changes-roster.json')
    },
    'add-to-roster': async ctx => {
      const world = await ctx.fixture('existing-player')
      const scorer = await openWebScorer(ctx, 'coach', PHONE, { world })
      await scorer.go(`/games/${world.ids.game}/score`)
      const walk = new MotionWalk(ctx, () => scorer.page)
      await addWalk(scorer, walk)
      walk.finish('changes-add.json')
    },
    'scrolled-header': async ctx => {
      // A phone's page on its side, under the browser's own bars.
      const web = await ctx.browser({ width: 844, height: 283 })
      const { world, page } = await signInCoach(ctx, web)
      const { m } = web
      const walk = new MotionWalk(ctx, () => page)
      const on = async (css: string): Promise<void> => {
        await page.waitForSelector(css, { visible: true, timeout: 30000 })
      }
      await m.openLink({
        link: `${ctx.stack.origin}/games/${world.ids.game}`
      })
      await m.tapOn({ css: '[aria-label="Coach"]', timeout: 30000 })
      await on('[aria-label="Save Rosters"]')
      await m.tapOn({ css: '[aria-label="Lineup"][role="tab"]' })
      await m.waitForAnimationToEnd()
      await slowMotion(page)
      await scrolledTabs(ctx, page, walk, 'coach', async tab => {
        await m.tapOn({ css: `[aria-label="${tab}"][role="tab"]` })
        await on(
          tab === 'Defense'
            ? '[aria-label="Clear P"]'
            : '[aria-label="Clear Lineup"]'
        )
      })
      await web.close()
      const r = await openShortRosters(ctx, { width: 844, height: 400 })
      await scorerReady(r)
      await r.rosters('Lineup')
      await micAtRest(r.page)
      await r.idle()
      const second = new MotionWalk(ctx, () => r.page)
      await scrolledTabs(ctx, r.page, second, 'scorekeeper', async tab => {
        await r.tap(tab)
        await r.shown(
          tab === 'Defense'
            ? '[aria-label="Clear P"]'
            : '[data-roster-target^="lineup-"][data-roster-player]'
        )
      })
      walk.changes.push(...second.changes)
      walk.finish('changes-scrolled-header.json')
    },
    checkbox: async ctx => {
      const world = await ctx.fixture('long-lists')
      const {
        session: { m },
        page
      } = await openScoringBrowser(ctx, PHONE)
      await m.openLink({ link: `${ctx.stack.origin}/` })
      await ctx.signIn('person', m)
      await m.openLink({
        link: `${ctx.stack.origin}/groups/league/${world.ids.league}/umpire-requirements`
      })
      const box = '[aria-label="Select Demo Regular"]'
      const square = `${box} [data-testid="checkbox-square"]`
      await page.waitForSelector(box, { visible: true, timeout: 60000 })
      await m.waitForAnimationToEnd()
      await slowMotion(page)
      const walk = new MotionWalk(ctx, () => page)
      const press = async (): Promise<void> => {
        await m.tapOn({ css: box, timeout: 15000 })
      }
      // The screen's own button, which comes with the first division chosen.
      const NEXT = ['Next', 'text-width-button-pill']
      for (const way of ['checked', 'unchecked']) {
        await colorsCross(page, square, press, ['fill', 'border'])
        walk.changes.push({
          label: `a checkbox is ${way}: its colours`,
          result: 'clean'
        })
      }
      await walk.step('a checkbox is checked: its mark grows in', press, {
        ignore: NEXT
      })
      await walk.step('a checkbox is unchecked: its mark leaves', press, {
        ignore: NEXT
      })
      walk.finish('changes-checkbox.json')
    },
    'scoring-sheets': async ctx => {
      const r = await openRosters(ctx, PHONE)
      const walk = new MotionWalk(ctx, () => r.page)
      await sheetWalk(r, walk)
      walk.finish('changes-sheets.json')
    },
    'coach-screens': async ctx => {
      const web = await ctx.browser(PHONE)
      const walk = new MotionWalk(ctx, () => pageFor(web))
      await coachWalk(ctx, web, walk)
      walk.finish('changes-coach.json')
    }
  }
})
