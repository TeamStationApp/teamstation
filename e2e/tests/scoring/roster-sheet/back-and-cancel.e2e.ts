import { expect } from 'chai'

import { readJson } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  filmed,
  rest,
  type SampleOptions,
  sampleStep,
  slowMotion
} from '../../../rigs/scoring/motionSteps'
import {
  type Box,
  openRosters,
  type Rosters,
  WORLD
} from '../../../rigs/scoring/port/rosters-and-defense'
import { micAtRest } from '../../../rigs/scoring/rosterFooter'
import { SAVED_ROSTERS } from '../../../rigs/scoring/savedRosters'
import { thumbProblem, watchThumb } from '../../../rigs/scoring/selectorThumb'
import { settled } from '../../../rigs/scoring/settledCards'
import { openShortRosters } from '../../../rigs/scoring/shortWindow'

/**
 * The foot of the scorekeeper's roster sheet on a phone window (390 × 844).
 * With nothing edited it is a hollow Back, which closes the sheet, beside a
 * dark Save Rosters; an edit fades Back to a red Cancel, which drops the edit
 * and leaves the sheet open. Every list, square and tab changes without a
 * jump, and every sheet leaves as it came. Each walk is measured and filmed;
 * measured with Reduce Motion, in a scenario of its own, for a browser that
 * can ask for it; and made once more by a scenario that reads what the page
 * sent, for a browser that can tell.
 */

const PHONE = { width: 390, height: 844 }
/** Kept clear under the roster sheet for the screen's notice. */
const NOTICE_STRIP = 40
const SHEET = '[data-testid="Scoring sheet"]'
const SAVE = '[aria-label="Save Rosters"]'
const CARDS = '[data-roster-target^="lineup-"][data-roster-player]'
const GRID = '[data-testid="Defense roster grid"] [data-roster-player]'

/** What the footer shows: by its test id, and not on its way out. */
const footerCss = (name: 'back' | 'cancel'): string =>
  `[data-testid="Roster ${name}"]:not([aria-hidden="true"], [aria-hidden="true"] *)`

/** The drag is the scorer's own: only the footer is judged as he drops. */
const FOOTER = /^(Roster (back|cancel|mic|footer)|Back$|Cancel$|Save Rosters$)/

type Step = (
  label: string,
  act: () => Promise<void>,
  options?: SampleOptions
) => Promise<void>
/** A part of a walk with a film of its own. */
type Part = (film: string, act: () => Promise<void>) => Promise<void>

interface Look {
  step: Step
  part: Part
  /** Keeps the screen, on the one run that does. */
  keep: (name: string) => Promise<void>
}

/** The field's own hint, which would come back as each sheet goes. */
async function dismissHint(r: Rosters): Promise<void> {
  const ok = '[aria-label="OK"]'
  await r.shown(ok)
  await r.tap('OK')
  await r.gone(ok)
}

type Walk = (r: Rosters, look: Look) => Promise<void>

/** A walk that is only made: neither measured nor filmed. */
const PLAIN: Look = {
  step: async (_, act) => {
    await act()
  },
  part: async (_, act) => {
    await act()
  },
  keep: async () => undefined
}

/** Runs `walk` with every step judged frame by frame, in its own browser. */
async function measured(
  ctx: HarnessContext,
  walk: Walk,
  reducedMotion = false
): Promise<void> {
  const r = await openRosters(
    ctx,
    PHONE,
    reducedMotion ? { reducedMotion } : {}
  )
  await dismissHint(r)
  await slowMotion(r.page)
  await walk(r, {
    ...PLAIN,
    step: async (label, act, options) => {
      await sampleStep(ctx, r.page, label, act, { ...options, reducedMotion })
    },
    keep: async name => {
      if (!reducedMotion) await r.shot(name)
    }
  })
  // One browser at a time: they are shared.
  await r.web.close()
}

/** Runs `walk` measured, then filmed. */
async function measuredAndFilmed(
  ctx: HarnessContext,
  walk: Walk
): Promise<void> {
  await measured(ctx, walk)
  const r = await openRosters(ctx, PHONE)
  await dismissHint(r)
  await walk(r, {
    ...PLAIN,
    step: async (_, act) => {
      await act()
      await rest()
    },
    part: async (film, act) => {
      await filmed(ctx, r.m, film, act)
    }
  })
}

/**
 * A square's new look stands at once under the old one, which fades out over
 * it without its names: the sampler sees the new one alone. The grid is only
 * the room its cards take; they fade where they are.
 */
const SQUARE_CHANGES = {
  ignore: [
    /^(Clear|Assign) (P|LF|CF|RF)$/,
    /^Defense (P|LF|CF|RF) card$/,
    /^Defense roster grid$/,
    /^(P|LF|CF|RF|Unassigned|Jordan K)$/
  ]
}

/** How a footer button is drawn. */
async function drawn(
  r: Rosters,
  css: string
): Promise<{ box: Box; fill: string; border: string; word: string }> {
  return await r.read((selector: string) => {
    const node = document.querySelector(selector)!
    const b = node.getBoundingClientRect()
    const style = getComputedStyle(node)
    const texts = node.querySelectorAll('[dir="auto"]')
    return {
      box: { x: b.x, y: b.y, width: b.width, height: b.height },
      fill: style.backgroundColor,
      border: `${style.borderTopWidth} ${style.borderTopColor}`,
      word: getComputedStyle(texts[texts.length - 1]).color
    }
  }, css)
}

/** Save Rosters: whether it takes a tap, and how strongly it is drawn. */
async function save(r: Rosters): Promise<{ dark: boolean; opacity: number }> {
  return await r.read((css: string) => {
    const node = document.querySelector(css)!
    let opacity = 1
    // What dims it is a view around it.
    for (
      let over: Element | null = node;
      over != null;
      over = over.parentElement
    )
      opacity *= Number(getComputedStyle(over).opacity)
    return { dark: node.getAttribute('aria-disabled') === 'true', opacity }
  }, SAVE)
}

const ids = async (r: Rosters, css: string): Promise<string[]> =>
  await r.read(
    (selector: string) =>
      Array.from(document.querySelectorAll(selector), node =>
        String(node.getAttribute('data-roster-player'))
      ),
    css
  )

async function untilIds(
  r: Rosters,
  what: string,
  css: string,
  wanted: string[]
): Promise<void> {
  await r.until(
    what,
    (selector: string, expected: string[]) =>
      JSON.stringify(
        Array.from(document.querySelectorAll(selector), node =>
          node.getAttribute('data-roster-player')
        )
      ) === JSON.stringify(expected),
    [css, wanted]
  )
}

/** Drags the leadoff batter below the third, who moves up under him. */
async function leadoffToThird(r: Rosters): Promise<void> {
  const first = await r.box('[data-roster-target="lineup-0"]')
  const second = await r.box('[data-roster-target="lineup-1"]')
  const third = await r.box('[data-roster-target="lineup-2"]')
  const x = Math.round(first.x + Math.min(40, first.width / 2))
  // The rows below a lifted one close up by one pitch.
  const y = third.y + third.height - 8 - (second.y - first.y)
  await r.m.dragAndDrop({
    from: { point: `${x},${Math.round(first.y + first.height / 2)}` },
    to: { point: `${x},${Math.round(y)}` },
    holdDuration: 750,
    duration: 400
  })
}

/** Cancel, then the sheet still open, with Back at its foot and nothing to save. */
async function cancel(r: Rosters): Promise<void> {
  await r.tap('Cancel')
  await r.shown(footerCss('back'))
  await r.gone(footerCss('cancel'))
}

async function restsClean(r: Rosters): Promise<void> {
  expect((await save(r)).dark).equals(true)
  expect((await r.box(SAVE)).height).greaterThan(0)
}

async function cleanWalk(r: Rosters, look: Look): Promise<void> {
  await look.part('sheets-leave-motion.mp4', async () => {
    await r.menu('Overrides')
    await r.shown(`${SHEET} [aria-label="Cancel"]`)
    await r.still(SHEET)
    await look.step('Overrides slides down', async () => {
      await r.press(`${SHEET} [aria-label="Cancel"]`, 'Overrides’ Cancel')
      await r.gone(SHEET)
    })
    await r.menu('Settings')
    await r.shown('[aria-label="Pull down to close"]')
    await r.still(SHEET)
    // Under the finger it goes where the finger does, Reduce Motion or not:
    // what is measured is the rest of its way once let go.
    const handle = await r.box('[aria-label="Pull down to close"]')
    const at = {
      x: handle.x + handle.width / 2,
      y: handle.y + handle.height / 2
    }
    await r.down(at)
    await r.move({ x: at.x, y: at.y + 300 }, 30)
    await look.step('Settings, pulled down, closes', async () => {
      await r.up()
      await r.gone(SHEET)
    })
    await r.rosters()
    // Its own height, down to the notice strip, whatever the last sheet was
    // pulled to.
    const sheet = await r.still(SHEET)
    expect(sheet.y).at.most(1)
    expect(sheet.y + sheet.height).closeTo(PHONE.height - NOTICE_STRIP, 1)
    await micAtRest(r.page)
    expect((await save(r)).dark).equals(true)
    expect((await save(r)).opacity).lessThan(1)
    await r.shown(footerCss('back'))
    expect(
      await r.read(
        (css: string) => document.querySelector(css) == null,
        footerCss('cancel')
      )
    ).equals(true)
    const back = await drawn(r, footerCss('back'))
    expect(back.fill).equals('rgba(0, 0, 0, 0)')
    expect(back.border).equals('1px rgb(255, 255, 255)')
    expect(back.word).equals('rgb(255, 255, 255)')
    await look.keep('after-scoring-roster-clean')
    await look.step('the roster sheet slides down', async () => {
      await r.tap('Back')
      await r.gone(SAVE)
    })
  })
  // Cancel, once something is edited, takes Back's place at Back's size.
  const box = async (name: 'back' | 'cancel'): Promise<Box> =>
    (await drawn(r, footerCss(name))).box
  await r.rosters('Lineup')
  await micAtRest(r.page)
  await r.still(SHEET)
  const hollow = await box('back')
  await r.tap('Remove Jordan K.')
  await r.shown(footerCss('cancel'))
  await r.gone(footerCss('back'))
  const red = await box('cancel')
  for (const side of ['x', 'y', 'width', 'height'] as const)
    expect(red[side], `Cancel's ${side}`).closeTo(hollow[side], 0.5)
  await cancel(r)
  await r.tap('Back')
  await r.gone(SAVE)
}

async function editWalk(r: Rosters, look: Look): Promise<void> {
  await editsKept(r, look)
}

/** The edits' walk; answers the away order it saves at its end. */
async function editsKept(r: Rosters, look: Look): Promise<string[]> {
  const mic = async (): Promise<Box> =>
    await r.box('[data-testid="Roster mic"]')
  await r.rosters('Lineup')
  await micAtRest(r.page)
  await r.still(SHEET)
  const order = await ids(r, CARDS)
  const third = [order[1], order[2], order[0], ...order.slice(3)]
  const place = await mic()
  await look.part('footer-motion.mp4', async () => {
    await look.step(
      'an edit fades Back to Cancel',
      async () => {
        await leadoffToThird(r)
        await untilIds(r, 'the leadoff batter third', CARDS, third)
        await r.shown(footerCss('cancel'))
        await r.gone(footerCss('back'))
      },
      { only: FOOTER }
    )
    await settled(r.page, [CARDS])
    const red = await drawn(r, footerCss('cancel'))
    expect(red.fill).equals('rgb(168, 53, 53)')
    expect(red.word).equals('rgb(255, 255, 255)')
    expect(await save(r)).deep.equals({ dark: false, opacity: 1 })
    expect(await mic(), 'the microphone stands still').deep.equals(place)
    await look.keep('after-scoring-roster-edited')
    await look.step('Cancel eases the cards home', async () => {
      await cancel(r)
      await untilIds(r, 'the saved order', CARDS, order)
    })
    await settled(r.page, [CARDS])
    await restsClean(r)
    expect(await mic()).deep.equals(place)
    await look.step('an X moves a card to the roster', async () => {
      await r.tap('Remove Jordan K.')
      await untilIds(r, 'the order without him', CARDS, order.slice(1))
      await r.shown('[aria-label="Add Jordan K. to Lineup"]')
    })
    await look.step('a tap adds him at the end', async () => {
      await r.tap('Add Jordan K. to Lineup')
      await untilIds(r, 'him last', CARDS, [...order.slice(1), order[0]])
      await r.gone('[aria-label="Add Jordan K. to Lineup"]')
    })
    await look.step('Cancel puts him back first', async () => {
      await cancel(r)
      await untilIds(r, 'the saved order', CARDS, order)
    })
  })
  await look.part('defense-grid-motion.mp4', async () => {
    await r.tap('Defense')
    await r.shown('[aria-label="Clear P"]')
    await r.idle()
    // Cards enough on the roster for the pitcher's to shift them all across.
    const benched = await ids(r, GRID)
    for (const position of ['RF', 'CF', 'LF']) {
      await r.tap(`Clear ${position}`)
      await r.shown(`[aria-label="Assign ${position}"]`)
    }
    await r.until(
      'three cards on the roster',
      (css: string, count: number) =>
        document.querySelectorAll(css).length === count,
      [GRID, benched.length + 3]
    )
    await r.m.waitForAnimationToEnd()
    await look.step(
      'a cleared square’s player joins the grid',
      async () => {
        await r.tap('Clear P')
        await r.until(
          'the pitcher’s card on the roster',
          (css: string, count: number) =>
            document.querySelectorAll(css).length === count,
          [GRID, benched.length + 4]
        )
      },
      SQUARE_CHANGES
    )
    await look.step(
      'Cancel puts each back on his square',
      async () => {
        await cancel(r)
        await r.shown('[aria-label="Clear P"]')
        await r.shown('[aria-label="Clear RF"]')
        await untilIds(r, 'the roster as it was', GRID, benched)
      },
      SQUARE_CHANGES
    )
    await restsClean(r)
  })
  await look.part('tab-change-motion.mp4', async () => {
    await look.step('Defense gives way to Lineup', async () => {
      await r.tap('Lineup')
      await untilIds(r, 'the lineup', CARDS, order)
    })
    await look.step('Lineup gives way to Roster', async () => {
      await r.tap('Roster')
      await r.shown('[data-testid="Create Player badge"]')
    })
    await look.step('Roster gives way to Lineup', async () => {
      await r.tap('Lineup')
      await untilIds(r, 'the lineup', CARDS, order)
    })
    await look.step('Lineup gives way to Defense', async () => {
      await r.tap('Defense')
      await r.shown('[aria-label="Clear P"]')
    })
    await look.step('Defense gives way to Lineup again', async () => {
      await r.tap('Lineup')
      await untilIds(r, 'the lineup', CARDS, order)
    })
    await look.step('the away team gives way to the home team', async () => {
      await r.tap('Home Team')
      await r.until(
        'the home lineup',
        (css: string, away: string) => {
          const first = document.querySelector(css)
          return (
            first != null && first.getAttribute('data-roster-player') !== away
          )
        },
        [CARDS, order[0]]
      )
    })
    await look.step('the home team gives way to the away team', async () => {
      await r.tap('Away Team')
      await untilIds(r, 'the away lineup', CARDS, order)
    })
  })
  await restsClean(r)
  // The same drag, kept: the server has the new order.
  await r.m.waitForAnimationToEnd()
  await leadoffToThird(r)
  await untilIds(r, 'the leadoff batter third', CARDS, third)
  await r.tap('Save Rosters')
  await r.gone(SAVE)
  await r.shown('[aria-label="Undo Set team roster"]')
  const { signInTestAccount } =
    await import('../../../../src/test/passwordFixtures')
  const origin = r.ctx.stack.origin
  const token = await signInTestAccount(
    `${origin}/api/v1`,
    r.world.accounts.scorer
  )
  const kept = async (): Promise<string[]> => {
    const lineups = (await readJson(
      origin,
      `/api/v1/games/${r.world.ids.game}/lineups`,
      { headers: { authorization: `Bearer ${token}` } }
    )) as { away: { current: { batters: Array<{ gumboId: number }> } } }
    return lineups.away.current.batters.map(({ gumboId }) => String(gumboId))
  }
  const until = Date.now() + 15000
  while (
    JSON.stringify(await kept()) !== JSON.stringify(third) &&
    Date.now() < until
  )
    await rest(300)
  await r.check('server-has-the-new-order', async () => {
    expect(await kept()).deep.equals(third)
  })
  return third
}

/** Nothing edited, the clean walk posts nothing but analytics. */
async function postsNothing(ctx: HarnessContext): Promise<void> {
  const r = await openRosters(ctx, PHONE, { watchWrites: true })
  await dismissHint(r)
  await cleanWalk(r, PLAIN)
  await r.scorer.game.settle({ writes: [] })
  await r.scorer.finished()
}

/** The edits' walk sends its one save, of the order it keeps, and nothing else. */
async function editsCleanly(ctx: HarnessContext): Promise<void> {
  const r = await openRosters(ctx, PHONE, { watchWrites: true })
  await dismissHint(r)
  const kept = await editsKept(r, PLAIN)
  await r.scorer.game.settle({
    writes: [r.scorer.game.saves(1)],
    changes: {
      ...SAVED_ROSTERS,
      'lineups.away.current': after => {
        expect(
          after.batters.map(({ gumboId }: { gumboId: number }) =>
            String(gumboId)
          )
        ).deep.equals(kept)
      },
      'events.currentPlay': after => {
        expect(after.about.atBatIndex).equals(0)
      }
    }
  })
  await r.scorer.finished()
}

/**
 * All but the header's own scroll box, which paints nothing and is as tall as
 * the new tab's at once: the box around it, which eases, is what cuts it.
 */
const PAINTED = /^(?!Roster editor top$)/

/**
 * Short windows, where only the Defense tab's header is one crowded row: the
 * two selectors come beside each other, each in half the width, as that tab
 * opens, and part again as it closes. In the narrower one the tabs also take
 * all of their half.
 */
async function crowdedWalk(
  ctx: HarnessContext,
  reducedMotion: boolean
): Promise<void> {
  for (const size of [
    { width: 844, height: 400 },
    { width: 560, height: 400 }
  ]) {
    const r = await openShortRosters(
      ctx,
      size,
      reducedMotion ? { reducedMotion } : {}
    )
    await dismissHint(r)
    await slowMotion(r.page)
    await r.rosters('Lineup')
    await micAtRest(r.page)
    await r.still(SHEET)
    const wide = await r.box('[aria-label="Away Team"]')
    for (const [tab, shown] of [
      ['Defense', '[aria-label="Clear P"]'],
      ['Lineup', CARDS]
    ] as const) {
      const label = `${size.width} wide, ${tab} opens`
      const thumb = await watchThumb(r.page)
      await sampleStep(
        ctx,
        r.page,
        label,
        async () => {
          await r.tap(tab)
          await r.shown(shown)
        },
        { reducedMotion, only: PAINTED }
      )
      // The highlight goes with its tab, also as the selector's width eases.
      expect(thumbProblem(await thumb(), tab, !reducedMotion), label).equals(
        undefined
      )
      await r.still('[aria-label="Away Team"]')
      const away = await r.box('[aria-label="Away Team"]')
      if (tab === 'Lineup') expect(away.width).closeTo(wide.width, 1)
      else {
        expect(away.width).lessThan(0.6 * wide.width)
        // At rest the two selectors are one row: level where both are the
        // same size, and the smaller tabs 4 px down where they are not.
        await r.still('[aria-label="Defense"]')
        const tabs = await r.box('[aria-label="Defense"]')
        const middle = (box: Box): number => box.y + box.height / 2
        expect(middle(tabs) - middle(away), 'the tabs under the teams').closeTo(
          size.width < 600 ? 0 : 4,
          0.5
        )
      }
      if (!reducedMotion) await r.shot(`crowded-${size.width}-${tab}`)
    }
    await r.tap('Back')
    await r.gone(SAVE)
    // One browser at a time: they are shared.
    await r.web.close()
  }
}

export default defineHarness({
  id: 'scoring/roster-sheet/back-and-cancel',
  title:
    'The roster sheet closes with Back when clean, and its Cancel drops an edit and stays',
  kind: 'e2e',
  covers: [
    'src/app/scoring/RosterEditor.tsx',
    'src/app/scoring/RosterSelector.tsx',
    'src/app/scoring/DefensiveField.tsx',
    'src/app/scoring/ScoringSheet.tsx',
    'src/app/scoring/useHeldSheet.tsx',
    'src/app/components/DisabledFade.tsx'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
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
    'back-when-clean': async ctx => {
      await measuredAndFilmed(ctx, cleanWalk)
    },
    'back-when-clean-posts-nothing': postsNothing,
    'back-when-clean-reduced-motion': async ctx => {
      await measured(ctx, cleanWalk, true)
    },
    'cancel-discards-and-stays': async ctx => {
      await measuredAndFilmed(ctx, editWalk)
    },
    'cancel-discards-and-stays-no-stray-request': editsCleanly,
    'cancel-discards-and-stays-reduced-motion': async ctx => {
      await measured(ctx, editWalk, true)
    },
    'crowded-tab-eases': async ctx => {
      await crowdedWalk(ctx, false)
    },
    // Apart, so that a browser without Reduce Motion still judges the ease.
    'crowded-tab-reduced-motion': async ctx => {
      await crowdedWalk(ctx, true)
    }
  }
})
