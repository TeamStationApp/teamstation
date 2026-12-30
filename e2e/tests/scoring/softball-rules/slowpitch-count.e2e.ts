import { expect } from 'chai'

import { createPlayers } from '../../../../src/app/field/fieldModel'
import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { dropRunner } from '../runners/runnerChainScenarios'
import { END_HALF } from './gameControl'
import {
  board,
  CHOICES_MESSAGE,
  frameName,
  moves,
  openGameReduced,
  openSoftballField,
  single,
  type SoftballField,
  type SoftballWorld,
  softballWorld,
  tapFielder
} from './softballField'

/**
 * A slowpitch game under iPride (`softball-game`'s `cVsC`, Visitors C at
 * Hosts C): it opens with nothing about rules, counts from 1-1, and gives one
 * free foul before the foul that is an out, with its history line; no Bunt in
 * the In Play deck, softball's More rows and runner reasons, Pitch Hit
 * Batter's Ball / Strike, Illegal Pitch; ten fielders, each tapped once; the
 * short fielder on the defence sheet, the player entry sheet and the roster's
 * Defense tab; a runner placed at the start of a bottom half. Then Hosts C's
 * coach finds SF in the plan picker and saves it in a player's settings.
 * Every change is read back from the server.
 */

/** Hosts C's batters and fielders in order: the tenth plays SF. */
const HOSTS_SF = 'Soto'
/** Hosts C's leadoff (`hostsLeadoff`), who prefers P. */
const HOSTS_LEADOFF = 'Ohtani'
/** Visitors C's leadoff, the first batter of `cVsC`. */
const LEADOFF = 'Judge'

/**
 * On Android the tenth fielder's row can sit under the defence sheet's
 * Create Player footer, clipped by the list above it (a Galaxy S23's 2340
 * rows): the list is swiped up until its SF chip ends above the footer.
 */
async function showTenthFielder(f: SoftballField): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const chip = (await f.app.find('SF'))?.bounds
    const footer = (await f.app.find('Create Player'))?.bounds
    if (footer == null)
      throw new Error('the defence sheet has no Create Player')
    if (chip != null && chip.y + chip.height <= footer.y - 6) return
    const x = Math.round(footer.x + footer.width / 2)
    await f.app.m.swipe({
      startX: x,
      startY: Math.round(footer.y - 60),
      endX: x,
      endY: Math.round(footer.y - 460),
      duration: 400
    })
    await new Promise(resolve => setTimeout(resolve, 600))
  }
  throw new Error('the SF row never came clear of the Create Player footer')
}

async function expectBoard(
  sw: SoftballWorld,
  want: Partial<Awaited<ReturnType<typeof board>>>
): Promise<void> {
  await eventually(async () => {
    const now = await board(sw, 'cVsC')
    for (const [key, value] of Object.entries(want))
      expect(
        (now as unknown as Record<string, unknown>)[key],
        `stored ${key}`
      ).deep.equals(value)
  }, 20000)
}

/** Closes the open More menu by its backdrop, above the panel. */
async function closeMore(f: SoftballField): Promise<void> {
  const backdrop = await f.bounds('Dismiss More')
  if (backdrop == null) {
    await f.tap('Dismiss More')
  } else {
    // Clear of the menu (left) and of an iPhone's status bar (top).
    await f.app.point(
      backdrop.x + backdrop.width * 0.85,
      backdrop.y + backdrop.height * 0.2
    )
  }
  await f.gone('Illegal Pitch')
}

/**
 * Drags first's runner to `decision` until its reason sheet shows `reason`.
 * A drag made while the play just scored still settles moves nothing (the
 * runner stays on first, no sheet), so it is made again, at most three times,
 * once the stored board reads the runner still on first.
 */
async function dragFirst(
  sw: SoftballWorld,
  f: SoftballField,
  decision: 'Safe' | 'Out',
  reason: string
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    await dropRunner(f.runnerField(), 1, decision)
    try {
      await f.shown(reason, 8000)
      return
    } catch (error) {
      if (attempt >= 3) throw error
      expect(
        (await board(sw, 'cVsC')).first,
        'the runner still on first'
      ).equals(true)
    }
  }
}

/** Step 1: nothing about rules, and the 1-1 count. */
async function opens(
  ctx: HarnessContext,
  sw: SoftballWorld,
  f: SoftballField
): Promise<void> {
  await f.shown('Called Strike', 45000)
  await ctx.checkpoint('count-start', {
    expect: [
      { text: '^Ball$' },
      { text: '^All rules$', absent: true },
      { text: `^${CHOICES_MESSAGE}$`, absent: true },
      { text: '^Start with these rules$', absent: true }
    ],
    readBack: async () => {
      const answer = await sw.rules('cVsC')
      expect(answer.rules.rules).deep.include({ set: 'ipride', fielders: 10 })
      expect(answer.rules.pending).deep.equals([])
      await expectBoard(sw, { balls: 1, strikes: 1, outs: 0 })
    }
  })
  await f.frame(frameName(ctx, 'scoring-start-after.png'))
}

/** Step 2: the courtesy foul, the foul-out and its history line. */
async function courtesyFoul(
  ctx: HarnessContext,
  sw: SoftballWorld,
  f: SoftballField
): Promise<void> {
  await moves(
    f,
    'foul-face',
    async () => {
      await f.tap('Called Strike')
      await f.shown('Free Foul')
    },
    { of: /Foul/, renamed: ['Foul Ball'] }
  )
  await ctx.checkpoint('foul-two-strikes', {
    expect: [{ text: '^Free Foul$' }, { text: '^Foul Ball$', absent: true }],
    readBack: async () => {
      await expectBoard(sw, { balls: 1, strikes: 2, courtesyFoulsUsed: 0 })
    }
  })
  await f.frame(frameName(ctx, 'foul-two-strikes-after.png'))
  await f.tap('Free Foul')
  await f.shown('Foul — Out')
  await ctx.checkpoint('foul-out-face', {
    expect: [{ text: '^Foul — Out$' }],
    readBack: async () => {
      await expectBoard(sw, { balls: 1, strikes: 2, courtesyFoulsUsed: 1 })
    }
  })
  await f.frame(frameName(ctx, 'foul-out-face-after.png'))
  await f.tap('Foul — Out')
  await expectBoard(sw, { outs: 1, balls: 1, strikes: 1 })
  await f.holdUndo()
  const line = `${LEADOFF} strikes out`
  await f.shown(new RegExp(line))
  await ctx.checkpoint('history-foul-out', {
    expect: [{ text: `.*${line}.*` }],
    readBack: async () => {
      await expectBoard(sw, { outs: 1 })
    }
  })
  await f.frame(frameName(ctx, 'history-foul-out-after.png'))
  // The backdrop fills the screen and the history's rows stand over its
  // centre, so it is pressed near its top, clear of the rows.
  await f.app.m.tapOn({ point: '50%,8%' })
  await f.gone('Dismiss scoring history')
}

/** Step 3: the In Play deck, the More menu and the runner reasons. */
async function menusAndRunners(
  ctx: HarnessContext,
  sw: SoftballWorld,
  f: SoftballField
): Promise<void> {
  await ctx.checkpoint('in-play', {
    expect: [
      { text: '^Swing in Play$' },
      { text: '^Bunt in Play$', absent: true }
    ]
  })
  await f.frame(frameName(ctx, 'in-play-after.png'))
  await moves(f, 'more-opens', async () => {
    await f.tap('More')
    await f.shown('Illegal Pitch')
  })
  await ctx.checkpoint('more-menu', {
    expect: [
      { text: '^Illegal Pitch' },
      { text: '^Pitch Hit Batter' },
      { text: '^Balk', absent: true },
      { text: '^Dropped Third Strike', absent: true }
    ]
  })
  await f.frame(frameName(ctx, 'more-menu-after.png'))
  await moves(f, 'more-closes', async () => {
    await closeMore(f)
  })

  await single(f, async () => (await board(sw, 'cVsC')).first)
  // To second: the reasons a safe advance may have, with no steal.
  await dragFirst(sw, f, 'Safe', 'Throwing Error')
  await ctx.checkpoint('advance-reasons', {
    expect: [
      { text: '^Throwing Error$' },
      { text: '^Fielding Error$' },
      { text: '^Other$' },
      { text: '^Stolen Base$', absent: true }
    ]
  })
  await f.tap('Cancel')
  await f.gone('Throwing Error')
  await expectBoard(sw, { first: true, outs: 1 })
  // Off first and out: Left Base Early, never Picked Off.
  await dragFirst(sw, f, 'Out', 'Left Base Early')
  await ctx.checkpoint('out-reasons', {
    expect: [
      { text: '^Left Base Early$' },
      { text: '^Picked Off$', absent: true }
    ],
    readBack: async () => {
      await expectBoard(sw, { first: true, outs: 1 })
    }
  })
  await f.tap('Cancel')
  await f.gone('Left Base Early')
  await expectBoard(sw, { first: true, outs: 1 })
}

/** Steps 4 and 5: Pitch Hit Batter's Strike, then Illegal Pitch's ball. */
async function pitchRows(
  ctx: HarnessContext,
  sw: SoftballWorld,
  f: SoftballField
): Promise<void> {
  const before = await board(sw, 'cVsC')
  await f.tap('More')
  await f.tap('Pitch Hit Batter')
  await f.shown('Strike (in zone)')
  await ctx.checkpoint('pitch-hit-batter', {
    expect: [{ text: '^Ball' }, { text: '^Strike \\(in zone\\)' }]
  })
  await f.frame(frameName(ctx, 'pitch-hit-batter-after.png'))
  await f.tap('Strike (in zone)')
  await expectBoard(sw, { strikes: before.strikes + 1, first: true })
  const held = await board(sw, 'cVsC')
  await f.tap('More')
  await f.tap('Illegal Pitch')
  await ctx.checkpoint('illegal-pitch', {
    expect: [{ text: '^Ball$' }],
    readBack: async () => {
      await expectBoard(sw, {
        balls: held.balls + 1,
        strikes: held.strikes,
        first: true
      })
    }
  })
}

/** Step 6: SF on the defence sheet, the entry sheet and the Defense tab. */
async function shortFielder(
  ctx: HarnessContext,
  f: SoftballField
): Promise<void> {
  await f.shown(new RegExp(HOSTS_SF))
  // Each of the ten stands clear of the others: a tap opens its own sheet.
  const fielders = createPlayers(10).filter(({ id }) => !/^R\d$/.test(id))
  expect(fielders, 'the field without its runners').has.length(10)
  for (const { id } of fielders) {
    await tapFielder(f, id)
    await f.shown(new RegExp(`^Assign ${id} #`))
    await f.tap('Cancel')
    await f.gone('Defensive roster')
  }
  await tapFielder(f, 'P')
  await f.shown('Defensive roster')
  if (ctx.surface === 'android-app') await showTenthFielder(f)
  await ctx.checkpoint('defence-sheet', {
    expect: [
      { text: '^Fielders$' },
      // iOS reads each row as its button's label ("Assign P #10 Soto"), not
      // the position chip in it: there the tenth fielder's row stands for SF.
      ctx.surface === 'ios-app'
        ? { text: `^Assign P #10 ${HOSTS_SF}$` }
        : { text: '.*SF.*' }
    ]
  })
  await f.frame(frameName(ctx, 'defence-sheet-after.png'))
  await f.tap('Create Player')
  await f.shown('Player position SF')
  await ctx.checkpoint('player-entry-positions', {
    expect: [{ text: '^Player position SF$' }, { text: '^Player position CF$' }]
  })
  await f.frame(frameName(ctx, 'player-entry-positions-after.png'))
  await f.tap('Cancel')
  await f.gone('Player position SF')
  await f.tap('Cancel')
  await f.gone('Defensive roster')

  await f.app.menu('Set Team Rosters')
  await f.tap('Defense')
  // iOS shows each card's pressable as one button named for its press
  // ("Clear SF"), so the card's own id inside it is not in the tree there.
  const ios = ctx.surface === 'ios-app'
  const cardOf = (position: string): string =>
    ios ? `Clear ${position}` : `Defense ${position} card`
  await eventually(async () => {
    expect(await f.bounds(cardOf('SF')), 'the SF card').not.equals(undefined)
  }, 30000)
  const row = await f.bounds('Defense controls row')
  const sf = await f.bounds(cardOf('SF'))
  const cf = await f.bounds(cardOf('CF'))
  await ctx.checkpoint('defense-tab', {
    expect: [
      { id: 'Defense controls row' },
      ios ? { text: `^${cardOf('SF')}$` } : { id: cardOf('SF') }
    ],
    readBack: async () => {
      expect(row, 'Help and Clear in their own row').not.equals(undefined)
      expect(sf).not.equals(undefined)
      expect(cf).not.equals(undefined)
      const apart =
        sf!.x + sf!.width <= cf!.x ||
        cf!.x + cf!.width <= sf!.x ||
        sf!.y + sf!.height <= cf!.y ||
        cf!.y + cf!.height <= sf!.y
      expect(apart, 'SF and CF do not overlap').equals(true)
      expect(row!.y + row!.height, 'the row stands above the cards').lte(
        Math.min(sf!.y, cf!.y) + 1
      )
    }
  })
  await f.frame(frameName(ctx, 'defense-tab-after.png'))
  // Nothing was changed, so the footer offers Back, not Cancel.
  await f.tap('Back')
  await f.gone('Defense controls row')
}

/** Step 7: a runner placed at the start of the bottom of an inning. */
async function placedRunner(
  ctx: HarnessContext,
  sw: SoftballWorld,
  f: SoftballField
): Promise<void> {
  // The half ends on another device while this one is on another game.
  await f.openGame('cVsA')
  await sw.seed('cVsC', [END_HALF])
  await f.openGame('cVsC')
  await expectBoard(sw, { half: 'Bottom', first: false })
  await f.tap('More')
  await f.tapMatching(/^Place a Runner/)
  await f.tap('Place runner on base')
  await f.tap('Place runner on 1B')
  await f.tapMatching(/^Select runner /)
  await ctx.checkpoint('runner-placed', {
    readBack: async () => {
      await expectBoard(sw, { half: 'Bottom', first: true, outs: 0 })
    }
  })
  await f.frame(frameName(ctx, 'runner-placed-after.png'))
}

/** Step 8: Hosts C's coach: the plan picker and a player's settings. */
async function coachPositions(
  ctx: HarnessContext,
  sw: SoftballWorld
): Promise<void> {
  const f = await openSoftballField(sw, 'coach', 'cVsC')
  await f.app.open(`games/${sw.ids.cVsC}/coach/${sw.ids.hostsC}`)
  await f.shown('Save Rosters', 60000)
  await f.tap('Plan')
  await eventually(async () => {
    expect(await f.bounds('Plan cell 1-1')).not.equals(undefined)
  }, 30000)
  const cell = await f.bounds('Plan cell 1-1')
  await f.app.point(cell!.x + cell!.width / 2, cell!.y + cell!.height / 2)
  await eventually(async () => {
    expect(await f.bounds('Plan pick SF'), 'SF in the picker').not.equals(
      undefined
    )
  }, 20000)
  await ctx.checkpoint('plan-positions', {
    expect: [{ id: 'Plan pick SF' }, { id: 'Plan pick CF' }]
  })
  await f.frame(frameName(ctx, 'plan-positions-after.png'))
  await f.tap('Close the field')
  await f.tap('Roster')
  // Hosts C's leadoff, who prefers P: his card on the roster.
  const card = new RegExp(`^${HOSTS_LEADOFF}, .*edit settings$`)
  await f.tapMatching(card)
  await f.shown('Player position SF')
  await f.tap('Player position SF')
  await f.tap('Save')
  await f.shown('Saved.')
  await f.tap('Cancel')
  await f.tapMatching(card)
  await f.shown('Player position SF')
  await ctx.checkpoint('player-positions', {
    expect: [{ text: '^Player position SF$' }],
    readBack: async () => {
      const roster = await sw.call(
        'coach',
        'GET',
        `/teams/${sw.ids.hostsC}/roster`
      )
      expect(roster.status, 'the roster read').equals(200)
      const rows = roster.body as Array<{
        userId?: string
        positions?: string[]
      }>
      const leadoff = rows.find(row => row.userId === sw.ids.hostsLeadoff)
      expect(leadoff?.positions, "the leadoff's stored positions").includes(
        'SF'
      )
    }
  })
  await f.frame(frameName(ctx, 'player-positions-after.png'))
}

async function iprideC(ctx: HarnessContext): Promise<void> {
  const sw = await softballWorld(ctx)
  const f = await openSoftballField(sw, 'scorekeeper', 'cVsC')
  await opens(ctx, sw, f)
  await courtesyFoul(ctx, sw, f)
  await menusAndRunners(ctx, sw, f)
  await pitchRows(ctx, sw, f)
  await shortFielder(ctx, f)
  await placedRunner(ctx, sw, f)
  if (f.web) {
    const reducedMotion = true
    await openGameReduced(f, 'cVsC')
    await moves(
      f,
      'reduced-more-opens',
      async () => {
        await f.tap('More')
        await f.shown('Illegal Pitch')
      },
      { reducedMotion }
    )
    await moves(
      f,
      'reduced-more-closes',
      async () => {
        await closeMore(f)
      },
      { reducedMotion }
    )
  }
  await coachPositions(ctx, sw)
}

export default defineHarness({
  id: 'scoring/softball-rules/slowpitch-count',
  title:
    'An iPride game opens with nothing about rules, counts from 1-1 with a free foul, and has softball’s menus, ten fielders and a runner placed in either half',
  kind: 'e2e',
  covers: [
    'src/app/scoring/ScoringRadioRow.tsx',
    'src/app/scoring/ScoringScreen.tsx',
    'src/app/field/BaseballScreen.tsx',
    'src/app/field/fieldModel.ts',
    'src/app/scoring/ScoringControlAppearance.tsx',
    'src/app/scoring/OutcomeControls.tsx',
    'src/app/scoring/OutcomePicker.tsx',
    'src/app/scoring/OutcomePicker.native.tsx',
    'src/app/scoring/moreActions.ts',
    'src/app/scoring/MoreMenu.tsx',
    'src/app/scoring/MoreMenu.native.tsx',
    'src/app/scoring/ScoringMenuAppearance.tsx',
    'src/app/scoring/RunnerControls.tsx',
    'src/app/scoring/playDescription.ts',
    'src/app/scoring/DefensiveRosterSheet.tsx',
    'src/app/scoring/DefensiveField.tsx',
    'src/app/scoring/PlayerEntrySheet.tsx',
    'src/app/scoring/PlayerPositionField.tsx',
    'src/app/scoring/RosterEditor.tsx',
    'src/app/scoring/TiebreakerSheets.tsx',
    'src/app/scoring/plan/PlanTab.tsx',
    'src/app/scoring/plan/PlanFieldPicker.tsx',
    'src/app/screens/CoachGameScreen.tsx',
    'src/app/screens/PlayerSettingsTab.tsx',
    'src/app/components/PositionFieldPicker.tsx',
    'src/server/dev/fixtures/softballGame.ts'
  ],
  stack: 'isolated',
  fixtures: ['softball-game'],
  exclusive: false,
  surfaces: {
    // The scoring screen draws in 3D: a GPU on every role, so the Mac's
    // Chrome and physical phones.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    },
    'ios-app': {
      devices: [
        { role: 'phone', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 20,
  guards: [],
  faults: ['api-500', 'hidden-element', 'not-saved'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'ipride-c': iprideC
  }
})
