import React from 'react'
import { AppRegistry } from 'react-native'

import { ModalPresenceProvider } from '../../src/app/components/modalPresence'
import { PlayerScreen } from '../../src/app/screens/PlayerScreen'
import { ThemeProvider } from '../../src/app/theme/ThemeContext'
import {
  asBattingRow,
  asPitchingRow,
  asPlayerDetail,
  type BattingRow,
  type PlayerStats,
  type TeamStationClient
} from '../../src/common/api'
import { rulesForGame } from '../../src/common/gameRules/forGame'
import { BASEBALL_STAT_FLAGS, statFlagsOf } from '../../src/common/statFlags'
import { userIdOfGumbo } from '../../src/common/userId'
import { ipride } from '../../src/test/softballRules'

/**
 * The page `playerStats.ts` checks: the Stats tab of an invented player with
 * a baseball division and a softball one, whose career spans both. The page
 * holds each answer after the first until `answer` is called, so a filter
 * change is judged apart from the sheet that asked for it.
 */
declare global {
  interface Window {
    stats: {
      /** Whether a filter's figures are being waited for. */
      waiting: () => boolean
      /** Answers them. */
      answer: () => void
    }
  }
}

const userId = userIdOfGumbo(7)
const BASEBALL = 'div_baseball'
const SOFTBALL = 'div_softball'

const batting = (ab: number, h: number): BattingRow =>
  asBattingRow({
    userId,
    teamId: null,
    pa: ab + 1,
    ab,
    h,
    singles: h,
    doubles: 0,
    triples: 0,
    hr: 0,
    bb: 1,
    k: 1,
    hbp: 0,
    rbi: 1,
    rates: { avg: h / ab }
  })
const pitching = asPitchingRow({
  userId,
  teamId: null,
  ip: '3.0',
  outs: 9,
  bf: 11,
  h: 2,
  hr: 0,
  hbp: 0,
  r: 1,
  bb: 1,
  k: 4,
  rates: { baa: 0.2 }
})

const softball = rulesForGame({
  homeRules: ipride({ homeRunLimit: 1 }),
  awayRules: ipride({ homeRunLimit: 1 })
})
const SOFTBALL_FLAGS = statFlagsOf(softball.rules, softball.homeRunLimit)
/** Either game's columns. */
const BOTH = {
  ...BASEBALL_STAT_FLAGS,
  illegalPitch: true,
  homeRunLimit: true,
  mba: true
}

/** The figures of a career, or of one division. */
function statsOf(divisionId: string | null): PlayerStats {
  return {
    userId,
    filter: { divisionId, teamId: null, year: null },
    games: divisionId == null ? 6 : 3,
    batting: divisionId == null ? batting(18, 7) : batting(9, 4),
    // They pitched in the baseball division alone.
    pitching: divisionId === SOFTBALL ? null : pitching,
    options: {
      divisions: [
        { divisionId: BASEBALL, name: 'Harbor Baseball', year: 2027 },
        { divisionId: SOFTBALL, name: 'Lakeside Softball', year: 2027 }
      ],
      teams: [{ teamId: 'tem_herons', name: 'Herons' }],
      years: [2027]
    },
    statFlags:
      divisionId == null
        ? BOTH
        : divisionId === SOFTBALL
          ? SOFTBALL_FLAGS
          : BASEBALL_STAT_FLAGS,
    ...(divisionId === BASEBALL
      ? {}
      : {
          byOpponentDivision: ['Lakeside A', 'Lakeside C'].map((name, i) => ({
            divisionId: `div_opponent${i}`,
            divisionName: name,
            startAt: `2027-04-0${i + 1}T18:00:00.000Z`,
            ab: 4,
            h: 2,
            roe: i,
            mba: 0.5 + i / 4
          }))
        })
  }
}

let held: (() => void) | undefined
let asked = 0
window.stats = {
  waiting: () => held !== undefined,
  answer: () => {
    held?.()
    held = undefined
  }
}

const client = {
  guardians: async () => [],
  player: async () =>
    asPlayerDetail({
      userId,
      name: 'Jordan P',
      bats: 'right',
      throws: 'right',
      teams: [],
      guardianInviteAs: null
    }),
  playerHighlights: async () => ({
    highlights: [],
    nextBefore: null,
    withoutVideo: 0
  }),
  playerStats: async (
    unused: string,
    filter: { divisionId?: string | null }
  ) => {
    if (asked++ > 0)
      await new Promise<void>(resolve => {
        held = resolve
      })
    return statsOf(filter.divisionId ?? null)
  }
} as unknown as TeamStationClient

function Page(): React.ReactElement {
  return (
    <ThemeProvider>
      <ModalPresenceProvider>
        <PlayerScreen
          client={client}
          userId={userId}
          initialTab="stats"
          initialFilter={{}}
        />
      </ModalPresenceProvider>
    </ThemeProvider>
  )
}
AppRegistry.registerComponent('App', () => Page)
AppRegistry.runApplication('App', {
  // On the web the root is the element itself, which the types don't say.
  rootTag: document.getElementById('root')
} as unknown as Parameters<typeof AppRegistry.runApplication>[1])
