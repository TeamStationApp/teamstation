import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  BASEBALL_GAME_RULES,
  type GameRulesForGame
} from '../../common/gameRules/forGame'
import type { GumboPlay } from '../../common/gumboPlay'
import { formatName } from '../../common/names'
import type { PlayerNamePrivacy } from '../../common/playerNamePrivacy'
import type { ReplayBoxScore } from '../../common/replay/replayBoxScore'
import type { ScoringAction } from '../../common/scoring/actions'
import { withReaderNames } from '../../common/scoring/readerNames'
import type { StoredGame } from '../../common/scoring/session'
import { withNames, withoutNames } from '../../common/scoring/storedNames'
import { deepFreeze } from '../../test/deepFreeze'
import {
  type Account,
  account,
  NAME_KINDS,
  withVersion1Record
} from '../../test/readerNameFixtures'
import {
  asImported,
  correctedGame,
  finalGame,
  importedThenScoredGame,
  inProgressGame,
  rallyGame,
  REPLAY_GAME_ID,
  REPLAY_TEAMS,
  replayActions,
  scored,
  shortFielderGame,
  TEN_FIELDER_RULES
} from '../../test/replayGameFixture'
import { historicalStatistics } from './historicalStatistics'
import { projectScoringGame, scoringIdsIn } from './projection'
import {
  type Boxes,
  nameReachOf,
  namesToWrite,
  readerBoxes
} from './readerBoxes'

type Names = Record<string, string>
interface Setup {
  players: Record<string, Record<string, unknown>>
}
interface GameRecord {
  version: number
  setupBefore: Setup
  actions: Array<Record<string, unknown> & { setup?: Setup }>
}

const FORMATS: PlayerNamePrivacy[] = [
  'firstLastInitial',
  'initialLast',
  'initials',
  'full'
]

const recordIn = (play: unknown): GameRecord | undefined =>
  (play as { teamStation?: GameRecord } | null)?.teamStation
const setupsOf = (record: GameRecord): Setup[] => [
  record.setupBefore,
  ...record.actions.flatMap(action =>
    action.setup == null ? [] : [action.setup]
  )
]
const idsIn = (game: StoredGame): number[] => [...new Set(scoringIdsIn(game))]

const foldOf =
  (source: StoredGame, rules: GameRulesForGame = BASEBALL_GAME_RULES) =>
  (names?: Names): Boxes =>
    historicalStatistics(
      {
        id: REPLAY_GAME_ID,
        homeTeamId: REPLAY_TEAMS.home.id,
        awayTeamId: REPLAY_TEAMS.away.id,
        homeTeamName: REPLAY_TEAMS.home.name,
        awayTeamName: REPLAY_TEAMS.away.name,
        rules
      },
      withReaderNames(source, names)
    )

/** `game` as the server names it for the public from these accounts. */
function named(
  game: StoredGame,
  accounts: ReadonlyMap<number, Account>,
  formatOf: (id: number) => PlayerNamePrivacy,
  withdrawn: ReadonlySet<number> = new Set()
): StoredGame {
  const nameOf = (id: number): string | undefined => {
    if (withdrawn.has(id)) return 'Harbor Hawks Player 1'
    const held = accounts.get(id)
    return held == null ? undefined : formatName({ id, ...held }, formatOf(id))
  }
  const one = <T extends GumboPlay | StoredGame['currentPlay']>(play: T): T => {
    if (play == null) return play
    const out = structuredClone(withNames(withoutNames(play), nameOf)) as T
    const record = recordIn(out)
    if (record == null || record.version === 1) return out
    for (const setup of setupsOf(record))
      for (const player of Object.values(setup.players)) {
        delete player.firstName
        delete player.lastName
        delete player.nameFormat
        const id = player.id as number
        const format = withdrawn.has(id) ? undefined : formatOf(id)
        if (format != null && format !== 'firstLastInitial')
          player.nameFormat = format
      }
    return out
  }
  return { plays: game.plays.map(one), currentPlay: one(game.currentPlay) }
}

/** `game` with the records `pick` picks as version 1 kept them. */
function asVersion1(
  game: StoredGame,
  pick: (index: number) => boolean,
  refused: boolean
): StoredGame {
  const one = <T>(play: T, index: number): T =>
    pick(index) ? withVersion1Record(play, REPLAY_TEAMS, refused) : play
  return {
    plays: game.plays.map(one),
    currentPlay: one(game.currentPlay, -1)
  }
}

/** The game with one player of it read as another, who then played his part. */
function merged(game: StoredGame): StoredGame {
  const ids = idsIn(game)
  for (const from of ids)
    for (const into of [...ids].reverse()) {
      if (from === into) continue
      try {
        const next = projectScoringGame(game, id => (id === from ? into : id))
        foldOf(next)()
        // And one read as an account the game never held.
        return projectScoringGame(next, id => (id === ids[5] ? 880005 : id))
      } catch {
        // Opponents, or both on the field at once.
      }
    }
  throw new Error('No two players of the game can be one')
}

const guestAdded = async (): Promise<StoredGame> => {
  const actions = replayActions()
  const add: ScoringAction = {
    type: 'lineup',
    kind: 'addPlayer',
    side: 'away',
    player: 99001,
    name: 'Babe Ruth',
    jersey: '99'
  }
  actions.splice(6, 0, add)
  return await scored(actions)
}

const everyPlay = (): boolean => true
const GAMES: Array<
  [string, () => Promise<StoredGame>, GameRulesForGame | undefined]
> = [
  ['finished', finalGame, undefined],
  ['in progress', inProgressGame, undefined],
  ['corrected', correctedGame, undefined],
  ['a rally', rallyGame, undefined],
  [
    'imported whole',
    async () => ({
      plays: (await finalGame()).plays.map(asImported),
      currentPlay: null
    }),
    undefined
  ],
  ['imported then scored', importedThenScoredGame, undefined],
  ['ten fielders', shortFielderGame, TEN_FIELDER_RULES],
  ['a guest added mid-game', guestAdded, undefined],
  ['merged accounts', async () => merged(await finalGame()), undefined],
  [
    'merged accounts, imported then scored',
    async () => merged(await importedThenScoredGame()),
    undefined
  ],
  [
    'version 1 records, upgraded',
    async () => asVersion1(await finalGame(), everyPlay, false),
    undefined
  ],
  [
    'version 1 records, some of them refused',
    async () => asVersion1(await finalGame(), index => index % 2 === 1, true),
    undefined
  ],
  [
    'version 1 records, all refused',
    async () => asVersion1(await inProgressGame(), everyPlay, true),
    undefined
  ]
]

/** The public boxes with `names` on them. */
function answered(source: StoredGame, names: Names): Boxes {
  const fold = foldOf(source)
  const boxes = fold()
  const reach = nameReachOf(source, boxes, fold)
  const written = namesToWrite(reach, names)
  if (written == null) throw new Error('Two labels')
  return readerBoxes(boxes, reach, written)
}

const rowsOf = (
  box: ReplayBoxScore | null
): Array<{ id: number; name: string }> =>
  box == null
    ? []
    : [box.away, box.home].flatMap(side => [...side.batting, ...side.pitching])

describe('a reader’s names on the public boxes', function () {
  this.timeout(240000)

  for (const [title, make, rules] of GAMES)
    it(`answers a fold of the game under his names: ${title}`, async () => {
      const game = await make()
      const ids = idsIn(game)
      let answers = 0
      let changed = 0
      for (const [turn, mode] of [...FORMATS, 'by turns' as const].entries())
        for (const withdraws of [false, true]) {
          const shift = turn * 4 + (withdraws ? 9 : 0)
          const accounts = new Map(
            ids.map((id, i) => [
              id,
              NAME_KINDS[(i + shift) % NAME_KINDS.length]
            ])
          )
          const formatOf = (id: number): PlayerNamePrivacy =>
            mode === 'by turns' ? FORMATS[ids.indexOf(id) % 4] : mode
          const withdrawn = new Set(
            ids.filter((_, i) => withdraws && i % 3 === 1)
          )
          const source = named(game, accounts, formatOf, withdrawn)
          deepFreeze(source)
          const fold = foldOf(source, rules)
          const boxes = fold()
          deepFreeze(boxes)
          const reach = nameReachOf(source, boxes, fold)
          // Whom a reader can be given in full, and a full name everybody
          // reads already for good measure.
          const full = ids
            .filter(id => !withdrawn.has(id))
            .map((id): [string, string] => [
              String(id),
              formatName({ id, ...accounts.get(id)! }, 'full')
            ])
          const sameAsLabel = full.filter(
            ([id, name]) => reach.labels.get(Number(id))?.has(name) === true
          )
          for (const list of [
            [],
            full,
            sameAsLabel,
            full.slice(0, 7),
            ...full.map(entry => [entry])
          ]) {
            const names = Object.fromEntries(list)
            const written = namesToWrite(reach, names)
            if (written == null) throw new Error('Two labels')
            const own = JSON.stringify(readerBoxes(boxes, reach, written))
            const folded = JSON.stringify(fold(names))
            if (own !== folded) {
              const which = `${mode} ${JSON.stringify(names)}`
              expect(JSON.parse(own), which).deep.equals(JSON.parse(folded))
              throw new Error(`${which}: the keys come in another order`)
            }
            answers++
            if (folded !== JSON.stringify(boxes)) changed++
          }
        }
      expect(answers).greaterThan(100)
      // Nobody's name reaches a game with no record of its own to rename in.
      if (title === 'imported whole' || title.endsWith('all refused'))
        expect(changed).equals(0)
      else expect(changed).greaterThan(50)
    })

  it('keeps the short form of a name that is a label already', async () => {
    const game = await finalGame()
    const [first, second, third] = idsIn(game)
    const accounts = new Map(idsIn(game).map(id => [id, NAME_KINDS[0]]))
    accounts.set(first, account('Mary Jane', 'S'))
    accounts.set(second, account(null, 'De La Cruz'))
    const source = named(game, accounts, () => 'firstLastInitial')
    const shown = (boxes: Boxes, id: number): string[] => [
      ...new Set(
        rowsOf(boxes.boxes.at(-1)!.box)
          .filter(row => row.id === id)
          .map(row => row.name)
      )
    ]
    const own = answered(source, {
      [first]: 'Mary Jane S',
      [second]: 'De La Cruz',
      [third]: 'Jordan Pujols'
    })
    expect(shown(own, first)).deep.equals(['Mary S'])
    expect(shown(own, second)).deep.equals(['De C'])
    expect(shown(own, third)).deep.equals(['Jordan Pujols'])
  })

  it('asks for a fold of his own when the game calls a player two things', async () => {
    const game = await finalGame()
    const ids = idsIn(game)
    const source = named(
      game,
      new Map(ids.map(id => [id, account('Jo', 'Ann')])),
      () => 'firstLastInitial'
    )
    const setup = recordIn(source.plays.at(-1))!.setupBefore
    const id = Number(Object.keys(setup.players)[0])
    setup.players[id].fullName = 'Jo Ann'
    const fold = foldOf(source)
    const boxes = fold()
    const reach = nameReachOf(source, boxes, fold)
    expect([...reach.labels.get(id)!]).members(['Jo A', 'Jo Ann'])
    expect(namesToWrite(reach, { [id]: 'Jo Ann' })).equals(undefined)
    // Another name of his is on every setup alike, so it needs none.
    const other = { [id]: 'Joanna Ann' }
    expect(
      JSON.stringify(readerBoxes(boxes, reach, namesToWrite(reach, other)!))
    ).equals(JSON.stringify(fold(other)))
  })

  it('leaves an imported play’s rows with their public names', async () => {
    const game = await importedThenScoredGame()
    const ids = idsIn(game)
    const source = named(
      game,
      new Map(ids.map(id => [id, NAME_KINDS[0]])),
      () => 'firstLastInitial'
    )
    const own = answered(
      source,
      Object.fromEntries(ids.map(id => [id, 'Jordan Pujols']))
    )
    const imported = own.boxes.filter(step => step.position == null)
    expect(imported.length).greaterThan(5)
    for (const step of imported)
      expect(new Set(rowsOf(step.box).map(row => row.name))).deep.equals(
        new Set(['Jordan P'])
      )
    expect(
      rowsOf(own.boxes.at(-1)!.box).some(row => row.name === 'Jordan Pujols')
    ).equals(true)
  })

  it('passes through what has no figures, and shares what it does not change', async () => {
    const game = await finalGame()
    const source = named(
      game,
      new Map(idsIn(game).map(id => [id, NAME_KINDS[0]])),
      () => 'firstLastInitial'
    )
    const fold = foldOf(source)
    const boxes = fold()
    deepFreeze(boxes)
    const reach = nameReachOf(source, boxes, fold)
    const before = JSON.stringify(boxes)
    const [id] = boxes.initial!.away.batting.map(row => row.id)
    const own = readerBoxes(boxes, reach, new Map([[id, 'Jordan Pujols']]))
    expect(own.initial!.away.batting[0].name).equals('Jordan Pujols')
    expect(own.initial!.away.batting[1]).equals(boxes.initial!.away.batting[1])
    expect(JSON.stringify(boxes)).equals(before)
    // Somebody no box lists.
    const nobody = readerBoxes(boxes, reach, new Map([[1, 'Jordan Pujols']]))
    expect(nobody.initial).equals(boxes.initial)
    for (const [index, step] of nobody.boxes.entries())
      expect(step).equals(boxes.boxes[index])

    const empty: Boxes = {
      initial: null,
      boxes: [{ at: 1, position: null, box: null, message: 'Incomplete' }]
    }
    const none = nameReachOf(
      { plays: [], currentPlay: null },
      empty,
      () => empty
    )
    expect(none.fixed.size).equals(0)
    const passed = readerBoxes(empty, none, new Map([[id, 'Jordan Pujols']]))
    expect(passed).deep.equals(empty)
    expect(passed.boxes[0]).equals(empty.boxes[0])
  })
})
