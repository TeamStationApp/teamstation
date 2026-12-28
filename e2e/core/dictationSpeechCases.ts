import { createDevelopmentSession } from '../../src/app/scoring/developmentSession'
import { playerRef } from '../../src/app/scoring/scoringSelectors'
import { asRosterEntry, type RosterEntry } from '../../src/common/api'
import type { GameState, Position } from '../../src/common/scoring/state'
import { userIdOfGumbo } from '../../src/common/userId'
import { gameFixture } from '../../src/test/gameFixture'

/**
 * The sentences `npm run test.speech` speaks to a stack, each with the game
 * it is said in and what it must score (`dictationSpeech.ts`,
 * docs/dictation.md). The players are the invented ones of
 * `src/server/dictation/promptCases.models.ts`: the Hawks bat and the Owls
 * are in the field.
 */
export interface SpeechCase {
  id: string
  said: string
  game?: CaseGame
  /** How many times it is spoken, 5 unless said. */
  samples?: number
  /** The share of its samples that must pass, 80 unless said. */
  passPercent?: number
  /**
   * A caught foul whose words give no place and no fielder: no sample may
   * credit an outfielder, whatever its rate.
   */
  unplacedFoul?: boolean
  expected: PlayExpected | RosterExpected
}

export interface CaseGame {
  outs?: number
  /** The runner on each base, by player id. */
  on?: Partial<Record<'first' | 'second' | 'third', number>>
  /** Who sits on each bench, in place of the players with long surnames. */
  bench?: { away: Person[]; home: Person[] }
}

/** Where a runner was: at bat, or on a base. */
export type From = 'batter' | '1B' | '2B' | '3B'

/** What a play must have scored. A field left out is not checked. */
export interface PlayExpected {
  kind: 'play'
  foulCaught?: boolean
  eventTypes?: readonly string[]
  /** The outs the sentence made. */
  outs?: number
  batterOut?: boolean
  /** The batter's putout is one of these fielders'. */
  caughtBy?: readonly Position[]
  /** Credits that must be there: who was put out, what for, and whose. */
  credits?: readonly string[]
  /** Where each runner ended: a base, `home`, or `out 2B`. */
  ends?: Partial<Record<From, string>>
  /** The pitches recorded, by call. */
  calls?: readonly string[]
  /** A question or a refusal, which scores nothing, passes too. */
  mayScoreNothing?: boolean
}

/** What a roster change must have come to. */
export interface RosterExpected {
  kind: 'roster'
  command: 'pinchHitter' | 'placeInLineup'
  /** The place in the order, for `placeInLineup`. */
  slot?: number
  /** Who it must find. Two are players the name said is equally near. */
  players: readonly number[]
  /** How the refusal of a name near two players ends. */
  tieEnds?: string
}

export interface Person {
  id: number
  first: string
  last: string
  jersey: string
  position?: Position
}

const person = (
  id: number,
  first: string,
  last: string,
  jersey: string,
  position?: Position
): Person => ({ id, first, last, jersey, position })

const GLEN = 7
const HARPER = 8
const INDIGO = 9
const ONEIL = 22
const SMITH_JONES = 23
const DE_LA_CRUZ = 24
const BETTS = 25
const BETT = 26
const MILLAR = 27
const MULLER = 28

/** The first nine bat, in this order. */
const HAWKS: readonly Person[] = [
  person(1, 'Alex', 'Lee', '11', '2B'),
  person(2, 'Blake', 'Kim', '61', 'C'),
  person(3, 'Casey', 'Ng', '96', '1B'),
  person(4, 'Matt', 'Brooks', '12'),
  person(5, 'Evan', 'Cole', '32', '3B'),
  person(6, 'Fran', 'Diaz', '46', 'LF'),
  person(GLEN, 'Glen', 'Ibarra', '67', 'CF'),
  person(HARPER, 'Harper', 'Quinn', '62', 'RF'),
  person(INDIGO, 'Indigo', 'Sato', '8', 'SS'),
  person(10, 'Nico', 'Voss', '3', 'P')
]
const OWLS: readonly Person[] = [
  person(11, 'Noa', 'Singh', '10', '1B'),
  person(12, 'Cam', 'Ortiz', '52', 'C'),
  person(13, 'Rio', 'Paz', '28', 'P'),
  person(14, 'Remy', 'Cho', '20', '2B'),
  person(15, 'Sol', 'Park', '90', 'SS'),
  person(16, 'Matt', 'Chen', '50', '3B'),
  person(17, 'Ren', 'Lee', '65', 'LF'),
  person(18, 'Sam', 'Ruiz', '9', 'CF'),
  person(19, 'Will', 'Costa', '2', 'RF'),
  person(20, 'Jared', 'Hale', '56'),
  person(21, 'Morgan', 'Ellis', '19')
]
const LONG_SURNAMES = {
  away: [
    person(ONEIL, 'Kit', "O'Neil", '31'),
    person(SMITH_JONES, 'Ana', 'Smith-Jones', '32'),
    person(DE_LA_CRUZ, 'Leo', 'De La Cruz', '33')
  ],
  home: []
}
const BATTERS = 9

const rosterOf = (people: readonly Person[]): RosterEntry[] =>
  people.map(({ id, first, last, jersey, position }) =>
    asRosterEntry({
      userId: userIdOfGumbo(id),
      gumboId: id,
      shortName: `${first} ${last}`,
      jersey,
      positions: position == null ? [] : [position],
      isPlayer: true,
      role: 'player',
      section: 'player',
      staffRoles: [],
      inheritedFrom: null
    })
  )

/** The game a sentence is said in: the top of the first, the first batter up. */
export function gameOf(setting: CaseGame = {}): GameState {
  const bench = setting.bench ?? LONG_SURNAMES
  const away = [...HAWKS, ...bench.away]
  const home = [...OWLS, ...bench.home]
  const state = createDevelopmentSession(
    { ...gameFixture, awayTeamName: 'Hawks', homeTeamName: 'Owls' },
    rosterOf(away),
    rosterOf(home)
  )
  for (const { id, first, last } of [...away, ...home])
    Object.assign(state.gameData.players[id], {
      firstName: first,
      lastName: last
    })
  const { linescore, boxscore } = state.liveData
  for (const side of ['away', 'home'] as const)
    boxscore.teams[side].battingOrder.length = BATTERS
  linescore.outs = setting.outs ?? 0
  for (const base of ['first', 'second', 'third'] as const) {
    const id = setting.on?.[base]
    if (id != null) linescore.offense[base] = playerRef(state, id)
  }
  return state
}

const ON_FIRST: CaseGame = { on: { first: INDIGO } }
const ON_SECOND: CaseGame = { on: { second: HARPER } }
const ON_THIRD: CaseGame = { on: { third: GLEN } }

const CORNERS: readonly Position[] = ['1B', '3B']
const NOT_OUTFIELD: readonly Position[] = ['P', 'C', '1B', '2B', '3B', 'SS']

const foulCaughtBy = (
  caughtBy: readonly Position[],
  outs = 1
): PlayExpected => ({
  kind: 'play',
  foulCaught: true,
  batterOut: true,
  outs,
  caughtBy
})
/** A pitch fouled off, then a fair out, or nothing scored. */
const FAIR_OUT: PlayExpected = {
  kind: 'play',
  foulCaught: false,
  batterOut: true,
  outs: 1,
  mayScoreNothing: true
}
const BATTER_STAYS: PlayExpected = {
  kind: 'play',
  foulCaught: false,
  batterOut: false,
  mayScoreNothing: true
}

/** A caught foul of no place and no fielder, with a runner on first. */
const unplaced = (id: string, said: string): SpeechCase => ({
  id,
  said,
  game: ON_FIRST,
  unplacedFoul: true,
  expected: foulCaughtBy(CORNERS)
})

/** How the words may give a foul's catch, and what else they may mean. */
const CAUGHT_FOULS: readonly SpeechCase[] = [
  ...[
    'Fouls out to end the inning.',
    'Foul popout to end the inning.',
    'Pops out foul to end the inning.'
  ].map((said, at) => ({
    ...unplaced(`foul-end-inning-${at + 1}`, said),
    game: { ...ON_FIRST, outs: 2 }
  })),
  {
    id: 'foul-remy-grabs',
    said: 'Foul popout, Remy grabs it.',
    game: ON_FIRST,
    expected: foulCaughtBy(['2B'])
  },
  {
    id: 'foul-remy-hauls',
    said: 'Foul pop up, Remy hauls it in.',
    game: ON_FIRST,
    expected: foulCaughtBy(['2B'])
  },
  {
    id: 'foul-short-grabs',
    said: 'Foul popout, short grabs it.',
    game: ON_FIRST,
    expected: foulCaughtBy(['SS'])
  },
  {
    id: 'two-fouls-pops-out',
    said: 'Two fouls and he pops out.',
    game: ON_FIRST,
    expected: FAIR_OUT
  },
  {
    id: 'foul-ball-pops-out',
    said: 'Foul ball, he pops out.',
    game: ON_FIRST,
    expected: FAIR_OUT
  },
  {
    id: 'caught-leaning',
    said: 'Foul ball, runner caught leaning off first.',
    game: ON_FIRST,
    expected: BATTER_STAYS
  },
  {
    id: 'caught-between',
    said: 'Foul ball, the runner is caught between first and second.',
    game: ON_FIRST,
    expected: BATTER_STAYS
  },
  {
    id: 'catcher-throws',
    said: 'Foul popout, the catcher throws to second and the runner is out.',
    game: ON_FIRST,
    unplacedFoul: true,
    expected: {
      ...foulCaughtBy(NOT_OUTFIELD, 2),
      ends: { '1B': 'out 2B' }
    }
  },
  unplaced('fastball-over-plate', 'Fastball over the plate, he fouls out.'),
  unplaced('foul-pop-caught', 'Foul pop. Caught.'),
  unplaced('caught-by-surprise', 'Foul pop caught by surprise.'),
  unplaced(
    'nobody-look-easy',
    'Foul popout, nobody makes the catch look easy.'
  ),
  unplaced('off-end-of-bat', 'Foul pop off the end of the bat, caught.'),
  unplaced('right-hander', 'The right-hander gets a foul popout.')
]

/** Plays whose fielder the words give: ten samples each, nine to pass. */
const CREDITS: readonly SpeechCase[] = [
  {
    id: 'fouled-off-pops-second',
    said: 'Fouled off two pitches, then pops up to second.',
    expected: {
      kind: 'play' as const,
      foulCaught: false,
      batterOut: true,
      outs: 1,
      caughtBy: ['2B' as const]
    }
  },
  {
    id: 'pop-third-tag-second',
    said: 'Pop up to third. The runner tags and is thrown out at second.',
    game: ON_FIRST,
    expected: {
      kind: 'play' as const,
      outs: 2,
      caughtBy: ['3B' as const],
      credits: ['1B assist 3B', '1B putout 2B'],
      ends: { '1B': 'out 2B' }
    }
  },
  {
    id: 'fly-left-center',
    said: 'Fly out to left center.',
    expected: {
      kind: 'play' as const,
      foulCaught: false,
      batterOut: true,
      outs: 1,
      caughtBy: ['CF' as const]
    }
  }
].map(one => ({ ...one, samples: 10, passPercent: 90 }))

/** Sentences that score right already, and must still. */
const REGRESSIONS: readonly SpeechCase[] = [
  {
    id: 'pops-up-second',
    said: 'Pops up to second.',
    expected: {
      kind: 'play',
      foulCaught: false,
      batterOut: true,
      outs: 1,
      caughtBy: ['2B']
    }
  },
  {
    id: 'foul-first-baseman',
    said: 'Foul ball caught by the first baseman.',
    expected: foulCaughtBy(['1B'])
  },
  {
    id: 'foul-ball-caught',
    said: 'Foul ball caught.',
    unplacedFoul: true,
    expected: foulCaughtBy(NOT_OUTFIELD)
  },
  {
    id: 'foul-caught-by-remy',
    said: 'Foul pop caught by Remy.',
    expected: foulCaughtBy(['2B'])
  },
  {
    id: 'foul-behind-plate',
    said: 'Foul popup behind the plate, caught.',
    expected: foulCaughtBy(['C'])
  },
  {
    id: 'foul-then-pops-out',
    said: 'Foul ball, then he pops out.',
    expected: FAIR_OUT
  },
  {
    id: 'foul-tip',
    said: 'Foul tip.',
    expected: {
      kind: 'play',
      foulCaught: false,
      batterOut: false,
      outs: 0,
      // The prompt scores a foul tip as a foul ball.
      calls: ['F']
    }
  },
  {
    id: 'foul-runner-tags-third',
    said: 'The runner on second tags up to third on the foul pop out.',
    game: ON_SECOND,
    unplacedFoul: true,
    expected: { ...foulCaughtBy(NOT_OUTFIELD), ends: { '2B': '3B' } }
  },
  {
    id: 'fly-left-out-second',
    said: 'Pop fly to left. The runner tags and is thrown out at second.',
    game: ON_FIRST,
    expected: {
      kind: 'play',
      foulCaught: false,
      outs: 2,
      caughtBy: ['LF'],
      credits: ['1B assist LF'],
      ends: { '1B': 'out 2B' }
    }
  },
  {
    id: 'fly-left-scores',
    said: 'Fly ball caught by the left fielder. The runner at third tags up and scores.',
    game: ON_THIRD,
    expected: {
      kind: 'play',
      foulCaught: false,
      eventTypes: ['sac_fly'],
      outs: 1,
      caughtBy: ['LF'],
      ends: { '3B': 'home' }
    }
  },
  {
    id: 'fly-center-out-home',
    said: 'Pop fly to center field. The man at third tags up but gets thrown out at home.',
    game: ON_THIRD,
    expected: {
      kind: 'play',
      foulCaught: false,
      outs: 2,
      caughtBy: ['CF'],
      credits: ['3B assist CF'],
      ends: { '3B': 'out home' }
    }
  },
  {
    id: 'single-left-center',
    said: 'Single to left center.',
    expected: {
      kind: 'play',
      eventTypes: ['single'],
      outs: 0,
      batterOut: false,
      ends: { batter: '1B' }
    }
  }
]

/** Surnames, misheard or of several words, found or refused. */
const ROSTER: readonly SpeechCase[] = [
  {
    id: 'near-oneil',
    said: "O'Neil pinch hits.",
    expected: { kind: 'roster', command: 'pinchHitter', players: [ONEIL] }
  },
  {
    id: 'named-smith-jones',
    said: 'Smith-Jones pinch hits.',
    expected: {
      kind: 'roster',
      command: 'pinchHitter',
      players: [SMITH_JONES]
    }
  },
  {
    id: 'named-de-la-cruz',
    said: 'De La Cruz pinch hits.',
    expected: { kind: 'roster', command: 'pinchHitter', players: [DE_LA_CRUZ] }
  },
  {
    id: 'near-tie-team',
    said: 'Put number seven Miller third in the order.',
    game: {
      bench: {
        away: [person(MILLAR, 'Ari', 'Millar', '7')],
        home: [person(MULLER, 'Cal', 'Muller', '7')]
      }
    },
    expected: {
      kind: 'roster',
      command: 'placeInLineup',
      slot: 3,
      players: [MILLAR, MULLER],
      tieEnds: 'say the team'
    }
  },
  {
    id: 'near-tie-name',
    said: 'Bets pinch hits.',
    game: {
      bench: {
        away: [
          person(BETTS, 'Ari', 'Betts', ''),
          person(BETT, 'Lou', 'Bett', '')
        ],
        home: []
      }
    },
    expected: {
      kind: 'roster',
      command: 'pinchHitter',
      players: [BETTS, BETT],
      tieEnds: 'say the full name'
    }
  }
]

export const SPEECH_CASES: readonly SpeechCase[] = [
  ...CAUGHT_FOULS,
  ...CREDITS,
  ...REGRESSIONS,
  ...ROSTER
]
