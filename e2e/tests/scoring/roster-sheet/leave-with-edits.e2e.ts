import { expect } from 'chai'

import { readJson } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { SAVED_PLAY } from '../../../rigs/scoring/gameWrites'
import {
  filmed,
  normalMotion,
  rest,
  sampleStep,
  slowMotion
} from '../../../rigs/scoring/motionSteps'
import {
  openRosters,
  type Rosters,
  WORLD
} from '../../../rigs/scoring/port/rosters-and-defense'
import { micAtRest } from '../../../rigs/scoring/rosterFooter'
import { bookReader } from '../../../rigs/scoring/scorerSheets'

/**
 * Leaving the scorekeeper's roster sheet with changes not saved, by Escape
 * and by the browser's Back, on a phone window (390 × 844): "Save or Discard
 * Changes" comes over the sheet. Keep editing keeps the change, Discard drops
 * it and Save saves it, and the question goes before the sheet does. With
 * nothing changed, neither asks. The walk is made measured, and its question
 * filmed; measured with Reduce Motion, in a scenario of its own, for a
 * browser that can ask for it; and made once more by a scenario that reads
 * counts what each page sent.
 */

const PHONE = { width: 390, height: 844 }
const SHEET = '[data-testid="Scoring sheet"]'
const SAVE_ROSTERS = '[aria-label="Save Rosters"]'
const QUESTION = '[data-testid="Unsaved changes"]'
const CARDS = '[data-roster-target^="lineup-"][data-roster-player]'
const BACK =
  '[data-testid="Roster back"]:not([aria-hidden="true"], [aria-hidden="true"] *)'
const EDITED =
  '[data-testid="Roster cancel"]:not([aria-hidden="true"], [aria-hidden="true"] *)'

type Step = (label: string, act: () => Promise<void>) => Promise<void>

interface Look {
  step: Step
  /** Keeps the screen, on the one run that does. */
  keep: (name: string) => Promise<void>
  /**
   * The page open has sent `saved` saves, which left the away team batting
   * in `order`, and nothing else: on the one run that counts them. An order
   * saved once a pitch was thrown (`late`) is kept as a change of the lineup.
   */
  settled?: (saved: number, order?: string[], late?: boolean) => Promise<void>
}

const ids = async (r: Rosters): Promise<string[]> =>
  await r.read(
    (css: string) =>
      Array.from(document.querySelectorAll(css), node =>
        String(node.getAttribute('data-roster-player'))
      ),
    CARDS
  )

const path = async (r: Rosters): Promise<string> =>
  new URL(await r.web.web.url()).pathname

/** The away batting order the server holds; none before one is saved. */
async function serverOrder(r: Rosters): Promise<() => Promise<string[]>> {
  const { signInTestAccount } =
    await import('../../../../src/test/passwordFixtures')
  const origin = r.ctx.stack.origin
  const token = await signInTestAccount(
    `${origin}/api/v1`,
    r.world.accounts.scorer
  )
  return async () => {
    const lineups = (await readJson(
      origin,
      `/api/v1/games/${r.world.ids.game}/lineups`,
      { headers: { authorization: `Bearer ${token}` } }
    )) as {
      away: { current: { batters: Array<{ gumboId: number }> } | null }
    }
    return (lineups.away.current?.batters ?? []).map(({ gumboId }) =>
      String(gumboId)
    )
  }
}

async function untilTrue(
  what: string,
  holds: () => Promise<boolean>
): Promise<void> {
  const end = Date.now() + 15000
  while (!(await holds())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await rest(300)
  }
}

/**
 * The scoring screen reached inside the app, so that Back stays in it: a
 * page loaded anew, which a row that counts writes has its scorer load.
 */
async function fromTheGame(r: Rosters, look?: Look): Promise<void> {
  if (look?.settled != null) {
    await r.scorer.go(`/games/${r.world.ids.game}/score`)
    await r.shown('[aria-label="Open scoring menu"]', 30000)
    return
  }
  await r.m.openLink({
    link: `${r.ctx.stack.origin}/games/${r.world.ids.game}`
  })
  await r.tap('Score')
  await r.m.assertVisible({ text: 'Full game scoring', timeout: 30000 })
  await r.m.tapOn({ text: 'Full game scoring' })
  await r.shown('[aria-label="Open scoring menu"]', 30000)
}

/**
 * The roster sheet on its Lineup tab, its leadoff batter moved down one with
 * the keyboard, which a game with a pitch thrown allows too.
 */
async function openAndEdit(r: Rosters): Promise<string[]> {
  await r.rosters('Lineup')
  await micAtRest(r.page)
  await r.still(SHEET)
  const [first, second, ...rest] = await ids(r)
  await r.read((css: string) => {
    document.querySelector<HTMLElement>(css)!.focus()
  }, '[data-roster-target="lineup-0"][aria-label^="Reorder "]')
  for (const key of ['Enter', 'ArrowDown', 'Enter']) await r.key(key)
  await r.shown(EDITED)
  const order = [second, first, ...rest]
  await r.until(
    'the order with him second',
    (css: string, wanted: string) =>
      Array.from(document.querySelectorAll(css), node =>
        String(node.getAttribute('data-roster-player'))
      ).join() === wanted,
    [CARDS, order.join()]
  )
  await r.idle()
  return order
}

async function walk(r: Rosters, look: Look): Promise<void> {
  const onServer = await serverOrder(r)
  const book = bookReader(r.ctx, r.world.accounts.scorer)
  const leaves = {
    escape: async () => {
      await r.key('Escape')
    },
    back: async () => {
      await r.m.back()
    }
  }
  const choose = async (label: string): Promise<void> => {
    await r.press(`${QUESTION} [aria-label="${label}"]`, label)
    await r.gone(QUESTION)
  }
  await look.settled?.(0)
  await fromTheGame(r, look)
  // From here to the first Back it is one page, its motion slowed.
  await slowMotion(r.page)
  const saved = await onServer()

  // Nothing changed: Escape closes the sheet, and asks nothing.
  await r.rosters('Lineup')
  await r.still(SHEET)
  await r.shown(BACK)
  await leaves.escape()
  await r.gone(SAVE_ROSTERS)
  expect(
    await r.read((css: string) => document.querySelector(css) == null, QUESTION)
  ).equals(true)

  // Escape over a change.
  const edited = await openAndEdit(r)
  await look.step('the question comes over the sheet', async () => {
    await leaves.escape()
    await r.shown(QUESTION)
  })
  expect(
    await r.read(
      (css: string) => document.querySelector(css)!.textContent,
      QUESTION
    )
  ).equals('Save or Discard ChangesSaveDiscardKeep editing')
  await look.keep('scoring-leave')
  await look.step('Keep editing takes it away', async () => {
    await choose('Keep editing')
  })
  expect(await ids(r)).deep.equals(edited)
  await r.shown(EDITED)
  await leaves.escape()
  await r.shown(QUESTION)
  await r.idle()
  // Which of the two is still drawn, frame by frame, as they go.
  await r.read(
    (question: string, save: string) => {
      const seen: string[] = []
      ;(window as any).__going = seen
      const tick = (): void => {
        const now = `${document.querySelector(question) != null},${document.querySelector(save) != null}`
        if (seen[seen.length - 1] !== now) seen.push(now)
        if (now !== 'false,false') requestAnimationFrame(tick)
      }
      tick()
    },
    QUESTION,
    SAVE_ROSTERS
  )
  await look.step('Discard: the question goes, then the sheet', async () => {
    await choose('Discard')
    await r.gone(SAVE_ROSTERS)
  })
  expect(await r.read(() => (window as any).__going)).deep.equals([
    'true,true',
    'false,true',
    'false,false'
  ])
  expect(await path(r)).match(/\/score$/)
  expect(await onServer()).deep.equals(saved)
  const kept = await openAndEdit(r)
  await leaves.escape()
  await r.shown(QUESTION)
  await choose('Save')
  await r.gone(SAVE_ROSTERS)
  expect(await path(r)).match(/\/score$/)
  await untilTrue(
    'the order saved after Escape',
    async () => JSON.stringify(await onServer()) === JSON.stringify(kept)
  )

  await normalMotion(r.page)

  // The browser's Back over a change: a ball thrown just before it is saved.
  await r.tap('Ball')
  await r.shown('[aria-label^="Undo Ball"]')
  await openAndEdit(r)
  await leaves.back()
  await r.shown(QUESTION)
  await choose('Keep editing')
  expect(await path(r)).match(/\/score$/)
  await r.shown(EDITED)
  await leaves.back()
  await r.shown(QUESTION)
  await choose('Discard')
  await untilTrue(
    'the screen left',
    async () => !(await path(r)).endsWith('/score')
  )
  expect(await onServer()).deep.equals(kept)
  await untilTrue(
    'the ball on the server',
    async () => (await book(r.world.ids.game)).currentPlay?.count?.balls === 1
  )
  // The order saved after Escape, and the ball.
  await look.settled?.(2, kept)
  await fromTheGame(r, look)
  const last = await openAndEdit(r)
  await leaves.back()
  await r.shown(QUESTION)
  await choose('Save')
  await untilTrue(
    'the screen left',
    async () => !(await path(r)).endsWith('/score')
  )
  await untilTrue(
    'the order saved on the way out',
    async () => JSON.stringify(await onServer()) === JSON.stringify(last)
  )

  // The order saved on the way out.
  await look.settled?.(1, last, true)

  // Nothing changed: Back leaves at once.
  await fromTheGame(r, look)
  await r.rosters('Lineup')
  await r.still(SHEET)
  await leaves.back()
  await untilTrue(
    'the screen left',
    async () => !(await path(r)).endsWith('/score')
  )
  expect(
    await r.read((css: string) => document.querySelector(css) == null, QUESTION)
  ).equals(true)
  await look.settled?.(0)
}

/** The part of the walk the film shows. */
async function film(r: Rosters): Promise<void> {
  await fromTheGame(r)
  await openAndEdit(r)
  await filmed(r.ctx, r.m, 'leave-modal-motion.mp4', async () => {
    await r.key('Escape')
    await r.shown(QUESTION)
    await rest()
    await r.press(`${QUESTION} [aria-label="Keep editing"]`, 'Keep editing')
    await r.gone(QUESTION)
    await rest()
    await r.key('Escape')
    await r.shown(QUESTION)
    await rest()
    await r.press(`${QUESTION} [aria-label="Discard"]`, 'Discard')
    await r.gone(SAVE_ROSTERS)
  })
}

/** The field's own hint, which would lie under each sheet as it goes. */
async function dismissHint(r: Rosters): Promise<void> {
  const ok = '[aria-label="OK"]'
  await r.shown(ok)
  await r.tap('OK')
  await r.gone(ok)
}

async function measured(
  ctx: HarnessContext,
  reducedMotion: boolean
): Promise<void> {
  const r = await openRosters(
    ctx,
    PHONE,
    reducedMotion ? { reducedMotion } : {}
  )
  await dismissHint(r)
  await walk(r, {
    step: async (label, act) => {
      await sampleStep(ctx, r.page, label, act, { reducedMotion })
    },
    keep: async name => {
      if (!reducedMotion) await r.shot(name)
    }
  })
  // One browser at a time: they are shared.
  await r.web.close()
}

/** Each page of the walk sends the saves its own presses make, and nothing else. */
async function leavesCleanly(ctx: HarnessContext): Promise<void> {
  const r = await openRosters(ctx, PHONE, { watchWrites: true })
  await dismissHint(r)
  await walk(r, {
    step: async (_, act) => {
      await act()
    },
    keep: async () => undefined,
    settled: async (saved, order, late = false) => {
      const { game } = r.scorer
      await game.settle({
        writes: saved === 0 ? [] : [game.saves(saved)],
        changes:
          order == null
            ? {}
            : {
                ...SAVED_PLAY,
                ...(late
                  ? {
                      'lineups.away.changes': (after: any[]) => {
                        expect(
                          new Set(after.map(({ eventType }) => eventType))
                        ).deep.equals(new Set(['ts_batting_order']))
                      }
                    }
                  : {}),
                'lineups.away.current': after => {
                  expect(
                    after.batters.map(({ gumboId }: { gumboId: number }) =>
                      String(gumboId)
                    )
                  ).deep.equals(order)
                },
                'events.currentPlay': after => {
                  expect(after.about.atBatIndex).equals(0)
                  expect(after.count.balls).equals(1)
                }
              }
      })
    }
  })
  await r.scorer.finished()
}

export default defineHarness({
  id: 'scoring/roster-sheet/leave-with-edits',
  title:
    'Leaving the roster sheet with changes not saved asks to save or discard them',
  kind: 'e2e',
  covers: [
    'src/app/components/UnsavedChangesModal.tsx',
    'src/app/scoring/ScoringScreen.tsx',
    'src/app/scoring/RosterEditor.tsx',
    'src/app/scoring/useHeldSheet.tsx'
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
  minutes: 12,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'escape-and-browser-back': async ctx => {
      await measured(ctx, false)
      const r = await openRosters(ctx, PHONE)
      await dismissHint(r)
      await film(r)
    },
    'escape-and-browser-back-no-stray-request': leavesCleanly,
    'escape-and-browser-back-reduced-motion': async ctx => {
      await measured(ctx, true)
    }
  }
})
