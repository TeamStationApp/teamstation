import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { GumboPlay } from '../common/gumboPlay'

/**
 * Every stored game the repository's tests keep, and variants of each, for
 * tests of what has to hold of any game's figures.
 */

type Doc = Record<string, unknown>
type Play = GumboPlay & {
  playEvents?: Doc[]
  runners?: Array<{ movement?: Doc; details?: Doc }>
}
export interface NamedGame {
  name: string
  plays: Play[]
}

/** Comes in where a variant changes the pitcher; none of the games has him. */
export const RELIEVER = 900001
/** Stands on second as each play of `alwaysOnSecond` begins. */
const RUNNER = 900002

const read = (path: string): unknown =>
  JSON.parse(readFileSync(join(__dirname, '../..', path), 'utf8'))

/** Without the score the runs have to come to, which a variant changes. */
const unscored = (plays: Play[]): Play[] => {
  const last = plays[plays.length - 1]
  const { eventType, description } = last.result
  return [
    ...plays.slice(0, -1),
    { ...last, result: { eventType, description } }
  ]
}

/** Each game as it is stored; an import of results alone with pitches too. */
export function fixtureGames(): NamedGame[] {
  const stored = (path: string): Play[] =>
    (read(path) as { stored: { plays: Play[] } }).stored.plays
  const imported = [
    'imported1',
    'imported2',
    'imported3',
    'scorebookGame'
  ].flatMap(name => {
    const { plays } = read(`src/server/stats/fixtures/${name}.json`) as {
      plays: Play[]
    }
    return [
      { name, plays },
      {
        name: `${name} with pitches`,
        plays: plays.map(play => ({
          ...play,
          playEvents: ['B', 'S', 'X'].map((code, index) => ({
            index,
            isPitch: true,
            details: { call: { code } }
          }))
        }))
      }
    ]
  })
  const choices = read(
    'src/common/scoring/fixtures/thirdOutChoice.games.json'
  ) as { games: Array<{ stored: { plays: Play[] } }> }
  const feed = read('src/common/gumbo/reference/feed776258.json') as {
    liveData: { plays: { allPlays: Play[] } }
  }
  const scoring = 'src/common/scoring/fixtures'
  return [
    ...imported,
    {
      name: 'endHalfSteals',
      plays: stored(`${scoring}/endHalfSteals.game.json`)
    },
    { name: 'legacyThrowOut', plays: stored(`${scoring}/legacyThrowOut.json`) },
    ...choices.games.map((each, at) => ({
      name: `thirdOutChoice ${at}`,
      plays: each.stored.plays
    })),
    ...[
      `${scoring}/imported/inventedGame.json`,
      'src/test/fixtures/legacyCrossingRunners.json',
      'src/test/fixtures/legacyDroppedThirdStrike.json'
    ].map(path => ({ name: path, plays: read(path) as Play[] })),
    { name: 'feed776258', plays: feed.liveData.plays.allPlays }
  ].map(({ name, plays }) => ({ name, plays: unscored(plays) }))
}

/** The same game with a runner put on second before every play. */
export function alwaysOnSecond(plays: Play[]): Play[] {
  return plays.map(play => ({
    ...play,
    runners: [
      {
        movement: { start: null, end: '2B', isOut: false },
        details: {
          runner: { id: RUNNER },
          eventType: 'runner_placed',
          playIndex: 0
        }
      },
      ...(play.runners ?? [])
    ]
  }))
}

const pitchesIn = (play: Play): number[] =>
  (play.playEvents ?? []).flatMap((event, at) =>
    event.isPitch === true ? [at] : []
  )

/** The play with the pitcher changed before its middle pitch. */
function relieved(play: Play): Play {
  const pitches = pitchesIn(play)
  const at = pitches[Math.floor(pitches.length / 2)] ?? 0
  const old = play.matchup?.pitcher
  const events = play.playEvents ?? []
  const moved = (index: unknown): unknown =>
    typeof index === 'number' && index >= at ? index + 1 : index
  const named = (event: Doc): Doc => ({
    ...event,
    index: moved(event.index),
    ...(event.isPitch === true && event.player != null
      ? { player: { id: RELIEVER } }
      : {})
  })
  return {
    ...play,
    matchup: { ...play.matchup, pitcher: { id: RELIEVER } },
    ...(play.playEvents == null
      ? {}
      : {
          playEvents: [
            ...events.slice(0, at),
            {
              index: at,
              isPitch: false,
              details: { eventType: 'pitching_substitution' },
              player: { id: RELIEVER },
              replacedPlayer: old
            },
            ...events.slice(at).map(named)
          ]
        }),
    runners: (play.runners ?? []).map(({ movement, details }) => ({
      movement,
      details: {
        ...details,
        playIndex: moved(details?.playIndex),
        pitcher: undefined,
        // A walk he takes over stays the other man's.
        responsiblePitcher: old
      }
    })) as Play['runners']
  }
}

/** The game with one play changed at a time, each of those at `changed`. */
export function* variantsOf(
  plays: Play[],
  changed: ReadonlySet<number>
): Generator<NamedGame> {
  const last = plays.length - 1
  if (last > 0) yield { name: 'begun late', plays: plays.slice(1) }
  for (const [at, play] of plays.entries()) {
    if (!changed.has(at)) continue
    const as = (name: string, other: Play, rest = plays): NamedGame => ({
      name: `play ${at} ${name}`,
      plays: [...rest.slice(0, at), other, ...rest.slice(at + 1)]
    })
    const { playEvents, ...noList } = play
    const uncharged: Play['result'] = {
      eventType: 'game_advisory',
      description: ''
    }
    yield as('without its list', noList)
    yield as('with an empty list', { ...play, playEvents: [] })
    yield as('not charged', { ...play, result: uncharged })
    yield as('not charged, without its list', { ...noList, result: uncharged })

    // The reliever finishes it, and the half.
    const { inning, halfInning } = play.about
    const relief = relieved(play)
    const rest = plays.map((each, index) =>
      index > at &&
      each.about.inning === inning &&
      each.about.halfInning === halfInning
        ? {
            ...each,
            matchup: { ...each.matchup, pitcher: { id: RELIEVER } },
            ...(each.playEvents == null
              ? {}
              : {
                  playEvents: each.playEvents.map(event =>
                    event.isPitch === true && event.player != null
                      ? { ...event, player: { id: RELIEVER } }
                      : event
                  )
                })
          }
        : each
    )
    yield as('relieved', relief, rest)
    yield as(
      'relieved, with an empty list',
      { ...relief, playEvents: [] },
      rest
    )
    const { playEvents: _, ...bareRelief } = relief
    yield as('relieved, without its list', bareRelief, rest)

    // He took over before it, and nothing says so but the plays' pitcher.
    yield {
      name: `play ${at} taken over with no change recorded`,
      plays: plays.map((each, index) =>
        index >= at &&
        each.about.inning === inning &&
        each.about.halfInning === halfInning
          ? {
              ...each,
              matchup: { ...each.matchup, pitcher: { id: RELIEVER } },
              ...(each.playEvents == null
                ? {}
                : {
                    playEvents: each.playEvents.map(event =>
                      event.isPitch === true
                        ? { ...event, player: undefined }
                        : event
                    )
                  }),
              runners: (each.runners ?? []).map(({ movement, details }) => ({
                movement,
                details: { ...details, pitcher: undefined }
              })) as Play['runners']
            }
          : each
      )
    }

    // The game stops in the middle of it.
    const before = plays[at - 1]
    const sameHalf =
      before?.about.inning === inning && before.about.halfInning === halfInning
    const outs = sameHalf ? before.count?.outs : 0
    const half = pitchesIn(play)[Math.ceil(pitchesIn(play).length / 2)] ?? 0
    for (const eventType of ['game_advisory', 'ts_at_bat_ended'] as const)
      for (const [name, events] of [
        ['', playEvents?.slice(0, half)],
        [', without its list', undefined]
      ] as const)
        yield {
          name: `stopped in play ${at} by ${eventType}${name}`,
          plays: [
            ...plays.slice(0, at),
            {
              ...noList,
              ...(events == null ? {} : { playEvents: events }),
              result: { eventType, description: '' },
              count: { ...play.count, outs },
              runners: []
            }
          ]
        }
  }
}

/** Everyone the plays name, as users with an account. */
export function playersOf(plays: Play[]): Set<number> {
  const ids = new Set([RELIEVER, RUNNER])
  const add = (person: unknown): void => {
    const id = (person as Doc | null | undefined)?.id
    if (typeof id === 'number') ids.add(id)
  }
  for (const play of plays) {
    add(play.matchup?.batter)
    add(play.matchup?.pitcher)
    for (const event of play.playEvents ?? []) {
      add(event.player)
      add(event.replacedPlayer)
    }
    for (const { details } of play.runners ?? []) {
      add(details?.runner)
      add(details?.pitcher)
      add(details?.responsiblePitcher)
    }
  }
  return ids
}
