import type { GumboPlay } from '../common/gumboPlay'

/**
 * Made-up games, written as their plate appearances. The visitors bat first,
 * 1 to 9 in turn, against pitcher 11 unless a line names another; the home
 * side is 11 to 19 against pitcher 1.
 */

export type EventType = GumboPlay['result']['eventType']
/** Who moved, from and to where, and the event it was on when not the last. */
export type Move = [
  runner: number,
  from: '1B' | '2B' | '3B' | null,
  to: '1B' | '2B' | '3B' | 'score' | 'out',
  at?: number
]
export interface Pa {
  type: EventType
  batter?: number
  pitcher?: number
  /**
   * The pitch codes in order, one a letter or listed; `|` is where `pitcher`
   * came in. Null when no pitch was recorded.
   */
  pitches: string | string[] | null
  /** The strikes each pitch left, where the record has them. */
  strikes?: number[]
  hit?: Record<string, unknown>
  /** Where the batter went, when his result does not say; null for no entry. */
  to?: Move[2] | null
  moves?: Move[]
}

const REACHES: Partial<Record<EventType, Move[2]>> = {
  single: '1B',
  double: '2B',
  triple: '3B',
  home_run: 'score',
  walk: '1B',
  intent_walk: '1B',
  hit_by_pitch: '1B',
  catcher_interf: '1B',
  field_error: '1B',
  fielders_choice: '1B'
}

/**
 * The plays of a game's half-innings in order, from the top of the first.
 * `idOf` gives each number its player, where they are a database's.
 */
export function game(
  halves: Pa[][],
  firstAtBat = 0,
  idOf: (player: number) => number = player => player
): GumboPlay[] {
  let atBatIndex = firstAtBat
  const next = [1, 11]
  return halves.flatMap((half, at) => {
    const side = at % 2
    const first = [1, 11][side]
    let outs = 0
    return half.map(pa => {
      const batter = pa.batter ?? next[side]
      if (pa.batter == null)
        next[side] = next[side] === first + 8 ? first : next[side] + 1
      const pitcher = pa.pitcher ?? [11, 1][side]
      const own = pa.to === undefined ? (REACHES[pa.type] ?? 'out') : pa.to
      const moves: Move[] = [
        ...(own == null ? [] : [[batter, null, own] satisfies Move]),
        ...(pa.moves ?? [])
      ]
      outs += moves.filter(([, , to]) => to === 'out').length
      const codes = pa.pitches == null ? null : Array.from(pa.pitches)
      const playEvents = codes?.map((code, index) =>
        code === '|'
          ? {
              index,
              isPitch: false,
              details: { eventType: 'pitching_substitution' },
              player: { id: idOf(pitcher) }
            }
          : {
              index,
              isPitch: true,
              details: { call: { code } },
              ...(pa.strikes == null
                ? {}
                : { count: { strikes: pa.strikes[index] } }),
              ...(index === codes.length - 1 ? { hitData: pa.hit } : {})
            }
      )
      const last = Math.max(0, (codes?.length ?? 0) - 1)
      return {
        about: {
          atBatIndex: atBatIndex++,
          inning: 1 + Math.floor(at / 2),
          halfInning: side === 0 ? 'top' : 'bottom'
        },
        result: { eventType: pa.type },
        count: { outs },
        matchup: {
          batter: { id: idOf(batter) },
          pitcher: { id: idOf(pitcher) }
        },
        ...(playEvents == null ? {} : { playEvents }),
        runners: moves.map(([id, start, to, playIndex]) => ({
          movement: {
            start,
            end: to === 'out' ? null : to,
            isOut: to === 'out'
          },
          details: {
            runner: { id: idOf(id) },
            eventType: pa.type,
            playIndex: playIndex ?? last,
            ...(to === 'score'
              ? {
                  responsiblePitcher: { id: idOf(pitcher) },
                  earned: true,
                  rbi: true
                }
              : {})
          }
        }))
      } satisfies GumboPlay
    })
  })
}

const GROUND = { trajectory: 'ground_ball', location: '6' }
const LINE = { trajectory: 'line_drive', location: '8' }
const FLY = { trajectory: 'fly_ball', location: '8' }
const BUNT = { trajectory: 'bunt_grounder', location: '1' }
const strikeout: Pa = { type: 'strikeout', pitches: 'CCS' }
const walk: Pa = { type: 'walk', pitches: 'BBBB' }
const flyOut: Pa = { type: 'field_out', pitches: 'X', hit: FLY }
const groundOut: Pa = { ...flyOut, hit: GROUND }
const threeStrikeouts = [strikeout, strikeout, strikeout]

/**
 * A game in which every advanced stat happens, all of them to the visitors'
 * batters and against pitcher 11. He throws 56 pitches, the last two to
 * batter 9, and pitcher 12 gets the last out on one.
 */
export const FULL_GAME: Pa[][] = [
  [strikeout, flyOut, groundOut],
  threeStrikeouts,
  [
    walk,
    { type: 'double', pitches: 'D', hit: LINE, moves: [[4, '1B', '3B']] },
    {
      type: 'single',
      pitches: 'E',
      hit: GROUND,
      moves: [
        [4, '3B', 'score'],
        [5, '2B', 'score']
      ]
    },
    {
      type: 'grounded_into_double_play',
      pitches: 'X',
      hit: GROUND,
      moves: [[6, '1B', 'out']]
    },
    { type: 'home_run', pitches: 'E', hit: LINE },
    { ...flyOut, pitches: 'BBBCCX' }
  ],
  threeStrikeouts,
  [
    { type: 'single', pitches: 'CCFFD', hit: GROUND },
    { type: 'walk', pitches: 'CBBBB', moves: [[1, '1B', '2B']] },
    {
      type: 'grounded_into_triple_play',
      pitches: 'X',
      hit: GROUND,
      moves: [
        [1, '2B', 'out'],
        [2, '1B', 'out']
      ]
    }
  ],
  threeStrikeouts,
  [
    walk,
    { type: 'double', pitches: 'D', hit: LINE, moves: [[4, '1B', '3B']] },
    walk,
    {
      type: 'sac_bunt',
      pitches: 'E',
      hit: BUNT,
      moves: [
        [4, '3B', 'score'],
        [5, '2B', '3B'],
        [6, '1B', '2B']
      ]
    },
    { type: 'sac_fly', pitches: 'E', hit: FLY, moves: [[5, '3B', 'score']] },
    { ...strikeout, pitches: 'CSC' }
  ],
  threeStrikeouts,
  [
    { type: 'double', pitches: 'D', hit: LINE },
    { type: 'hit_by_pitch', pitches: 'H' },
    {
      type: 'field_error',
      pitches: 'D',
      hit: GROUND,
      moves: [
        [1, '2B', '3B'],
        [2, '1B', '2B']
      ]
    },
    {
      type: 'triple',
      pitches: 'E',
      hit: FLY,
      moves: [
        [1, '3B', 'score'],
        [2, '2B', 'score'],
        [3, '1B', 'score']
      ]
    },
    { type: 'double', pitches: 'E', hit: LINE, moves: [[4, '3B', 'score']] },
    { type: 'home_run', pitches: 'E', hit: FLY, moves: [[5, '2B', 'score']] },
    { type: 'catcher_interf', pitches: 'B' },
    strikeout,
    { ...flyOut, pitches: 'BX' },
    { ...groundOut, pitcher: 12 }
  ],
  threeStrikeouts
]
/** One whose pitches nobody recorded: batter 1 walks, and the rest fly out. */
export const BARE_GAME: Pa[][] = [
  [
    { ...walk, pitches: null },
    ...[1, 2, 3].map(() => ({ ...flyOut, pitches: null }))
  ],
  [1, 2, 3].map(() => ({ ...flyOut, pitches: null }))
]
