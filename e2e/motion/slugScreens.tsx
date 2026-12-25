import React, { useState } from 'react'
import { AppRegistry } from 'react-native'

import { ChatOverlayHost } from '../../src/app/chat/ChatOverlayHost'
import { member } from '../../src/app/chat/chatViews.test.helpers'
import { MentionPicker } from '../../src/app/chat/MentionPicker'
import { lstrings } from '../../src/app/locales/strings'
import { SearchScreen } from '../../src/app/screens/SearchScreen'
import { ThemeProvider } from '../../src/app/theme/ThemeContext'
import type { SlugPerson, TeamStationClient } from '../../src/common/api'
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
    /** Answers the mention picker's last lookup, or fails it. */
    person: (name: 'member' | 'stranger' | 'failed') => void
    /** Puts back a message with room for a member. */
    room: () => void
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

const SCREENS: Record<string, () => React.ReactElement> = {
  search: () => (
    <SearchScreen
      client={client as TeamStationClient}
      signedIn
      onOpenGroup={ignore}
      onOpenPerson={ignore}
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
