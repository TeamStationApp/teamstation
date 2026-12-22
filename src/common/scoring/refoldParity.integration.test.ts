import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import { asCurrentPlay, asGumboPlay, type GumboPlay } from '../gumboPlay'
import { userIdOfGumbo } from '../userId'
import {
  FOLD_VERSION,
  GAME_RULES_SINCE,
  type ScoringAction,
  toolSchema
} from './actions'
import { applyActions } from './apply'
import { statLines } from './credits'
import { documentOf } from './document'
import { BASEBALL_GAME_RULES } from './gameRules'
import { replayPlays } from './gumbo'
import { importedSetup } from './importedRecord'
import { freshGame, newSetup, type RosterPlayer } from './lineup'
import { rosterToolSchema } from './rosterCommands'
import { scoreboardOfGame } from './scoreboardOf'
import { type GameSetup, type GameState, setupOf, type Side } from './state'

/**
 * Baseball parity: every game fixture folds to the same plays, linescore,
 * scoreboard, stat lines, Gumbo documents and state with the engine at the
 * fork point (`git merge-base HEAD origin/develop`) as with this one, less
 * the fields that carry the game's rules and a pitching line's count of the
 * pitches to his last batter. Both engines are called with the same
 * arguments, rules included: an engine that predates them ignores them.
 *
 * The fork point's `src/common` is exported to `.refoldBase/` at the root of
 * the checkout and loaded from there, so each engine builds its own game,
 * setup and cleaned plays. The suite removes the export when it ends.
 *
 * Integration tier: it starts `git`. Where `origin/develop` does not resolve
 * (the commit gate ships its tree as a one-commit repository with no remote)
 * it is pending, unless `REFOLD_PARITY_REQUIRED=1`, which makes that a
 * failure.
 */

/** What the parity reads of an engine, by the module that exports it. */
interface Engine {
  applyActions: typeof applyActions
  replayPlays: typeof replayPlays
  freshGame: typeof freshGame
  newSetup: typeof newSetup
  setupOf: typeof setupOf
  statLines: typeof statLines
  scoreboardOfGame: typeof scoreboardOfGame
  documentOf: typeof documentOf
  toolSchema: typeof toolSchema
  FOLD_VERSION: number
  rosterToolSchema: typeof rosterToolSchema
  importedSetup: typeof importedSetup
  asGumboPlay: typeof asGumboPlay
  asCurrentPlay: typeof asCurrentPlay
}

const MODULES: Array<[module: string, names: Array<keyof Engine>]> = [
  ['scoring/apply', ['applyActions']],
  ['scoring/gumbo', ['replayPlays']],
  ['scoring/lineup', ['freshGame', 'newSetup']],
  ['scoring/state', ['setupOf']],
  ['scoring/credits', ['statLines']],
  ['scoring/scoreboardOf', ['scoreboardOfGame']],
  ['scoring/document', ['documentOf']],
  ['scoring/actions', ['toolSchema', 'FOLD_VERSION']],
  ['scoring/rosterCommands', ['rosterToolSchema']],
  ['scoring/importedRecord', ['importedSetup']],
  ['gumboPlay', ['asGumboPlay', 'asCurrentPlay']]
]

const CURRENT: Engine = {
  applyActions,
  replayPlays,
  freshGame,
  newSetup,
  setupOf,
  statLines,
  scoreboardOfGame,
  documentOf,
  toolSchema,
  FOLD_VERSION,
  rosterToolSchema,
  importedSetup,
  asGumboPlay,
  asCurrentPlay
}

/** The engine whose `src/common` is at `tree`, loaded from its own files. */
function engineAt(tree: string): Engine {
  const engine: Record<string, unknown> = {}
  for (const [module, names] of MODULES) {
    const loaded = require(join(tree, 'src/common', module)) as Record<
      string,
      unknown
    >
    for (const name of names) {
      if (loaded[name] === undefined)
        throw new Error(`${module} exports no ${name} at the fork point`)
      engine[name] = loaded[name]
    }
  }
  return engine as unknown as Engine
}

/**
 * Baseball folds this milestone changes on purpose, each removed from both
 * sides before they are compared. A path starts with what is compared
 * (`problems`, `plays`, `linescore`, `scoreboard`, `statLines`, `documents`
 * or `state`) and goes on by key or index, dot-separated.
 */
const EXPECTED_DIFFERENCES: ReadonlyArray<{
  fixture: string
  path: string
  reason: string
}> = []

const RULES = BASEBALL_GAME_RULES

type Teams = Record<Side, { id: string; name: string; logoUrl?: null }>
type Rosters = Record<Side, RosterPlayer[]>

/** The scoring kit's game (`src/test/scoringGames.ts`). */
const KIT_TEAMS: Teams = {
  away: { id: 'team-away', name: 'Visitors' },
  home: { id: 'team-home', name: 'Hosts' }
}
const KIT_ROSTERS: Rosters = {
  away: kitRoster(1),
  home: kitRoster(10)
}
function kitRoster(start: number): RosterPlayer[] {
  return Array.from({ length: 9 }, (_, i) => ({
    userId: userIdOfGumbo(start + i),
    gumboId: start + i,
    shortName: `Player ${i + 1}`,
    jersey: String(i + 1)
  }))
}

/** `scoreboardOf.test.ts`'s own game. */
const BOARD_TEAMS: Teams = {
  away: { id: 'away', name: 'Away', logoUrl: null },
  home: { id: 'home', name: 'Home', logoUrl: null }
}
const BOARD_ROSTERS: Rosters = {
  away: boardRoster(1, 'Away'),
  home: boardRoster(10, 'Home')
}
function boardRoster(start: number, name: string): RosterPlayer[] {
  return Array.from({ length: 9 }, (_, i) => ({
    userId: userIdOfGumbo(start + i),
    gumboId: start + i,
    shortName: `${name} ${i + 1}`
  }))
}

/** `importedRecord.test.ts`'s invented games. */
const INVENTED_TEAMS: Teams = {
  away: { id: 'team-away', name: 'Visitors', logoUrl: null },
  home: { id: 'team-home', name: 'Hosts', logoUrl: null }
}
const INVENTED_ROSTERS: Rosters = {
  away: inventedRoster([1, 2, 3, 4, 5, 6, 7, 8, 9, 20, 21, 22]),
  home: inventedRoster([11, 12, 13, 14, 15, 16, 17, 18, 19, 10, 23, 24])
}
function inventedRoster(ids: number[]): RosterPlayer[] {
  return ids.map(id => ({
    gumboId: id,
    shortName: `Player ${id}`,
    jersey: String(id)
  }))
}

/** `gumboStats.test.ts`'s teams; the players are the ones the plays name. */
const STATS_TEAMS: Teams = {
  away: { id: 'away', name: 'Away' },
  home: { id: 'home', name: 'Home' }
}
const NO_ROSTERS: Rosters = { away: [], home: [] }

interface Folded {
  setup: GameSetup
  problems: unknown[]
  state: GameState
}

interface Fixture {
  file: string
  /** No problems: the fold replays the whole game as stored. */
  clean: boolean
  /** The finished plays it folds to, and whether the game is final. */
  plays?: number
  final?: boolean
  fold: (engine: Engine, raw: unknown) => Folded
}

/** An action list, folded from a fresh game. */
function foldActions(
  gamePk: string,
  teams: Teams,
  rosters: Rosters
): Fixture['fold'] {
  return (engine, raw) => {
    const actions = (raw as Array<ScoringAction | { point: string }>).filter(
      (entry): entry is ScoringAction => 'type' in entry
    )
    const setup = engine.newSetup(teams, rosters, false, RULES.rules)
    const applied = engine.applyActions(
      engine.freshGame(gamePk, teams, setup, undefined, RULES),
      actions
    )
    return { setup, problems: applied.problems, state: applied.state }
  }
}

/** Stored plays replayed over the scoring kit's game, as a session opens them. */
function foldKitPlays(
  read: (raw: unknown) => { plays: unknown[]; currentPlay: unknown }
): Fixture['fold'] {
  return (engine, raw) => {
    const stored = read(raw)
    const setup = engine.setupOf(
      engine.freshGame(
        'g1',
        KIT_TEAMS,
        engine.newSetup(KIT_TEAMS, KIT_ROSTERS, false, RULES.rules),
        undefined,
        RULES
      )
    )
    const replayed = engine.replayPlays(
      {
        plays: stored.plays.map(play => engine.asGumboPlay(play)),
        currentPlay:
          stored.currentPlay == null
            ? null
            : engine.asCurrentPlay(stored.currentPlay)
      },
      { gamePk: 'g1', teams: KIT_TEAMS, setup, rules: RULES }
    )
    return { setup, problems: replayed.problems, state: replayed.state }
  }
}

/** Imported plays, over the setup the importer reads from them. */
function foldImported(
  gamePk: string,
  teams: Teams,
  rosters: Rosters,
  read: (raw: unknown) => unknown[]
): Fixture['fold'] {
  return (engine, raw) => {
    const plays: GumboPlay[] = read(raw).map(play => engine.asGumboPlay(play))
    const setup = engine.importedSetup(plays, rosters, teams, RULES.rules)
    const replayed = engine.replayPlays(
      { plays, currentPlay: null },
      { gamePk, teams, setup, rules: RULES }
    )
    return { setup, problems: replayed.problems, state: replayed.state }
  }
}

const rows = (raw: unknown): { plays: unknown[]; currentPlay: null } => ({
  plays: raw as unknown[],
  currentPlay: null
})
const statsPlays = (raw: unknown): unknown[] =>
  (raw as { plays: unknown[] }).plays

/**
 * Every game fixture at the fork point. `src/server/stats/fixtures/
 * divisionAnswers.json` holds route answers, not a game, and is not folded.
 */
const FIXTURES: Fixture[] = [
  {
    file: 'src/common/scoring/fixtures/halfInning.actions.json',
    clean: true,
    fold: foldActions('g1', KIT_TEAMS, KIT_ROSTERS)
  },
  {
    file: 'src/common/scoring/fixtures/scoreboardSituations.actions.json',
    clean: true,
    fold: foldActions('g1', BOARD_TEAMS, BOARD_ROSTERS)
  },
  {
    file: 'src/common/scoring/fixtures/legacyThrowOut.json',
    clean: true,
    fold: foldKitPlays(raw => (raw as { stored: StoredPlays }).stored)
  },
  {
    file: 'src/test/fixtures/legacyCrossingRunners.json',
    clean: true,
    plays: 3,
    final: true,
    fold: foldKitPlays(rows)
  },
  {
    file: 'src/test/fixtures/legacyDroppedThirdStrike.json',
    clean: true,
    plays: 2,
    final: true,
    fold: foldKitPlays(rows)
  },
  {
    file: 'src/common/scoring/fixtures/imported/inventedGame.json',
    clean: true,
    fold: foldImported(
      'gam_invented',
      INVENTED_TEAMS,
      INVENTED_ROSTERS,
      raw => raw as unknown[]
    )
  },
  ...[
    'src/server/stats/fixtures/imported1.json',
    'src/server/stats/fixtures/imported2.json',
    'src/server/stats/fixtures/imported3.json',
    'src/server/stats/fixtures/scorebookGame.json'
  ].map((file): Fixture => ({
    file,
    clean: false,
    fold: foldImported('g1', STATS_TEAMS, NO_ROSTERS, statsPlays)
  }))
]

interface StoredPlays {
  plays: unknown[]
  currentPlay: unknown
}

/** A copy of `value` without what `path` names; the rest is shared. */
function without(value: unknown, path: readonly string[]): unknown {
  if (path.length === 0 || value == null || typeof value !== 'object')
    return value
  const [key, ...rest] = path
  if (!(key in value)) return value
  const kept = Object.entries(value).flatMap(
    ([name, item]): Array<[string, unknown]> =>
      name !== key
        ? [[name, item]]
        : rest.length === 0
          ? []
          : [[name, without(item, rest)]]
  )
  return Array.isArray(value)
    ? kept.map(([, item]) => item)
    : Object.fromEntries(kept)
}

/** The state less the fields that carry the game's rules. */
function withoutRuleFields(state: GameState): unknown {
  return without(without(state, ['gameData', 'rules']), [
    'liveData',
    'linescore',
    'courtesyFoulsUsed'
  ])
}

/**
 * The stat lines less each pitcher's count of the pitches to his last batter
 * (LBFP), which an engine that predates it does not give.
 */
function withoutLastBatter(lines: ReturnType<typeof statLines>): unknown {
  return Object.keys(lines.pitching).reduce<unknown>(
    (kept, id) => without(kept, ['pitching', id, 'toLastBatter']),
    lines
  )
}

/**
 * The Gumbo an engine would store for a finished play, or why it refuses
 * one: an imported game can end on a play with no result, which neither
 * engine writes.
 */
function documentOrRefusal(
  engine: Engine,
  state: GameState,
  play: GameState['liveData']['plays']['allPlays'][number]
): unknown {
  try {
    return engine.documentOf(state, play, {
      setupBefore: engine.setupOf(state),
      actions: []
    })
  } catch (error) {
    return { refused: error instanceof Error ? error.message : String(error) }
  }
}

/** Everything compared of one engine's fold of one fixture. */
function comparable(
  engine: Engine,
  fixture: string,
  folded: Folded
): Record<string, unknown> {
  const { state } = folded
  const { allPlays, currentPlay } = state.liveData.plays
  let compared: unknown = {
    problems: folded.problems,
    plays: state.liveData.plays,
    linescore: state.liveData.linescore,
    scoreboard: engine.scoreboardOfGame(state),
    statLines: withoutLastBatter(
      engine.statLines(
        currentPlay == null ? allPlays : [...allPlays, currentPlay]
      )
    ),
    documents: allPlays.map(play => documentOrRefusal(engine, state, play)),
    state: withoutRuleFields(state)
  }
  for (const difference of EXPECTED_DIFFERENCES)
    if (difference.fixture === fixture)
      compared = without(compared, difference.path.split('.'))
  return compared as Record<string, unknown>
}

function git(args: string[], cwd: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

/** The checkout's root and its fork point, or why there is none. */
function forkPoint(): { root: string; base: string } | string {
  let root: string
  try {
    root = git(['rev-parse', '--show-toplevel'], __dirname)
  } catch {
    return 'this tree is not a git checkout'
  }
  try {
    git(['rev-parse', '--verify', '--quiet', 'origin/develop^{commit}'], root)
  } catch {
    return 'origin/develop does not resolve (a commit gate ships its tree as a one-commit repository with no remote)'
  }
  return { root, base: git(['merge-base', 'HEAD', 'origin/develop'], root) }
}

describe('baseball folds as it did at the fork point', function () {
  this.timeout(120000)
  let root: string | undefined
  let base: Engine

  before(function () {
    const found = forkPoint()
    if (typeof found === 'string') {
      if (process.env.REFOLD_PARITY_REQUIRED === '1')
        throw new Error(`refold parity is required here, but ${found}`)
      console.log(`      refold parity is pending: ${found}`)
      this.skip()
    }
    root = found.root
    console.log(
      `      the fork point (git merge-base HEAD origin/develop): ${found.base}`
    )
    const tree = join(root, '.refoldBase')
    rmSync(tree, { recursive: true, force: true })
    mkdirSync(tree, { recursive: true })
    const archive = execFileSync('git', ['archive', found.base, 'src/common'], {
      cwd: root,
      maxBuffer: 1 << 30,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    execFileSync('tar', ['-x', '-C', tree], {
      input: archive,
      stdio: ['pipe', 'ignore', 'pipe']
    })
    base = engineAt(tree)
  })

  after(function () {
    if (root != null)
      rmSync(join(root, '.refoldBase'), { recursive: true, force: true })
  })

  for (const fixture of FIXTURES)
    it(`folds ${fixture.file} to the same game`, function () {
      const raw: unknown = JSON.parse(
        readFileSync(join(root!, fixture.file), 'utf8')
      )
      const atBase = fixture.fold(base, raw)
      const atHead = fixture.fold(CURRENT, raw)
      expect(atHead.setup, 'the setup').deep.equals(atBase.setup)
      expect(atHead.problems, 'the problems').deep.equals(atBase.problems)
      if (fixture.clean) expect(atHead.problems, 'the problems').deep.equals([])
      const { allPlays } = atHead.state.liveData.plays
      expect(allPlays.length, 'the finished plays').greaterThan(0)
      if (fixture.plays != null)
        expect(allPlays.length, 'the finished plays').equals(fixture.plays)
      if (fixture.final != null)
        expect(atHead.state.final, 'the game is final').equals(fixture.final)
      const was = comparable(base, fixture.file, atBase)
      const is = comparable(CURRENT, fixture.file, atHead)
      expect(Object.keys(is)).deep.equals(Object.keys(was))
      for (const key of Object.keys(was))
        expect(is[key], key).deep.equals(was[key])
    })

  it('offers the dictation tools it offered, and folds at the game-rules version or later', function () {
    // As strings, so key order counts, as it does in the bytes a model is sent.
    expect(JSON.stringify(CURRENT.toolSchema(RULES))).equals(
      JSON.stringify(base.toolSchema(RULES))
    )
    expect(JSON.stringify(CURRENT.rosterToolSchema(RULES))).equals(
      JSON.stringify(base.rosterToolSchema(RULES))
    )
    expect(CURRENT.FOLD_VERSION).equals(FOLD_VERSION)
    expect(FOLD_VERSION).at.least(GAME_RULES_SINCE)
    // The fork point folds at the version before the game's rules until this
    // fold reaches develop, then at this one's.
    expect(base.FOLD_VERSION).within(GAME_RULES_SINCE - 1, FOLD_VERSION)
  })
})
