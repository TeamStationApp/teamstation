import React from 'react'
import { AppRegistry } from 'react-native'

import { SearchScreen } from '../../src/app/screens/SearchScreen'
import { ThemeProvider } from '../../src/app/theme/ThemeContext'
import type { TeamStationClient } from '../../src/common/api'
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

const SCREENS: Record<string, () => React.ReactElement> = {
  search: () => (
    <SearchScreen
      client={client as TeamStationClient}
      signedIn
      onOpenGroup={ignore}
      onOpenPerson={ignore}
      searchSocketFactory={server.factory}
    />
  )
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
