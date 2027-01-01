import React, { useState } from 'react'
import { AppRegistry, View } from 'react-native'

import { ModalPresenceProvider } from '../../src/app/components/modalPresence'
import { SceneShownProvider } from '../../src/app/components/sceneShown'
import { GameFormScreen } from '../../src/app/screens/GameFormScreen'
import { GameScreen } from '../../src/app/screens/GameScreen'
import { CachingClient } from '../../src/app/sync/cachingClient'
import { ThemeProvider } from '../../src/app/theme/ThemeContext'
import {
  asGameDetail,
  type GameDetail,
  type GameDivision
} from '../../src/common/api'
import { HttpError } from '../../src/common/errors'
import { asEventInfo } from '../../src/common/eventInfo'
import { asGameScheduling } from '../../src/common/gameApprovals'
import type {
  ForfeitAnswer,
  GameForfeit,
  OfficialResult
} from '../../src/common/officialResult'
import { asGroupDetail, asPublicGroup } from '../../src/common/publicGroups'

/**
 * The page `gameForm.ts` checks: Game Settings over a client that keeps one
 * invented game, for its scheduler (`?screen=form`) and for somebody who may
 * only forfeit it (`?screen=only`), and the game's own page (`?screen=game`)
 * as finished, live, without a start time or as an event (`&game=`), and
 * finished with a forfeit the page gives and takes back (`award`). The
 * page's own functions change what the server holds and answers.
 */
declare global {
  interface Window {
    server: {
      /** The next forfeit request, or undo, is refused. */
      refuse: boolean
      /** Reads of the game fail. */
      failing: boolean
      /** Holds every answer until `release`. */
      hold: boolean
      release: () => void
      /** Takes what may be forfeited away, or gives it back, and reads again. */
      allow: (allowed: boolean) => void
      /** Forfeits the finished game on its own page, or takes it back. */
      award: (kind: 'forfeit' | 'doubleForfeit' | null) => void
      /** Loses and finds the connection. */
      offline: (offline: boolean) => void
    }
  }
}

const query = new URLSearchParams(location.search)
const screen = query.get('screen') ?? 'form'
const kind = query.get('game') ?? 'final'
/** The game has at-bats, which a swap of its sides deletes (`&played=1`). */
const played = query.get('played') === '1'

const home = asPublicGroup({
  id: 'team_home',
  kind: 'team',
  name: 'Demo Hawks',
  imageUrl: null,
  locality: {
    city: 'Demo City',
    region: 'Demo Region',
    country: 'US',
    timezone: 'UTC',
    placeId: null
  }
})
const away = asPublicGroup({ ...home, id: 'team_away', name: 'Demo Eagles' })
const ANSWER_MS = 250

let result: OfficialResult | null = null
let allowed = true
const waiting: Array<() => void> = []
let drawAgain: () => void = () => undefined
let readAgain: () => void = () => undefined
let tellOffline: Array<(offline: boolean) => void> = []

window.server = {
  refuse: false,
  failing: false,
  hold: query.get('hold') === '1',
  release: () => {
    window.server.hold = false
    for (const go of waiting.splice(0)) go()
  },
  allow: now => {
    allowed = now
    drawAgain()
  },
  award: given => {
    result =
      given == null
        ? null
        : {
            kind: given,
            forfeitingTeamId: given === 'forfeit' ? home.id : null,
            homeScore: 0,
            awayScore: given === 'forfeit' ? 7 : 0
          }
    readAgain()
  },
  offline: now => {
    for (const tell of tellOffline) tell(now)
  }
}

async function answered<T>(make: () => T): Promise<T> {
  if (window.server.hold)
    await new Promise<void>(resolve => waiting.push(resolve))
  await new Promise(resolve => setTimeout(resolve, ANSWER_MS))
  return make()
}
async function read<T>(make: () => T): Promise<T> {
  return await answered(() => {
    if (window.server.failing) throw new Error('The game could not be read.')
    return make()
  })
}

const forfeit = (): GameForfeit => ({
  teamIds: allowed ? [home.id, away.id] : [],
  both: allowed,
  undo: allowed && result != null,
  result,
  score: allowed ? { winner: 7, loser: 0 } : null
})

const detail = (): GameDetail =>
  asGameDetail({
    id: 'game_demo',
    nonMemberView: false,
    homeTeamId: home.id,
    awayTeamId: away.id,
    homeTeamName: home.name,
    awayTeamName: away.name,
    divisionId: 'division_north',
    ...(kind === 'event' && {
      eventKind: 'event',
      eventType: 'other',
      title: 'Batting practice and team photographs'
    }),
    startAt: kind === 'unscheduled' ? null : '2027-03-02T18:00:00Z',
    endAt: kind === 'unscheduled' ? null : '2027-03-02T20:00:00Z',
    arrivalTimeDelta: 45,
    venue: 'Demo Field',
    status:
      screen === 'game'
        ? kind === 'final'
          ? 'final'
          : kind === 'live'
            ? 'inProgress'
            : 'scheduled'
        : result == null
          ? 'scheduled'
          : 'final',
    isGameLive: kind === 'live',
    homeScore: screen === 'game' && kind !== 'unscheduled' ? 4 : null,
    awayScore: screen === 'game' && kind !== 'unscheduled' ? 2 : null,
    officialResult: result,
    ingestStatus: 'none',
    ingestMessage: null,
    videos: [],
    canScore: false,
    // Whoever `allow` lets open the settings has the right for it.
    canForfeit: true,
    hasScoringEvents: false
  })

// The app's own client, over no store and no network: it alone says when the
// connection is lost.
const client = new CachingClient({
  baseUrl: '/api/v1',
  openCache: async () => {
    throw new Error('No store here')
  }
})
client.subscribeOffline = tell => {
  tellOffline.push(tell)
  return () => {
    tellOffline = tellOffline.filter(kept => kept !== tell)
  }
}
client.gameForfeit = async () => await read(forfeit)
client.game = async () => await read(detail)
client.teams = async () => []
// One venue with one field of one size: a tap on it chooses the field.
const PARK = {
  id: 'ven_demo',
  placeId: 'demo-park',
  name: 'Demo Park',
  address: '1 Demo Way, Demo City'
}
client.venues = async () =>
  await read(() => [
    {
      ...PARK,
      owners: [],
      pendingClaim: false,
      claimed: false,
      group: 'unclaimed' as const,
      league: false,
      distanceKm: null
    }
  ])
client.venue = async () =>
  await read(() => ({
    ...PARK,
    timezone: 'UTC',
    sizeSwitchMinutes: 0,
    defaultWindows: undefined,
    defaultHours: [],
    defaultBlackouts: [],
    defaultTimedBlackouts: [],
    photoUrl: null,
    photoLargeUrl: null,
    owners: [],
    claims: [],
    fields: [
      {
        id: 'fld_demo',
        name: 'Diamond 1',
        sizes: ['60/90' as const],
        pin: null,
        startsOn: null,
        endsOn: null,
        windows: undefined,
        hours: null,
        blackouts: [],
        timedBlackouts: [],
        photoUrl: null,
        photoLargeUrl: null
      }
    ],
    rights: {
      canEdit: false,
      owns: false,
      claimLeagues: [],
      canClaim: false,
      canRequest: false,
      claimBlocked: null,
      leaveClaimIds: [],
      canRemoveOwners: false,
      decidableClaimIds: []
    },
    map: { latitude: 0, longitude: 0, googleMapsApiKey: undefined },
    uses: []
  }))
client.boxScore = async () => ({ batting: [], pitching: [], stats: undefined })
client.gameScheduling = async () =>
  await read(() => {
    if (screen !== 'form')
      throw new HttpError('forbidden', 'Only a scheduler may see this')
    return asGameScheduling({
      game: {
        homeTeamId: home.id,
        awayTeamId: away.id,
        divisionId: 'division_north',
        startAt: '2027-03-02T18:00:00.000Z',
        timezone: 'UTC',
        exhibition: false,
        venue: 'Demo Field',
        outsideTournament: null,
        status: 'scheduled'
      },
      version: 'a'.repeat(64),
      canPropose: true,
      canSwap: true,
      plays: {
        atBats: played ? 3 : 0,
        innings: played ? 1 : 0,
        generation: 1,
        playsDigest: 'd'.repeat(64),
        resets: played,
        swap: result == null ? 'keeps' : 'scoredElsewhere'
      },
      withdrawTeamIds: [home.id],
      administeredTeamIds: [home.id]
    })
  })
client.gameDivision = async (): Promise<GameDivision> =>
  await read(() => ({
    divisionId: 'division_north',
    canMove: true,
    movable: result == null,
    options: [
      {
        divisionId: 'division_north',
        name: 'Demo North',
        teamId: home.id,
        canMove: false
      },
      {
        divisionId: 'division_south',
        name: 'Demo South',
        teamId: away.id,
        canMove: true
      }
    ]
  }))
client.eventInfo = async () => {
  if (!allowed) throw new HttpError('forbidden', 'Not yours to change')
  return await read(() => {
    const game = detail()
    return asEventInfo({
      id: game.id,
      eventKind: game.eventKind ?? 'game',
      title: game.title ?? null,
      teamId: home.id,
      teamName: home.name,
      startAt: game.startAt,
      endAt: game.endAt ?? null,
      timezone: 'UTC',
      venue: 'Demo Field',
      address: null,
      latitude: null,
      longitude: null,
      status: game.status,
      canManage: true,
      attendees: [],
      replyUserIds: []
    })
  })
}
client.group = async ref =>
  await read(() =>
    asGroupDetail({
      nonMemberView: false,
      group: ref.id === away.id ? away : home,
      parents: [],
      children: [],
      competingTeams: [],
      participatingDivisions: [],
      staff: [],
      games: [],
      canManage: true
    })
  )
client.ownGroups = async () => [home]
const change = async (
  next: OfficialResult | null,
  status: string
): Promise<ForfeitAnswer> =>
  await answered(() => {
    if (window.server.refuse) {
      window.server.refuse = false
      throw new Error('That could not be saved. Try again.')
    }
    result = next
    return { status, officialResult: next }
  })
client.forfeitGame = async (_id, body) =>
  await change(
    'both' in body
      ? {
          kind: 'doubleForfeit',
          forfeitingTeamId: null,
          homeScore: 0,
          awayScore: 0
        }
      : {
          kind: 'forfeit',
          forfeitingTeamId: body.forfeitingTeamId,
          homeScore: body.forfeitingTeamId === home.id ? 0 : 7,
          awayScore: body.forfeitingTeamId === home.id ? 7 : 0
        },
    'final'
  )
client.undoForfeit = async () => await change(null, 'scheduled')
client.moveGameDivision = async () => {
  await answered(() => {
    if (!window.server.refuse) return
    window.server.refuse = false
    throw new Error('Only an administrator of Demo South may do that.')
  })
  return await client.gameDivision('game_demo')
}

const idle = (): void => undefined

function Page(): React.ReactElement {
  const [, setDrawn] = useState(0)
  drawAgain = () => {
    setDrawn(now => now + 1)
  }
  const [shown, setShown] = useState(true)
  // Covered and shown again, a game's page reads its game.
  readAgain = () => {
    setShown(false)
    setTimeout(() => {
      setShown(true)
      // Past the frame the page is drawn covered in.
    }, 100)
  }
  return (
    <ThemeProvider>
      <ModalPresenceProvider>
        {screen === 'game' ? (
          <View style={{ flex: 1, height: '100%' }}>
            <SceneShownProvider value={shown}>
              <GameScreen
                client={client}
                gameId="game_demo"
                signedIn
                // The gear is offered to who may open the settings (`allow`).
                onSettings={allowed ? idle : undefined}
              />
            </SceneShownProvider>
          </View>
        ) : (
          <GameFormScreen
            client={client}
            mode={{ kind: 'edit', gameId: 'game_demo' }}
            onSaved={idle}
            onCancel={idle}
          />
        )}
      </ModalPresenceProvider>
    </ThemeProvider>
  )
}
AppRegistry.registerComponent('App', () => Page)
AppRegistry.runApplication('App', {
  // On the web the root is the element itself, which the types don't say.
  rootTag: document.getElementById('root')
} as unknown as Parameters<typeof AppRegistry.runApplication>[1])
