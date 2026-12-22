import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { dropRunner } from '../runners/runnerChainScenarios'
import {
  board,
  frameName,
  openSoftballField,
  settleTrajectory,
  type SoftballField,
  type SoftballWorld,
  softballWorld,
  tapFielder
} from './softballField'

/**
 * A slowpitch game scored under iPride C (`softball-game`'s `cVsC`, Visitors
 * C at Hosts C): the rules card and All rules, the 1-1 count, the courtesy
 * foul (FREE FOUL) and the foul-out after it with its history line, the In
 * Play deck without Bunt, the More menu's iPride rows, the runner reasons,
 * Pitch Hit Batter's Ball / Strike, Illegal Pitch, the short fielder on the
 * defence sheet, the player entry sheet and the roster's Defense tab; then
 * Hosts C's coach finds SF in the plan picker and saves it in a player's
 * settings, and the league's administrator changes `ownRules`' preset with
 * the game's own override kept, which the Overrides sliders follow. Every
 * change is read back from the server.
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

/** Step 1: the rules card, All rules and the 1-1 count. */
async function rulesCard(
  ctx: HarnessContext,
  sw: SoftballWorld,
  f: SoftballField
): Promise<void> {
  await f.shown('All rules', 45000)
  await ctx.checkpoint('rules-card', {
    expect: [
      { text: 'Count starts 1-1' },
      { text: 'Rules: iPride · Division C · Hosts C \\(C\\) vs Visitors C' },
      { text: '^All rules$' },
      { text: '^Dismiss$' },
      { text: '^Game rules$', absent: true }
    ],
    readBack: async () => {
      const answer = await sw.rules('cVsC')
      expect(answer.rules.presetId).equals('ipride.C')
      expect(answer.mayEdit, "a scorekeeper's mayEdit").equals(false)
    }
  })
  await f.frame(frameName(ctx, 'rules-card-after.png'))
  await f.tap('All rules')
  await f.shown('Game length')
  // The list is taller than a phone: each group is scrolled to before it is read.
  for (const group of ['Home runs', 'Count']) {
    await f.app.reach(group)
    expect(await f.showing(group), `All rules lists ${group}`).equals(true)
  }
  await f.frame(frameName(ctx, 'all-rules-after.png'))
  await f.app.reach('Stats')
  await f.shown('Stats')
  await f.tap('Done')
  await f.gone('Game length')
  await f.shown('All rules')
  await f.tap('Dismiss')
  await f.gone('All rules')
  await ctx.checkpoint('count-start', {
    expect: [{ text: '^Ball$' }],
    readBack: async () => {
      await expectBoard(sw, { balls: 1, strikes: 1, outs: 0 })
    }
  })
  if (ctx.surface === 'ios-app') await f.frame('scoring-count-ios-after.png')
}

/** Step 2: the courtesy foul, the foul-out and its history line. */
async function courtesyFoul(
  ctx: HarnessContext,
  sw: SoftballWorld,
  f: SoftballField
): Promise<void> {
  await f.tap('Called Strike')
  await f.shown('Free Foul')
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

/**
 * A single to shallow left: Swing in Play, Single, the left fielder tapped
 * where the ball was fielded, then the trajectory, until the batter stands
 * on first.
 */
async function single(sw: SoftballWorld, f: SoftballField): Promise<void> {
  await f.tap('Swing in Play')
  await f.tap('Single')
  await f.shown(/^Tap or drag a player to where the ball was fielded/)
  await tapFielder(f, 'LF')
  await eventually(async () => {
    if (await f.showing(/^Drag up and down for ball trajectory/))
      await settleTrajectory(f)
    if (await f.showing('Finish at-bat')) await f.tap('Finish at-bat')
    expect((await board(sw, 'cVsC')).first, 'a runner on first').equals(true)
  }, 45000)
  // The single stays open to runner drags for its correction window: a drag
  // made then is part of the hit (no reason sheet), so the window is let
  // close, or closed by its Done, first.
  const correction = /^Drag any other runners/
  try {
    await f.gone(correction, 20000)
  } catch {
    await f.tap('Done')
    await f.gone(correction)
  }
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
  await f.tap('More')
  await f.shown('Illegal Pitch')
  await ctx.checkpoint('more-menu', {
    expect: [
      { text: '^Illegal Pitch' },
      { text: '^Pitch Hit Batter' },
      { text: '^Balk', absent: true },
      { text: '^Dropped Third Strike', absent: true }
    ]
  })
  await f.frame(frameName(ctx, 'more-menu-after.png'))
  await closeMore(f)

  await single(sw, f)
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

/** Step 7: Hosts C's coach: the plan picker and a player's settings. */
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

/** Step 8: the league's administrator sets `ownRules`' preset. */
async function gameRules(
  ctx: HarnessContext,
  sw: SoftballWorld
): Promise<void> {
  const f = await openSoftballField(sw, 'leagueAdmin', 'ownRules')
  await f.shown('Game rules', 45000)
  await ctx.checkpoint('game-rules-card', {
    expect: [{ text: '^Game rules$' }, { text: '^All rules$' }],
    readBack: async () => {
      const answer = await sw.rules('ownRules', 'leagueAdmin')
      expect(answer.mayEdit, "the league admin's mayEdit").equals(true)
    }
  })
  await f.frame(frameName(ctx, 'game-rules-card-after.png'))
  await f.tap('Game rules')
  // The sheet lists every preset, and on a phone the iPride ones are below
  // the fold: a checkpoint wants them seen, and on a Galaxy S23's 2340 rows
  // the hierarchy does not hold them until they are scrolled to.
  if (!f.web)
    await f.m.scrollUntilVisible({
      element: { text: '^iPride · Division C' },
      direction: 'DOWN',
      timeout: 30000
    })
  await f.shown('iPride · Division B')
  await ctx.checkpoint('game-rules', {
    expect: [
      { text: '^iPride · Division C' },
      { text: '^iPride · Division B' }
    ],
    readBack: async () => {
      const marked = await f.checked('iPride · Division C')
      if (marked !== undefined)
        expect(marked, 'iPride C is marked').equals(true)
    }
  })
  await f.frame(frameName(ctx, 'game-rules-after.png'))
  await f.tap('iPride · Division B')
  await f.gone('iPride · Division A')
  await f.shown(/Rules: iPride · Division B/)
  await ctx.checkpoint('game-rules-picked', {
    expect: [{ text: 'Rules: iPride · Division B.*' }],
    readBack: async () => {
      const answer = await sw.rules('ownRules', 'leagueAdmin')
      expect(answer.own, "the game's own rules").deep.equals({
        preset: 'ipride.B',
        overrides: { ballsForWalk: 3 }
      })
      expect(answer.mayEdit).equals(true)
      expect(answer.rules.presetId).equals('ipride.B')
    }
  })
  await f.frame(frameName(ctx, 'game-rules-picked-after.png'))
  await f.tap('Dismiss')
  await f.gone('All rules')
  await f.app.menu('Overrides')
  await f.shown('Balls 0')
  await ctx.checkpoint('overrides-sliders', {
    expect: [
      { text: '^Balls 2$' },
      { text: '^Balls 3$', absent: true },
      { text: '^Strikes 2$' },
      { text: '^Strikes 3$', absent: true }
    ],
    readBack: async () => {
      expect(await f.labels(/^Balls \d+$/), 'three Balls stops').deep.equals([
        'Balls 0',
        'Balls 1',
        'Balls 2'
      ])
    }
  })
  await f.frame(frameName(ctx, 'overrides-sliders-after.png'))
  await f.tap('Cancel')
  await f.gone('Balls 0')
}

async function iprideC(ctx: HarnessContext): Promise<void> {
  const sw = await softballWorld(ctx)
  const f = await openSoftballField(sw, 'scorekeeper', 'cVsC')
  await rulesCard(ctx, sw, f)
  await courtesyFoul(ctx, sw, f)
  await menusAndRunners(ctx, sw, f)
  await pitchRows(ctx, sw, f)
  await shortFielder(ctx, f)
  await coachPositions(ctx, sw)
  await gameRules(ctx, sw)
}

export default defineHarness({
  id: 'scoring/softball-rules/slowpitch-count',
  title:
    'An iPride C game counts from 1-1 with a courtesy foul, shows its rules, menus and short fielder, and keeps a game override when its preset changes',
  kind: 'e2e',
  covers: [
    'src/app/scoring/RulesCard.tsx',
    'src/app/scoring/ruleLabels.ts',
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
    'src/app/scoring/OverridesEditor.tsx',
    'src/app/scoring/plan/PlanTab.tsx',
    'src/app/scoring/plan/PlanFieldPicker.tsx',
    'src/app/screens/CoachGameScreen.tsx',
    'src/app/screens/PlayerSettingsTab.tsx',
    'src/app/components/PositionFieldPicker.tsx',
    'src/server/routes/gameRules.ts',
    'src/common/servedGameRules.ts',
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
  minutes: 25,
  guards: [],
  faults: ['api-500', 'hidden-element', 'not-saved'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'ipride-c': iprideC
  }
})
