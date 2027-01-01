import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  clear,
  drop,
  type ShapedDevice,
  whileShaped
} from '../../../rigs/platform/phoneNetwork'
import { pitchByHand } from './gameControl'
import {
  board,
  filmed,
  frameName,
  moves,
  openSoftballField,
  reenterGame,
  type SoftballField,
  type SoftballWorld,
  softballWorld,
  tapFielder
} from './softballField'

/**
 * A team that pitches to itself, under iPride. In `offline-and-back` the
 * scorekeeper chooses it in the Assign pitcher sheet, then scores with the
 * stack's API held: four walks bring a run in, the run is undone and scored
 * again, the game is left and reopened from the device's own copy, the
 * Defense tab reads "Team" at P, and a player goes back there. Once the
 * server answers, the stored game has the run on the Team line and no
 * pitching line for the stand-in. In `coach-keeps-it` Hosts C's coach saves
 * a batting order and the team goes on pitching to itself, until the coach
 * empties P and the scorekeeper is asked for a pitcher. In a browser the
 * sheet's coming, and its going as the team is chosen, are judged frame by
 * frame. `dead-link` is a phone's: chosen, scored and reopened on a link that
 * passes nothing.
 */

/** The scoring stand-in at P (`SELF_PITCH_ID`). */
const TEAM = 0
const CARD = /^Team pitches to itself/
const ASK = 'Assign a pitcher'
/** P's card on the Defense tab; Android adds who stands there: `, Team`. */
const CLEAR_P = /^Clear P(, .*)?$/

/** Who pitches for the hosts, as the server holds it. */
async function storedPitcher(
  sw: SoftballWorld
): Promise<number | null | undefined> {
  return (await sw.state('cVsC')).liveData.boxscore.teams.home.defense.P
}

/** Opens the Assign pitcher sheet from whoever stands on the mound. */
async function openAssign(f: SoftballField): Promise<void> {
  await tapFielder(f, 'P')
  await f.shown('Defensive roster')
}

/** The sheet and the scorer's words, judged apart from the field behind them. */
const OF_SHEET = /Team pitches to itself|Defensive|^Assign P |^Bench$|^Cancel$/

/** The sheet opened and the team chosen in it, each judged as it is drawn. */
async function chooseTeamJudged(f: SoftballField): Promise<void> {
  const judged = { of: OF_SHEET }
  await moves(
    f,
    'assign-pitcher-opens',
    async () => {
      await openAssign(f)
    },
    judged
  )
  await moves(
    f,
    'team-chosen',
    async () => {
      await f.tapMatching(CARD)
      await f.gone('Defensive roster')
    },
    judged
  )
}

/** Chooses the team, and waits for the sheet to go. */
async function chooseTeam(f: SoftballField): Promise<void> {
  await openAssign(f)
  await f.tapMatching(CARD)
  await f.gone('Defensive roster')
}

/**
 * Taps Ball once and waits for the screen to read `after`. The pitch buttons
 * stand disabled for a moment after a pitch: a tap refused as not actionable
 * pressed nothing, so it is made again.
 */
async function ball(f: SoftballField, after: RegExp): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await f.tap('Ball')
      break
    } catch (error) {
      if (attempt >= 5) throw error
      await new Promise(resolve => setTimeout(resolve, 1000))
    }
  }
  await f.boardShown(after, 20000)
}

/** One batter walked: iPride's count starts at one ball. */
async function walk(f: SoftballField, runs: number): Promise<void> {
  await ball(f, / 2 balls 1 strikes /)
  await ball(f, / 3 balls 1 strikes /)
  await ball(f, new RegExp(`Visitors C ${runs} .* 1 balls 1 strikes `))
}

/** Waits until the Undo strip names a play that matches `play`. */
async function undoReads(f: SoftballField, play: RegExp): Promise<void> {
  await eventually(async () => {
    expect(await f.undoLine(), 'the play Undo takes back').match(play)
  }, 15000)
}

/** Opens the Defense tab of the hosts' roster. */
async function openDefense(f: SoftballField): Promise<void> {
  await f.app.menu('Set Team Rosters')
  await f.tap('Home Team')
  await f.tap('Defense')
  await f.shown(CLEAR_P)
}

/** Leaves the game and opens it again, from what the device keeps. */
async function reopen(f: SoftballField): Promise<void> {
  const { ctx } = f.sw
  if (!f.web) {
    const appId = ctx.app(
      ctx.surface === 'ios-app' ? 'teamstation-ios' : 'teamstation-android'
    )
    await f.app.m.stopApp({ appId })
    await f.app.m.launchApp({ appId })
    await f.openGame('cVsC')
  } else {
    // Out and in again with no page load: scoring opens on the plays the
    // tab's own copy holds.
    await reenterGame(f)
    await f.shown('Open scoring menu', 60000)
  }
}

async function offlineAndBack(ctx: HarnessContext): Promise<void> {
  const setFault = ctx.stack.setFault
  if (setFault == null)
    throw new BlockedError('needs a stack whose fault server can be set')
  const sw = await softballWorld(ctx)
  const f = await openSoftballField(sw, 'scorekeeper', 'cVsC')
  const player = (await storedPitcher(sw))!

  await openAssign(f)
  await ctx.checkpoint('assign-pitcher', {
    expect: [{ text: '^Team pitches to itself' }]
  })
  await f.frame(frameName(ctx, 'assign-pitcher-offered.png'))
  await f.tap('Cancel')
  await f.gone('Defensive roster')
  await chooseTeamJudged(f)
  await openAssign(f)
  await ctx.checkpoint('assign-pitcher-team', {
    expect: [{ text: '^Team pitches to itself' }],
    // Its reference picture is a browser's.
    ...(f.web ? { golden: {} } : {})
  })
  await f.frame(frameName(ctx, 'assign-pitcher-after.png'))
  await f.tap('Cancel')
  await f.gone('Defensive roster')
  await f.boardShown(/ · Pitcher Team/)
  // The choice is a change of the lineup, saved with the first pitch or
  // before it: it is there before the server goes.
  await eventually(async () => {
    expect(await storedPitcher(sw), 'the team at P').equals(TEAM)
  }, 20000)

  await setFault('api-hang')
  try {
    await filmed(ctx, f, 'self-pitch-offline', async () => {
      await walk(f, 0)
      await walk(f, 0)
      await walk(f, 0)
      await walk(f, 1)
      await undoReads(f, / walks$/)
      await f.tapMatching(/^Undo /)
      await f.boardShown(/Visitors C 0 .* 3 balls 1 strikes /, 20000)
      await undoReads(f, /^Ball$/)
      await ball(f, /Visitors C 1 .* 1 balls 1 strikes /)
      await undoReads(f, / walks$/)
      await reopen(f)
      await f.boardShown(/Visitors C 1 .* 1 balls 1 strikes /, 60000)
      await f.boardShown(/ · Pitcher Team/)
    })
    await f.frame(frameName(ctx, 'self-pitch-reopened.png'))

    await openDefense(f)
    await ctx.checkpoint('defense-tab-team', {
      expect: [{ text: CLEAR_P.source }],
      readBack: async () => {
        expect(
          await f.showing(/^Team pitches to itself/),
          'the choice is the Assign pitcher sheet’s alone'
        ).equals(false)
      }
    })
    await f.frame(frameName(ctx, 'defense-tab-team.png'))
    await f.tap('Back')
    await f.gone(CLEAR_P)

    // The player who pitched before, on the bench since.
    await openAssign(f)
    await f.tapMatching(/^Assign P #1 /)
    await f.gone('Defensive roster')
    await f.boardShown(/ · Pitcher (?!Team)/)
  } finally {
    await setFault(null)
  }
  await eventually(async () => {
    expect(await storedPitcher(sw), 'a player at P again').equals(player)
    expect((await board(sw, 'cVsC')).runs).deep.equals({ away: 1, home: 0 })
  }, 120000)

  await ctx.checkpoint('team-line', {
    readBack: async () => {
      await eventually(async () => {
        const read = await sw.call(
          'scorekeeper',
          'GET',
          `/games/${sw.ids.cVsC}/box-score`
        )
        expect(read.status).equals(200)
        const line = read.body.teamLines.find(
          (row: { teamId: string }) => row.teamId === sw.ids.hostsC
        )
        expect(line?.r, 'the run on the Team line').equals(1)
        for (const row of read.body.pitching) {
          expect(row.name, 'no line for the stand-in').not.equals('Team')
          expect(row.r ?? 0, `${row.name} is charged nothing`).equals(0)
        }
      }, 60000)
    }
  })
}

/**
 * A phone in a dead spot: its link is up and passes nothing, so a request is
 * neither answered nor refused. The team is chosen, a pitch scored, the app
 * closed and opened again and another pitch scored, all from what the phone
 * keeps; the server has it all once the link is back.
 */
async function deadLink(ctx: HarnessContext): Promise<void> {
  const sw = await softballWorld(ctx)
  const f = await openSoftballField(sw, 'scorekeeper', 'cVsC')
  const link = f.m as ShapedDevice
  const player = await storedPitcher(sw)
  await whileShaped(link, async () => {
    await filmed(ctx, f, 'self-pitch-dead-link', async () => {
      await drop(link)
      await chooseTeam(f)
      await f.boardShown(/ · Pitcher Team/, 10000)
      await ball(f, /Visitors C 0 .* 2 balls 1 strikes .* · Pitcher Team/)
      await f.frame(frameName(ctx, 'self-pitch-dead-link.png'))
      await reopen(f)
      await f.boardShown(
        /Visitors C 0 .* 2 balls 1 strikes .* · Pitcher Team/,
        30000
      )
      await ball(f, /Visitors C 0 .* 3 balls 1 strikes .* · Pitcher Team/)
      await f.frame(frameName(ctx, 'self-pitch-dead-link-reopened.png'))
      await ctx.checkpoint('nothing-sent-yet', {
        readBack: async () => {
          expect(await storedPitcher(sw), 'P on the server').equals(player)
        }
      })
      await clear(link)
      await ctx.checkpoint('stored', {
        readBack: async () => {
          await eventually(async () => {
            expect(await storedPitcher(sw), 'the team at P').equals(TEAM)
            expect(await board(sw, 'cVsC')).deep.include({
              balls: 3,
              strikes: 1
            })
          }, 90000)
        }
      })
    })
  })
}

async function coachKeepsIt(ctx: HarnessContext): Promise<void> {
  const sw = await softballWorld(ctx)
  const scorer = await openSoftballField(sw, 'scorekeeper', 'cVsC')
  await chooseTeam(scorer)
  await eventually(async () => {
    expect(await storedPitcher(sw), 'the team at P').equals(TEAM)
  }, 20000)
  const order = async (): Promise<number[]> =>
    (await sw.state('cVsC')).liveData.boxscore.teams.home.battingOrder
  const before = await order()

  // Before the first pitch, which locks the order, the coach moves the last
  // batter but one to the end, and saves.
  const coach = await openSoftballField(sw, 'coach', 'cVsC')
  await coach.app.open(`games/${sw.ids.cVsC}/coach/${sw.ids.hostsC}`)
  await coach.shown('Save Rosters', 60000)
  await coach.tap('Defense')
  await coach.shown('Clear P')
  await coach.frame(frameName(ctx, 'coach-defense-tab-team.png'))
  await coach.tap('Lineup')
  await coach.shown(/^Remove /)
  const batters = await coach.labels(/^Remove /)
  const moved = batters.at(-2)!.replace(/^Remove /, '')
  await coach.tap(`Remove ${moved}`)
  await coach.tap(`Add ${moved} to Lineup`)
  await coach.tap('Save Rosters')
  await ctx.checkpoint('coach-saved', {
    readBack: async () => {
      await eventually(async () => {
        const after = await order()
        expect(after, 'the coach’s order').not.deep.equals(before)
        expect([...after].sort((a, b) => a - b)).deep.equals(
          [...before].sort((a, b) => a - b)
        )
        expect(await storedPitcher(sw), 'the team still at P').equals(TEAM)
      }, 30000)
    }
  })

  const again = await openSoftballField(sw, 'scorekeeper', 'cVsC')
  await again.boardShown(/ · Pitcher Team/)
  await pitchByHand(
    again,
    'Ball',
    async () => (await board(sw, 'cVsC')).balls === 2
  )
  expect(await storedPitcher(sw), 'the team pitches on').equals(TEAM)
  await again.frame(frameName(ctx, 'self-pitch-after-coach.png'))

  // Emptied by the coach, P is asked for on the scorer's screen.
  const clearing = await openSoftballField(sw, 'coach', 'cVsC')
  await clearing.app.open(`games/${sw.ids.cVsC}/coach/${sw.ids.hostsC}`)
  await clearing.shown('Save Rosters', 60000)
  await clearing.tap('Defense')
  await clearing.tap('Clear P')
  await clearing.shown('Assign P')
  await clearing.tap('Save Rosters')
  await eventually(async () => {
    expect(await storedPitcher(sw), 'nobody at P').equals(null)
  }, 30000)
  const asked = await openSoftballField(sw, 'scorekeeper', 'cVsC')
  await ctx.checkpoint('asked-for-a-pitcher', {
    expect: [{ text: `.*${ASK}.*`, timeout: 30000 }]
  })
  await asked.frame(frameName(ctx, 'self-pitch-cleared.png'))
}

export default defineHarness({
  id: 'scoring/softball-rules/self-pitch',
  title:
    'A team pitches to itself: chosen and scored offline, kept through a coach’s save, and ended by a player',
  kind: 'e2e',
  covers: [
    'src/app/scoring/DefensiveRosterSheet.tsx',
    'src/app/scoring/ScoringScreen.tsx',
    'src/app/scoring/currentSetup.ts',
    'src/app/scoring/RosterEditor.tsx',
    'src/app/scoring/DefensiveField.tsx',
    'src/app/screens/CoachGameScreen.tsx',
    'src/common/scoring/lineup.ts',
    'src/common/scoring/lineupHistory.ts',
    'src/server/events/teamLineups.ts',
    'src/server/routes/lineups.ts',
    'src/server/dev/fixtures/softballGame.ts'
  ],
  stack: 'isolated',
  fixtures: ['softball-game'],
  // It holds the stack's API (api-hang), which every scenario on the stack sees.
  exclusive: true,
  surfaces: {
    // The scoring screen draws in 3D: a GPU on every role, so the Mac's
    // Chrome and physical phones.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    },
    'ios-app': {
      devices: [
        {
          role: 'phone',
          needs: ['ios-phone', 'gpu', 'network-shaping'],
          simulator: 'never'
        }
      ]
    },
    'android-app': {
      devices: [
        {
          role: 'phone',
          needs: ['android-phone', 'gpu', 'network-shaping'],
          simulator: 'never'
        }
      ]
    }
  },
  // A scorekeeper's screen and a coach's side by side: browsers.
  // A link that passes nothing: a phone's alone, a browser's fails at once.
  scenarioOn: {
    'coach-keeps-it': ['web-chromium'],
    'dead-link': ['ios-app', 'android-app']
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 15,
  guards: [],
  // The unreachable server is set by the scenario itself.
  faults: ['hidden-element'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'offline-and-back': offlineAndBack,
    'dead-link': deadLink,
    'coach-keeps-it': coachKeepsIt
  }
})
