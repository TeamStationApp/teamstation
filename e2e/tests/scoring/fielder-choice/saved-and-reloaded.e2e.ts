import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { scoringLayout } from '../../../../src/app/field/scoringFrame'
import { withoutNames } from '../../../../src/common/scoring/storedNames'
import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { placeOffered } from '../../../rigs/fieldPointer'
import { scriptLiteral } from '../../../rigs/pageScript'
import { SAVED_PLAY } from '../../../rigs/scoring/gameWrites'
import {
  apiRead,
  basesOf,
  chooseHit,
  count,
  labelHolds,
  labelled,
  labelStarts,
  overrideBases,
  resize,
  runnersOf,
  type Scoring,
  shot,
  shown,
  tap,
  withScoring
} from '../../../rigs/scoring/port/home-runs-a'

const DECISION = labelStarts("Fielder's choice decision for")
const DECISION_BUTTONS = `${DECISION} [role="button"]`

/** The play a save carried, as far as these checks read it. */
interface SavedPlay {
  matchup: { batter: { id: number } }
  runners: Array<{
    details: { runner: { id: number } }
    movement: { isOut: boolean }
  }>
  result: { awayScore: number }
  teamStation: {
    detail: {
      fieldingRoute: Array<{
        player: { id: number }
        location: { x: number; z: number }
      }>
    }
  }
}

/** The window sizes the runner decisions are laid out at, the last the shortest. */
const VIEWPORTS = [
  { width: 402, height: 579 },
  { width: 844, height: 390 },
  { width: 1200, height: 900 },
  { width: 800, height: 450 },
  { width: 390, height: 640 },
  { width: 568, height: 320 },
  { width: 874, height: 292 }
]

/** The field is `width` wide, and Player 6's decision and nameplate share its centre line. */
function centred(width: number, plate: string): string {
  return `(() => {
  const canvas = document.querySelector('canvas[data-field-ready="true"]')
  if (canvas == null) return false
  const field = canvas.getBoundingClientRect()
  if (Math.abs(field.width - ${width}) > 1) return false
  const center = field.left + field.width / 2
  return [${scriptLiteral(labelled("Fielder's choice decision for Player 6"))}, ${scriptLiteral(plate)}].every(selector => {
    const node = document.querySelector(selector)
    if (node == null) return false
    const box = node.getBoundingClientRect()
    return Math.abs(box.left + box.width / 2 - center) <= 1
  })
})()`
}

/** The six Safe and Out buttons, each reached at its centre, none overlapping another. */
const BUTTONS_CLEAR = `(() => {
  const buttons = Array.from(document.querySelectorAll(${scriptLiteral(DECISION_BUTTONS)}))
  const apart = (a, b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top
  return buttons.length === 6 && buttons.every((button, index) => {
    const box = button.getBoundingClientRect()
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
    return hit != null && button.contains(hit) &&
      buttons.slice(index + 1).every(other => apart(box, other.getBoundingClientRect()))
  })
})()`

/** Each runner's decision and his nameplate (found by his name), with its text and background. */
const PLACEMENTS = `[6, 7, 8].map(id => {
  const group = document.querySelector('[aria-label="Fielder\\'s choice decision for Player ' + id + '"]')
  const plate = Array.from(document.querySelectorAll('[data-nameplate^="offense-"]')).find(node =>
    new RegExp('^Player ' + id + '(?![0-9])').test(String(node.textContent).trim()))
  return {
    control: group.getBoundingClientRect().toJSON(),
    runner: plate.getBoundingClientRect().toJSON(),
    text: group.textContent,
    background: getComputedStyle(group).backgroundColor
  }
})`

/** Where each decision button is, and what a pointer at its centre reaches. */
const HIT_TARGETS = `Array.from(document.querySelectorAll(${scriptLiteral(DECISION_BUTTONS)})).map(button => {
  const box = button.getBoundingClientRect()
  const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
  return { label: button.getAttribute('aria-label'), rect: box.toJSON(), hit: hit == null ? null : hit.getAttribute('aria-label'), text: hit == null ? null : hit.textContent }
})`

interface Box {
  top: number
  bottom: number
  left: number
  right: number
  y: number
  height: number
}

/**
 * With the bases loaded, the three runner decisions sit beside their
 * runners (first's above him, second's to his left, third's to his right),
 * read Safe and Out on no backing, and stay apart and reachable, inside
 * the window, at every window size.
 */
async function layoutHolds(s: Scoring): Promise<void> {
  await shot(s, 'loaded-bases-after')
  for (const [name, viewport] of [
    ['portrait', VIEWPORTS[0]],
    ['landscape', VIEWPORTS[1]]
  ] as const) {
    await resize(s, viewport)
    await shot(s, `${name}-after`)
  }
  const log: string[] = []
  const plate = `[data-nameplate="offense-${s.world.ids.away6}"]`
  for (const viewport of VIEWPORTS) {
    await resize(s, viewport)
    log.push(
      `Runner decision hit targets ${JSON.stringify(viewport)} ${JSON.stringify(await s.page.evaluate(HIT_TARGETS))}`
    )
    // The field, the runner's plate and the decisions reproject on
    // different frames after the window changes.
    const { fieldWidth } = scoringLayout(viewport.width, viewport.height)
    await s.page.waitForFunction(centred(fieldWidth, plate), {
      timeout: 15000
    })
    await s.page.waitForFunction(BUTTONS_CLEAR, { timeout: 15000 })
    const placements = (await s.page.evaluate(PLACEMENTS)) as Array<{
      control: Box
      runner: Box
      text: string
      background: string
    }>
    await s.ctx.checkpoint(`decisions-${viewport.width}x${viewport.height}`, {
      readBack: async () => {
        expect(placements[0].control.bottom).lessThan(placements[0].runner.top)
        expect(placements[1].control.right).at.most(placements[1].runner.left)
        expect(placements[2].control.left).at.least(placements[2].runner.right)
        for (const placed of placements) {
          expect(placed.text).equals('SafeOut')
          expect(placed.background).equals('rgba(0, 0, 0, 0)')
        }
      }
    })
  }
  writeFileSync(s.ctx.artifact('hit-targets.log'), log.join('\n') + '\n')
  const boxes = (await s.page.evaluate(
    `Array.from(document.querySelectorAll(${scriptLiteral(DECISION_BUTTONS)})).map(node => node.getBoundingClientRect().toJSON())`
  )) as Box[]
  await s.ctx.checkpoint('decisions-in-the-shortest-window', {
    readBack: async () => {
      expect(boxes.length).greaterThan(0)
      for (const box of boxes) {
        expect(box.y).at.least(0)
        expect(box.y + box.height).at.most(292)
      }
    }
  })
  await resize(s, { width: 1200, height: 900 })
}

/**
 * A fielder's choice with the bases `mask` fills (6 on first, 7 on
 * second, 8 on third): the defender is placed (a second for bases 3), each
 * runner is marked Safe or Out (`outIds` out, each with a putout), and the
 * at-bat finished. The batter is never out, the runs are scored, and the
 * play saved with its fielding route reads back the same from the server
 * once the page reloads. The page sends one save for each step that scores
 * and nothing else, and the reloaded page sends none.
 */
async function completes(
  ctx: HarnessContext,
  mask: number,
  outIds: number[]
): Promise<void> {
  await withScoring(ctx, { watchWrites: 'bodies' }, async s => {
    const press = async (label: string): Promise<void> => {
      await s.scorer.press(
        `${labelled(label)}:not([aria-disabled="true"])`,
        label
      )
    }
    const finishEnabled = `${labelled('Finish defensive play')}:not([aria-disabled="true"])`
    await overrideBases(s, basesOf(mask))
    await chooseHit(s, "Fielder's Choice")
    await shown(s, labelStarts('Tap or drag each defender'), 30000)
    const offeredEarly = {
      decisions: await count(s, DECISION),
      batterDrag: await count(s, labelStarts('Drag batter to a base'))
    }
    await placeOffered(s.field, 1)
    await shown(s, finishEnabled)
    if (mask === 3) {
      await placeOffered(s.field, 1)
      await shown(s, finishEnabled)
    }
    const ids = runnersOf(mask)
    const ask = async (): Promise<void> => {
      await tap(s, 'Finish defensive play')
      await shown(s, labelStarts('Mark each runner Safe or Out'), 30000)
      const asked = {
        decisions: await count(s, DECISION),
        batterOut: await count(s, labelled('Out Player 1'))
      }
      await ctx.checkpoint('runners-asked', {
        readBack: async () => {
          expect(offeredEarly.decisions).equals(0)
          expect(offeredEarly.batterDrag).equals(0)
          expect(asked.decisions).equals(ids.length)
          expect(asked.batterOut).equals(0)
        }
      })
    }
    const decide = async (): Promise<void> => {
      for (const id of ids) {
        await press(`${outIds.includes(id) ? 'Out' : 'Safe'} Player ${id}`)
        if (!outIds.includes(id)) continue
        await shown(s, labelStarts('Putout by'))
        if (mask === 3 && id === 6) {
          await press('Cancel')
          await press(`Out Player ${id}`)
          await shown(s, labelStarts('Putout by'))
        }
        if (mask === 7 && outIds.includes(6) && id === 6)
          await shot(s, 'putout-picker-after')
        const choices = (await s.page.evaluate(
          `Array.from(document.querySelectorAll(${scriptLiteral(labelStarts('Putout by'))})).map(node => node.getAttribute('aria-label'))`
        )) as string[]
        await press(choices[mask === 3 ? 1 : choices.length - 1])
      }
    }
    if (mask === 7 && outIds.length === 2)
      await recordScreen(s.m, ctx.runDir, 'choice-decision', async () => {
        await ask()
        await decide()
      })
    else {
      await ask()
      if (mask === 7 && outIds.length === 0) await layoutHolds(s)
      await decide()
    }
    expect(await s.page.evaluate('[innerWidth, innerHeight]')).deep.equals([
      1200, 900
    ])
    await shown(s, labelled('Time to edit play'), 30000)
    const homeDecision = await count(s, labelStarts('Home plate decision'))
    await tap(s, 'Finish at-bat')
    await shown(s, labelHolds('Batter Player 2'), 30000)
    const expectedRuns = (mask & 4) !== 0 && !outIds.includes(8) ? 1 : 0
    const score = `Owls ${expectedRuns} · Hawks 0`
    await shown(s, labelHolds(score))
    const { game } = s.scorer
    const writes = await game.settle({
      // The override, the choice, its trajectory, each runner's call (the last
      // commits them all) and Finish at-bat. Neither a throw, nor finishing
      // the defense, nor choosing or cancelling a putout saves.
      writes: [game.saves(4 + ids.length)],
      changes: {
        ...SAVED_PLAY,
        'events.plays': after => {
          expect(after).length(1)
        },
        'events.currentPlay': after => {
          expect(after.about.atBatIndex).equals(1)
          expect(after.count).include({
            balls: 0,
            strikes: 0,
            outs: outIds.length
          })
        },
        'game.awayScore': after => {
          expect(after).equals(expectedRuns)
        },
        'game.homeScore': after => {
          expect(after).equals(0)
        }
      }
    })
    const bodies = writes.map(({ body }) => JSON.parse(body!))
    const play = bodies.flatMap(body => body.plays ?? []).at(-1) as
      SavedPlay | undefined
    await ctx.checkpoint('choice-saved', {
      readBack: async () => {
        expect(homeDecision).equals(0)
        expect(play, 'saved completed choice').not.equals(undefined)
        expect(play!.runners.filter(row => row.movement.isOut)).length(
          outIds.length
        )
        expect(
          play!.runners.some(
            row =>
              row.details.runner.id === play!.matchup.batter.id &&
              row.movement.isOut
          )
        ).equals(false)
        expect(play!.result.awayScore).equals(expectedRuns)
        const route = play!.teamStation.detail.fieldingRoute
        expect(route).length(mask === 3 ? 3 : 2)
        expect(
          route.every(
            hop =>
              Number.isFinite(hop.location.x) && Number.isFinite(hop.location.z)
          )
        ).equals(true)
      }
    })
    // The page opened again, as a reload: the screen it draws is what it
    // kept, and the server's copy is the saved play.
    await s.scorer.go(s.path)
    await shown(s, labelHolds('Batter Player 2'), 30000)
    await shown(s, labelHolds(score))
    await ctx.checkpoint('choice-reloaded', {
      readBack: async () => {
        expect(await count(s, labelStarts('Home plate decision'))).equals(0)
        await game.settle({ writes: [] })
        let stored: any
        // Until the save has landed: an early read holds no plays yet.
        await eventually(
          async () => {
            stored = await apiRead(s, `/games/${s.world.ids.game}/events`)
            if (!(Array.isArray(stored?.plays) && stored.plays.length > 0))
              throw new Error(
                `The game's events read back no plays: ${JSON.stringify(stored).slice(0, 300)}`
              )
          },
          10000,
          500
        )
        // Read back named, as the API names every player from his account:
        // in its stored form it is the route that was saved.
        expect(
          withoutNames(stored.plays.at(-1).gumbo).teamStation.detail
            .fieldingRoute
        ).deep.equals(play!.teamStation.detail.fieldingRoute)
      }
    })
  })
}

/** A fielder's choice completed with each set of runners and outs, saved and reloaded. */
export default defineHarness({
  id: 'scoring/fielder-choice/saved-and-reloaded',
  title:
    "A fielder's choice is completed runner by runner, saved with its route and reloaded",
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: ['scoring-field'],
  exclusive: false,
  surfaces: {
    // The field draws in 3D: a GPU, so the Mac's Chrome.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'bases-1-out-6': async ctx => {
      await completes(ctx, 1, [6])
    },
    'bases-2-out-7': async ctx => {
      await completes(ctx, 2, [7])
    },
    'bases-3-out-6': async ctx => {
      await completes(ctx, 3, [6])
    },
    'bases-4-out-none': async ctx => {
      await completes(ctx, 4, [])
    },
    'bases-5-out-6': async ctx => {
      await completes(ctx, 5, [6])
    },
    'bases-6-out-7': async ctx => {
      await completes(ctx, 6, [7])
    },
    'bases-7-out-6-7': async ctx => {
      await completes(ctx, 7, [6, 7])
    },
    'bases-7-out-8': async ctx => {
      await completes(ctx, 7, [8])
    },
    'bases-7-out-none': async ctx => {
      await completes(ctx, 7, [])
    }
  }
})
