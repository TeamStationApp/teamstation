import React, { useState } from 'react'
import { AppRegistry } from 'react-native'

import { ChatOverlayHost } from '../../src/app/chat/ChatOverlayHost'
import { chat, member } from '../../src/app/chat/chatViews.test.helpers'
import { MentionPicker } from '../../src/app/chat/MentionPicker'
import { lstrings } from '../../src/app/locales/strings'
import { DivisionScreen } from '../../src/app/screens/DivisionScreen'
import { PlayerScreen } from '../../src/app/screens/PlayerScreen'
import { SearchScreen } from '../../src/app/screens/SearchScreen'
import { TeamScreen } from '../../src/app/screens/TeamScreen'
import { ThemeProvider } from '../../src/app/theme/ThemeContext'
import type {
  MessageReach,
  SlugPerson,
  TeamStationClient,
  TeamSummary
} from '../../src/common/api'
import {
  asChatConversation,
  asDivisionSummary,
  asPlayerDetail
} from '../../src/common/api'
import { asGroupDetail, asPublicGroup } from '../../src/common/publicGroups'
import type {
  Location,
  SearchGroupResult,
  SearchPersonResult,
  SearchResult
} from '../../src/common/search/types'
import { userIdOfGumbo } from '../../src/common/userId'
import {
  type FakeSearchAnswer,
  FakeSearchServer
} from '../../src/test/fakeSearchSocket'
import { pageOfGames } from '../../src/test/pageOf'

/**
 * The pages the slug motion jobs check, chosen by the page's query
 * (`?screen=search`): the screens slugs change, each over a client that
 * answers only when the job says. Every person and team is invented, the
 * people with MLB players' names.
 */

declare global {
  interface Window {
    /** Answers the Search tab's last ask with one of `ANSWERS`. */
    answer: (name: keyof typeof ANSWERS) => void
    /** Refuses the last ask. */
    refuse: () => void
    /** Drops the search socket, or lets the next one open. */
    online: (on: boolean) => void
    /** Answers the mention picker's last lookup, or fails it. */
    person: (name: 'member' | 'stranger' | 'failed') => void
    /** Puts back a message with room for a member. */
    room: () => void
    /** Answers the Player page's read, and then the reach it asks for. */
    playerAnswers: () => Promise<void>
    /** Whether a conversation started from the pill is refused. */
    refuseStart: (on: boolean) => void
    /** Whether the page may copy: neither the clipboard nor a selection if not. */
    mayCopy: (on: boolean) => void
    /** The team's detail is read again, with its slug or, as an older server's, without. */
    teamHasSlug: (on: boolean) => void
    /** Answers the member's own read of the division, with this slug. */
    divisionAnswers: (slug: string) => void
    /** Answers the read of the team's figures. */
    figuresAnswer: () => void
  }
}

const team = (
  at: number,
  name: string,
  city: string,
  associations = 'Demo League'
): SearchGroupResult => ({
  kind: 'team',
  id: `tem_motion${at}`,
  name,
  imageUrl: null,
  cityLine: `${city}, CA`,
  associations,
  follow: 'follow'
})
const person = (
  at: number,
  name: string,
  more: Partial<SearchPersonResult> = {}
): SearchPersonResult => ({
  kind: 'person',
  userId: userIdOfGumbo(at),
  name,
  avatarUrl: null,
  associations: 'Demo Hawks',
  ...more
})
const place = (at: number, city: string): Location => ({
  kind: 'city',
  id: `geonames:${at}`,
  label: `${city}, CA`,
  city,
  region: 'California',
  country: 'US'
})

const freeman = person(5, 'Freddie F')
const several: SearchResult[] = [
  team(1, 'Freeman Hawks', 'San Diego'),
  person(2, 'Mookie B'),
  freeman,
  team(3, 'Freeman Owls', 'La Mesa'),
  person(4, 'Clayton K', { associations: '' })
]
const ANSWERS = {
  several: { results: several },
  reordered: {
    results: [several[3], several[2], several[0], several[4], several[1]]
  },
  slug: { results: [freeman] },
  stranger: {
    results: [person(9, 'Shohei O', { associations: '', opens: false })]
  },
  teamSlug: { results: [several[3]] },
  none: { results: [] },
  many: {
    results: [
      ...several,
      ...Array.from({ length: 12 }, (_, at) =>
        team(20 + at, `Freeman Team ${at + 1}`, 'San Diego')
      )
    ]
  },
  places: {
    results: several,
    locations: [place(1, 'San Diego'), place(2, 'San Dimas')]
  },
  otherPlaces: {
    results: several,
    locations: [place(3, 'San Marcos'), place(1, 'San Diego')]
  }
} satisfies Record<string, FakeSearchAnswer>

const server = new FakeSearchServer()
window.answer = name => {
  server.reply(ANSWERS[name])
}
window.refuse = () => {
  server.refuse('internal', 'Search failed. Try again.')
}
window.online = on => {
  if (on) server.online = true
  else server.disconnect()
}

const client: Partial<TeamStationClient> = {
  baseUrl: 'https://app.example.test/api/v1',
  // Refused at once, so the pill reads Follow again before it is drawn.
  follow: async () => {
    throw new Error('That could not be saved. Try again.')
  }
}
const ignore = (): void => undefined

const members = [
  member(userIdOfGumbo(2), 'Mookie B', { label: 'Coach' }),
  member(userIdOfGumbo(4), 'Clayton K', { label: 'Player' }),
  member(userIdOfGumbo(5), 'Freddie F', { label: 'Player' }),
  member(userIdOfGumbo(6), 'Shohei O', { label: 'Guardian' })
]
/** Settles the picker's last lookup. */
let asked:
  | {
      resolve: (person: SlugPerson) => void
      reject: (error: Error) => void
    }
  | undefined
window.person = name => {
  if (name === 'failed') asked?.reject(new Error('Unavailable'))
  else
    asked?.resolve(
      name === 'member'
        ? { userId: userIdOfGumbo(5), shortName: 'Freddie F' }
        : { userId: userIdOfGumbo(9), shortName: 'Aaron J' }
    )
}
const engine = {
  personBySlug: async (): Promise<SlugPerson | undefined> =>
    await new Promise((resolve, reject) => {
      asked = { resolve, reject }
    })
}

/** The picker of a message with no room left: whoever is chosen is refused. */
function Mentions(): React.ReactElement {
  const [error, setError] = useState<string>()
  window.room = () => {
    setError(undefined)
  }
  return (
    <ChatOverlayHost>
      <MentionPicker
        engine={engine}
        members={members}
        error={error}
        onSelect={() => {
          setError(lstrings.chat_mention_too_long)
        }}
        onClose={ignore}
      />
    </ChatOverlayHost>
  )
}

let copying = true
window.mayCopy = on => {
  copying = on
}
Object.defineProperty(navigator, 'clipboard', {
  configurable: true,
  value: {
    writeText: async () => {
      if (!copying) throw new Error('Denied')
    }
  }
})
Object.defineProperty(document, 'execCommand', { value: () => copying })

const mookie = userIdOfGumbo(2)
let givePlayer: () => void = ignore
let reachAsked: (answer: () => void) => void = ignore
/** The reach is asked for once the player is known. */
const reach = new Promise<() => void>(resolve => {
  reachAsked = resolve
})
window.playerAnswers = async () => {
  givePlayer()
  const giveReach = await reach
  giveReach()
}
let refusing = false
window.refuseStart = on => {
  refusing = on
}
/**
 * A player with figures and highlights read, no photo and nothing said of how
 * they bat, so that what the player's own read brings is the slug and the
 * Message pill alone.
 */
const playerClient: Partial<TeamStationClient> = {
  guardians: async () => [],
  player: async () =>
    await new Promise(resolve => {
      givePlayer = () => {
        resolve(
          asPlayerDetail({
            userId: mookie,
            slug: 'moob-7k2q9xwd',
            name: 'Mookie B',
            teams: []
          })
        )
      }
    }),
  playerHighlights: async () => ({
    highlights: [],
    nextBefore: null,
    withoutVideo: 0
  }),
  playerStats: async () => ({
    userId: mookie,
    filter: { divisionId: null, teamId: null, year: null },
    games: 0,
    batting: null,
    pitching: null,
    options: { divisions: [], teams: [], years: [] }
  }),
  dmReach: async () =>
    await new Promise<MessageReach | null>(resolve => {
      reachAsked(() => {
        resolve('direct')
      })
    }),
  createDm: async () => {
    if (refusing) throw new Error('Refused')
    return asChatConversation(chat({ id: 'cnv_motion', title: 'Mookie B' }))
  }
}

const teamClient: Partial<TeamStationClient> = {
  teamSchedule: async () => [],
  follows: async () => [],
  teamStaff: async () => [],
  roster: async () => [],
  teamGamesPage: async (_id, query) => pageOfGames([], query),
  teamStats: async () => [],
  teamPitchingStats: async () => [],
  standings: async () => []
}

const TEAM: TeamSummary = {
  id: 'tem_motion1',
  name: 'Demo Hawks',
  shortName: null,
  logoPath: null,
  logoUrl: null,
  record: null,
  kind: 'full',
  canViewPrivate: false,
  divisionCategory: 'unscheduled'
}
/** A team's page over a detail stored before slugs, until it is read again. */
function Team(): React.ReactElement {
  const [slug, setSlug] = useState<string>()
  window.teamHasSlug = on => {
    setSlug(on ? 'demohawks-7k2q9xwdz' : undefined)
  }
  return (
    <TeamScreen
      client={teamClient as TeamStationClient}
      nonMemberView
      team={TEAM}
      slug={slug}
      onOpenGame={ignore}
    />
  )
}

/**
 * A team's Stats opened from the games a phone stored, before its figures are
 * read: a browser stores none, so only this page shows it.
 */
const storedClient: Partial<TeamStationClient> = {
  ...teamClient,
  scheduleGames: async () => pageOfGames([]),
  cached: async () => undefined,
  teamStats: async () =>
    await new Promise<never[]>(resolve => {
      window.figuresAnswer = () => {
        resolve([])
      }
    })
}

const league = asPublicGroup({
  id: 'lea_motion1',
  kind: 'league',
  name: 'Demo League',
  imageUrl: null,
  locality: null
})
/**
 * A member's division page, whose card is drawn before the read that brings
 * its slug and says that they see its people.
 */
const divisionClient: Partial<TeamStationClient> = {
  divisionBrief: async () =>
    await new Promise(resolve => {
      window.divisionAnswers = slug => {
        resolve({
          ...asGroupDetail({
            group: asPublicGroup({
              id: 'div_motion1',
              kind: 'division',
              name: 'Spring Weekends',
              imageUrl: null,
              locality: null,
              leagueId: league.id
            }),
            slug,
            parents: [league],
            children: [],
            participatingDivisions: [],
            competingTeams: [],
            staff: [],
            games: [],
            nonMemberView: false,
            canManage: false,
            canViewPrivate: true,
            canSeePeople: true
          }),
          canSeePeople: true
        })
      }
    }),
  divisionTeams: async () => [],
  divisionGamesPage: async (_id, query) => pageOfGames([], query),
  standings: async () => []
}

const SCREENS: Record<string, () => React.ReactElement> = {
  division: () => (
    <DivisionScreen
      client={divisionClient as TeamStationClient}
      division={asDivisionSummary({
        id: 'div_motion1',
        leagueId: league.id,
        name: 'Spring Weekends',
        year: 2027,
        term: null,
        ageGroup: null,
        teams: 0,
        games: 0,
        videos: 0
      })}
      onOpenGame={ignore}
      onOpenTeam={ignore}
    />
  ),
  player: () => (
    <PlayerScreen
      client={playerClient as TeamStationClient}
      userId={mookie}
      title="Mookie B"
      onOpenChat={ignore}
    />
  ),
  team: () => <Team />,
  stats: () => (
    <TeamScreen
      client={storedClient as TeamStationClient}
      team={{ ...TEAM, canViewPrivate: true }}
      initialTab="stats"
      onOpenGame={ignore}
    />
  ),
  search: () => (
    <SearchScreen
      client={client as TeamStationClient}
      signedIn
      onOpenGroup={ignore}
      onOpenPerson={ignore}
      onOpenSeason={ignore}
      searchSocketFactory={server.factory}
    />
  ),
  mentions: () => <Mentions />
}

const name = new URLSearchParams(window.location.search).get('screen') ?? ''
const screen = Object.hasOwn(SCREENS, name) ? SCREENS[name] : SCREENS.search
const element = screen()

function Page(): React.ReactElement {
  return <ThemeProvider>{element}</ThemeProvider>
}

AppRegistry.registerComponent('screens', () => Page)
AppRegistry.runApplication('screens', {
  // On the web the root is the element itself, which the types don't say.
  rootTag: document.getElementById('root')
} as unknown as Parameters<typeof AppRegistry.runApplication>[1])
