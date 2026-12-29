import React, { useState } from 'react'
import { AppRegistry } from 'react-native'

import {
  BaseballScreen,
  type BaseballScreenProps
} from '../../src/app/field/BaseballScreen'
import { ScoringScreen } from '../../src/app/scoring/ScoringScreen'
import { ServerScoringSource } from '../../src/app/scoring/scoringSource'
import { ServerClock } from '../../src/app/scoring/serverClock'
import { CachingClient } from '../../src/app/sync/cachingClient'
import { ThemeProvider } from '../../src/app/theme/ThemeContext'
import { WalkUpControl } from '../../src/app/walkup/WalkUpControl'
import {
  asRosterEntry,
  type Lineup,
  type RosterEntry,
  type StoredChange
} from '../../src/common/api'
import { HttpError } from '../../src/common/errors'
import { POSITIONS } from '../../src/common/scoring/state'
import { userIdOfGumbo } from '../../src/common/userId'
import { gameFixture } from '../../src/test/gameFixture'

/**
 * The page `scoringPrompt.ts` checks. As it opens it is the scoring screen of
 * a new game, over a client that has neither roster until
 * `window.landRosters()`; with `?short` the batting side's then has five
 * players. `?view=prompt` is the screen's surface alone, drawn with the props
 * given to `window.setPrompt`. The field has no WebGL context, so drawing it
 * in software does not hold up the frames being judged.
 */
type PromptProps = Pick<
  BaseballScreenProps,
  | 'instruction'
  | 'instructionStatus'
  | 'instructionDetail'
  | 'remainingMs'
  | 'canFinish'
> & {
  /** The play's Done is on show. */
  finishes?: boolean
  /** The walk-up song button is on show. */
  song?: boolean
}

declare global {
  interface Window {
    landRosters: () => void
    setPrompt: (props: PromptProps) => void
  }
}

const query = new URLSearchParams(window.location.search)

type GetContext = HTMLCanvasElement['getContext']
// eslint-disable-next-line @typescript-eslint/unbound-method
const getContext = HTMLCanvasElement.prototype.getContext
HTMLCanvasElement.prototype.getContext = function (
  this: HTMLCanvasElement,
  kind: string,
  ...rest: unknown[]
) {
  return kind.includes('webgl')
    ? null
    : Reflect.apply(getContext, this, [kind, ...rest])
} as GetContext

const AWAY = [
  'Mookie B.',
  'Jose A.',
  'Aaron J.',
  'Juan S.',
  'Freddie F.',
  'Corey S.',
  'Bobby W.',
  'Julio R.',
  'Adley R.'
]
const HOME = [
  'Tarik S.',
  'Will S.',
  'Matt O.',
  'Ketel M.',
  'Jose R.',
  'Gunnar H.',
  'Kyle T.',
  'Byron B.',
  'Fernando T.'
]

const team = (names: string[], firstId: number): RosterEntry[] =>
  names.map((shortName, index) =>
    asRosterEntry({
      userId: userIdOfGumbo(firstId + index),
      gumboId: firstId + index,
      shortName,
      jersey: String(index + 1),
      positions: [],
      isPlayer: true,
      role: 'player',
      section: 'player',
      staffRoles: [],
      inheritedFrom: null
    })
  )

const rosters: Record<string, RosterEntry[]> = {
  away: team(query.has('short') ? AWAY.slice(0, 5) : AWAY, 1),
  home: team(HOME, 10)
}

/** Everyone bats in the roster's order, and the first nine take the field. */
function lineupOf(entries: RosterEntry[]): Lineup {
  const batters = entries.map(entry => ({
    gumboId: entry.gumboId,
    name: entry.shortName,
    jersey: entry.jersey ?? ''
  }))
  return {
    batters,
    defense: Object.fromEntries(
      POSITIONS.slice(0, batters.length).map((position, index) => [
        position,
        batters[index]
      ])
    ) as Lineup['defense']
  }
}

function lateClient(): CachingClient {
  const client = new CachingClient({
    baseUrl: 'http://localhost/api/v1',
    token: 'token',
    // The page keeps nothing: every read is the client's own answer below.
    openCache: async () => {
      throw new Error('no cache on this page')
    },
    fetch: async () =>
      new Response(JSON.stringify({ code: 'notFound', message: 'Not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' }
      })
  })
  client.openFor('scorer')
  let landed = false
  let told: ((change: StoredChange) => void) | undefined
  client.game = async () => gameFixture
  client.myRoles = async () => ({ teams: {}, guardianOf: [] })
  client.roster = async teamId => {
    if (!landed) throw new HttpError('notStored', 'Not on this device yet')
    return rosters[teamId]
  }
  client.defaultLineup = async teamId => ({
    lineup: lineupOf(rosters[teamId]),
    fromGameId: null,
    setAt: null
  })
  client.gameEvents = async () => ({ plays: [], currentPlay: null })
  client.onStoredChanged = (_gameId, listener) => {
    told = listener
    return () => undefined
  }
  window.landRosters = () => {
    landed = true
    told?.('details')
  }
  return client
}

function ScoringPage(): React.ReactElement {
  const [{ client, source }] = useState(() => {
    const client = lateClient()
    const held = new Map<string, string>()
    const clock = new ServerClock(async () => Date.now(), {
      getItem: async key => held.get(key) ?? null,
      setItem: async (key, value) => {
        held.set(key, value)
      }
    })
    return { client, source: new ServerScoringSource(client, clock) }
  })
  return (
    <ScoringScreen
      client={client}
      gameId="g1"
      userId="scorer"
      onExit={() => undefined}
      source={source}
    />
  )
}

function PromptPage(): React.ReactElement {
  const [{ finishes, song, ...rest }, setProps] = useState<PromptProps>({})
  window.setPrompt = setProps
  return (
    <BaseballScreen
      {...rest}
      field={{
        players: [],
        selected: '',
        onSelect: () => undefined,
        view: 'home',
        zoom: 1
      }}
      onMenu={() => undefined}
      onUndo={() => undefined}
      onPitch={() => undefined}
      onFinish={finishes === true ? () => undefined : undefined}
      canPitch={false}
      summary="Demo game"
      walkUpControl={
        song === true ? (
          <WalkUpControl
            batterName="Mookie B."
            playing={false}
            dimmed={false}
            onPress={() => undefined}
          />
        ) : undefined
      }
    />
  )
}

AppRegistry.registerComponent('ScoringPrompt', () => () => (
  <ThemeProvider>
    {query.get('view') === 'prompt' ? <PromptPage /> : <ScoringPage />}
  </ThemeProvider>
))
AppRegistry.runApplication('ScoringPrompt', {
  // On the web the root is the element itself, which the types don't say.
  rootTag: document.getElementById('root')
} as unknown as Parameters<typeof AppRegistry.runApplication>[1])
