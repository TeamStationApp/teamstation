import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform } from 'react-native'

import { asRosterEntry, asSessionUser, TeamStationClient } from '../common/api'
import { AnalyticsClient } from '../common/observability/analyticsClient'
import type { Property } from '../common/observability/contract'
import { asGroupDetail, asPublicGroup } from '../common/publicGroups'
import type {
  Location,
  SearchFrame,
  SearchGroupResult,
  SearchPersonResult,
  SearchSeasonResult
} from '../common/search/types'
import { userIdOfGumbo } from '../common/userId'
import { confirmedChatAgeHooks } from '../test/chatAgeTesting'
import { heldTimers } from '../test/fakeScreenScope'
import { FakeSearchServer } from '../test/fakeSearchSocket'
import { motionSettled } from '../test/motionTesting'
import { pageOfGames } from '../test/pageOf'
import { eventually } from '../test/testTime'
import { App, stackFor } from './App'
import {
  SEARCH_PLACEHOLDER,
  SEARCH_SIGNED_OUT_MESSAGE
} from './screens/SearchScreen'

const group = (
  kind: SearchGroupResult['kind'],
  id: string,
  name: string,
  extra: Partial<SearchGroupResult> = {}
): SearchGroupResult => ({
  kind,
  id,
  name,
  imageUrl: null,
  cityLine: kind === 'league' ? null : 'Demo City, Demo Region',
  associations: '',
  follow: 'follow',
  ...extra
})
const league = group('league', 'league_demo', 'Demo League', {
  associations: 'Demo City, Demo Region'
})
const division = group('division', 'division_demo', 'Demo Spring', {
  associations: 'Demo League'
})
const hawks = group('team', 'tem_hawks', 'Demo Hawks', {
  associations: 'Demo Spring · Demo League'
})
const ownTeam = group('team', 'tem_owls', 'Demo Owls', { follow: null })
const person: SearchPersonResult = {
  kind: 'person',
  userId: userIdOfGumbo(201),
  name: 'Mike Trout',
  avatarUrl: null,
  associations: 'Demo Hawks'
}
const spring: SearchSeasonResult = {
  kind: 'season',
  id: 'szn_spring',
  name: 'Spring 2027',
  league: { id: 'league_demo', name: 'Demo League' },
  imageUrl: null,
  associations: 'Demo League'
}
const sanDiego: Location = {
  kind: 'city',
  id: 'geonames:5391811',
  label: 'San Diego, CA',
  city: 'San Diego',
  region: 'California',
  country: 'US'
}

let root: Root | undefined
let host: HTMLElement | undefined
let originals: PropertyDescriptorMap
let signedIn = true
const followed: string[] = []

/** The Shell's reads, as somebody holding no roles sees them. */
function stubClient(): void {
  const proto = TeamStationClient.prototype
  originals = Object.getOwnPropertyDescriptors(proto)
  proto.whoAmI = async () => {
    if (!signedIn) throw new Error('Not signed in')
    return asSessionUser({
      id: userIdOfGumbo(1),
      displayName: 'Demo Fan',
      isAdmin: false
    })
  }
  proto.myRoles = async () => {
    throw new Error('offline')
  }
  proto.hasNotifications = async () => false
  proto.teams = async () => []
  proto.home = async () => ({ teams: [], divisions: [], leagues: [] })
  proto.divisions = async () => []
  proto.ownGroups = async () => []
  proto.follows = async () => []
  proto.recentGame = async () => null
  proto.liveNow = async () => []
  proto.follow = async ref => {
    followed.push(`follow:${ref.id}`)
    return asPublicGroup({
      id: ref.id,
      kind: ref.kind,
      name: 'Demo',
      imageUrl: null,
      locality: null
    })
  }
  proto.unfollow = async ref => {
    followed.push(`unfollow:${ref.id}`)
  }
  proto.group = async ref =>
    asGroupDetail({
      nonMemberView: true,
      group: asPublicGroup({
        id: ref.id,
        kind: ref.kind,
        name: ref.id === 'league_demo' ? 'Demo League' : 'Demo Group',
        imageUrl: null,
        locality: null
      }),
      parents: [],
      children: [],
      participatingDivisions: [],
      competingTeams: [],
      games: [],
      staff: [],
      canManage: false
    })
}

beforeEach(() => {
  signedIn = true
  followed.length = 0
  stubClient()
  window.history.replaceState(null, '', '/')
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  Object.defineProperties(TeamStationClient.prototype, originals)
  window.history.replaceState(null, '', '/')
})

async function settle(ms = 80): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
const control = (label: string): HTMLElement | undefined =>
  [
    ...document.querySelectorAll<HTMLElement>('[role="button"], [role="tab"]')
  ].find(node => node.getAttribute('aria-label') === label)
async function press(label: string): Promise<void> {
  const node = control(label)
  expect(node, label).not.equals(undefined)
  await act(async () => {
    node!.click()
  })
  await settle(label === 'Search' ? 350 : 80)
}
const field = (): HTMLInputElement | null =>
  document.querySelector<HTMLInputElement>(
    `input[aria-label="${SEARCH_PLACEHOLDER}"]`
  )
async function type(value: string): Promise<void> {
  await act(async () => {
    const input = field()!
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await settle(20)
}

/** A Backspace key on the field, as the browser sends it before the delete. */
async function backspace(): Promise<void> {
  await act(async () => {
    field()!.dispatchEvent(
      new window.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true })
    )
  })
  await settle(20)
}
/** Whether assistive tech reaches it: what is still leaving is drawn, not reached. */
const reached = (node: Element): boolean =>
  node.closest('[aria-hidden="true"]') == null
/** The rows' labels, in order. */
const rows = (): string[] =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '[data-testid="search-result-row"] [aria-label^="Open "]'
    )
  ]
    .filter(reached)
    .map(node => node.getAttribute('aria-label')!)
/** Whether the page says `line`, and is not on its way to taking it back. */
const says = (line: string): boolean =>
  [...document.querySelectorAll('div')].some(
    node =>
      node.children.length === 0 && node.textContent === line && reached(node)
  )
const text = (): string => document.body.textContent ?? ''

async function openSearch(server: FakeSearchServer): Promise<void> {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<App searchSocketFactory={server.factory} />)
  })
  await settle()
  await press('Search')
  expect(window.location.pathname).equals('/discover')
}

describe('the Search tab', () => {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()

  it('is a stack of its own, with Search at its root and no Back there', async () => {
    const server = new FakeSearchServer(() => ({ results: [league] }))
    await openSearch(server)
    expect(control('Back')).equals(undefined)
    expect(text()).includes('Discover')
    // One field, and no kind buttons.
    expect(field()).not.equals(null)
    for (const kind of ['Leagues', 'Divisions', 'Teams'])
      expect(control(kind), kind).equals(undefined)
    // An empty field asks nothing and shows nothing.
    expect(server.frames).deep.equals([])
    expect(rows()).deep.equals([])

    await type('Demo Lea')
    expect(rows()).deep.equals(['Open Demo League'])
    await press('Open Demo League')
    expect(window.location.pathname).equals('/groups/league/league_demo')
    expect(control('Back')).not.equals(undefined)

    // Another tab and back again: Search kept what was opened in it.
    await press('Home')
    expect(window.location.pathname).equals('/')
    await press('Search')
    expect(window.location.pathname).equals('/groups/league/league_demo')

    // Pressing Search on Search goes back up its own stack.
    await press('Search')
    expect(window.location.pathname).equals('/discover')
    expect(control('Back')).equals(undefined)
  })

  it('asks on every change, shows the lexicographic answer, then Jev’s, and never an older answer', async () => {
    const server = new FakeSearchServer()
    await openSearch(server)
    // Signed in: the socket carries the session's token getter.
    expect(server.made.at(-1)!.token).not.equals(undefined)

    await type('s')
    await type('sa')
    await type('san')
    expect(server.frames.map(frame => frame.text)).deep.equals([
      's',
      'sa',
      'san'
    ])
    expect(server.last).deep.include({
      type: 'search',
      text: 'san',
      location: null,
      mode: 'all'
    })
    const [, sa, san] = server.frames

    // An answer to older typing is dropped.
    await act(async () => {
      server.reply({ results: [ownTeam] }, { frame: sa })
    })
    expect(rows()).deep.equals([])

    await act(async () => {
      server.reply(
        { results: [hawks, division, league, person] },
        { frame: san }
      )
    })
    expect(rows()).deep.equals([
      'Open Demo Hawks',
      'Open Demo Spring',
      'Open Demo League',
      'Open Mike Trout'
    ])
    const page = text()
    for (const kind of ['League', 'Division', 'Team', 'Person'])
      expect(page).includes(kind)

    // Jev's order replaces it.
    await act(async () => {
      server.reply(
        { results: [person, league, hawks, division] },
        { frame: san, stage: 'jev' }
      )
    })
    // The old order fades out first.
    await motionSettled()
    expect(rows()).deep.equals([
      'Open Mike Trout',
      'Open Demo League',
      'Open Demo Hawks',
      'Open Demo Spring'
    ])

    // Two results with one name are told apart by their place.
    await type('demo h')
    await act(async () => {
      server.reply({
        results: [
          hawks,
          { ...hawks, id: 'tem_other', cityLine: 'Demo Town, Demo Region' }
        ]
      })
    })
    expect(rows()).deep.equals([
      'Open Demo Hawks, Demo City, Demo Region',
      'Open Demo Hawks, Demo Town, Demo Region'
    ])

    // Nothing found says so.
    await type('zzz')
    await act(async () => {
      server.reply({ results: [] })
    })
    expect(says('Nothing matches.')).equals(true)

    // Emptied, the field shows nothing and supersedes what was asked.
    await type('')
    expect(server.last!.text).equals('')
    expect(rows()).deep.equals([])
    expect(says('Nothing matches.')).equals(false)
  })

  it('counts each search once as search_submitted, with how many it found and not what was typed', async () => {
    const emit = Object.getOwnPropertyDescriptor(
      AnalyticsClient.prototype,
      'emit'
    )!
    const sent: Array<{ event: string; properties: Record<string, Property> }> =
      []
    AnalyticsClient.prototype.emit = async function (
      event,
      properties = {}
    ): Promise<void> {
      sent.push({ event, properties })
    }
    try {
      const server = new FakeSearchServer()
      await openSearch(server)
      const searches = (): Array<Record<string, Property>> =>
        sent
          .filter(one => one.event === 'search_submitted')
          .map(one => one.properties)
      // A search counts once its answer has stood a moment.
      const counted = async (n: number): Promise<void> => {
        await eventually(
          `${n} searches counted`,
          async () => {
            await act(async () => {})
            return searches().length
          },
          length => length >= n
        )
      }

      await type('sa')
      await type('san')
      const [sa, san] = server.frames
      // An answer to older typing is not this search.
      await act(async () => {
        server.reply({ results: [ownTeam] }, { frame: sa })
      })
      expect(searches()).deep.equals([])
      await act(async () => {
        server.reply(
          { results: [hawks, division, league, person] },
          { frame: san }
        )
      })
      await counted(1)
      expect(searches()).deep.equals([{ n: 4 }])
      // Jev's order for the same search counts nothing more.
      await act(async () => {
        server.reply(
          { results: [person, league, hawks, division] },
          { frame: san, stage: 'jev' }
        )
      })
      expect(searches()).deep.equals([{ n: 4 }])

      await type('zzz')
      await act(async () => {
        server.reply({ results: [] })
      })
      await counted(2)
      expect(searches()).deep.equals([{ n: 4 }, { n: 0 }])

      // Emptying the field asks nothing to count.
      await type('')
      await act(async () => {
        server.reply({ results: [] })
      })
      expect(searches()).deep.equals([{ n: 4 }, { n: 0 }])
      for (const typed of ['sa', 'san', 'zzz'])
        expect(JSON.stringify(sent)).not.includes(`"${typed}"`)
    } finally {
      Object.defineProperty(AnalyticsClient.prototype, 'emit', emit)
    }
  })

  it('counts a search once it settles, and not again when it is only asked again', async () => {
    const emit = Object.getOwnPropertyDescriptor(
      AnalyticsClient.prototype,
      'emit'
    )!
    const sent: Array<Record<string, Property>> = []
    AnalyticsClient.prototype.emit = async function (
      event,
      properties = {}
    ): Promise<void> {
      if (event === 'search_submitted') sent.push(properties)
    }
    // The screen's settle timers are held, and run when the test says the
    // search has stood.
    const settling = heldTimers(250)
    // Each answer has as many results as the text has letters, so each
    // count says which search it was.
    const answered: SearchFrame[] = []
    const answer = (frame: SearchFrame): { results: SearchGroupResult[] } => {
      answered.push(frame)
      return {
        results: Array.from({ length: frame.text.length }, (_, i) =>
          group('team', `tem_${i}`, `Demo ${i}`, {})
        )
      }
    }
    /** Waits for `server`'s answer to its newest frame, then lets it stand. */
    const stands = async (server: FakeSearchServer): Promise<void> => {
      await eventually(
        'the newest search answered',
        async () => {
          await act(async () => {})
          return answered.at(-1) === server.last && server.last != null
        },
        done => done
      )
      await act(async () => {
        settling.fire()
      })
    }
    try {
      const server = new FakeSearchServer(answer)
      await openSearch(server)

      // Each keystroke is answered before the next: one search, the last.
      for (const typed of ['h', 'ha', 'haw', 'hawk', 'hawks']) await type(typed)
      await stands(server)
      expect(sent).deep.equals([{ n: 5 }])

      // Back from a page opened over Search asks the same again: not a
      // search of its own.
      const beforeOpen = server.frames.length
      await press('Open Demo 0')
      await press('Back')
      expect(window.location.pathname).equals('/discover')
      expect(server.frames.length).greaterThan(beforeOpen)
      await stands(server)
      expect(sent).deep.equals([{ n: 5 }])

      // A reconnect asks the standing search again: not counted again.
      const asked = server.frames.length
      await act(async () => {
        server.disconnect()
      })
      server.online = true
      await eventually(
        'the search asked again after the reconnect',
        async () => {
          await act(async () => {})
          return server.frames.length
        },
        length => length > asked
      )
      await stands(server)
      expect(sent).deep.equals([{ n: 5 }])

      // A new socket asks the standing search again: not counted again.
      const swapped = new FakeSearchServer(answer)
      await act(async () => {
        root!.render(<App searchSocketFactory={swapped.factory} />)
      })
      await stands(swapped)
      expect(swapped.last?.text).equals('hawks')
      expect(sent).deep.equals([{ n: 5 }])

      // A change of the text is a search; so is clearing the field and
      // typing the same again.
      await type('hawks b')
      await stands(swapped)
      expect(sent).deep.equals([{ n: 5 }, { n: 7 }])
      await type('')
      await type('hawks b')
      await stands(swapped)
      expect(sent).deep.equals([{ n: 5 }, { n: 7 }, { n: 7 }])
    } finally {
      settling.restore()
      Object.defineProperty(AnalyticsClient.prototype, 'emit', emit)
    }
  })

  it('counts a settled search for the account that searched, and not once its socket has closed', async () => {
    const descriptors = {
      emit: Object.getOwnPropertyDescriptor(AnalyticsClient.prototype, 'emit')!,
      capture: Object.getOwnPropertyDescriptor(
        AnalyticsClient.prototype,
        'capture'
      )!
    }
    // Where each count went: through a sink taken as its search began to
    // settle ('captured'), or straight to the client ('direct'). A sink sends
    // nothing once the account has changed since it was taken, as the
    // client's own does.
    const sent: string[] = []
    let account = 1
    AnalyticsClient.prototype.emit = async function (event): Promise<void> {
      if (event === 'search_submitted') sent.push('direct')
    }
    AnalyticsClient.prototype.capture = function () {
      const taken = account
      return event => {
        if (event === 'search_submitted' && taken === account)
          sent.push('captured')
      }
    }
    const settling = heldTimers(250)
    try {
      const server = new FakeSearchServer(() => ({ results: [hawks] }))
      await openSearch(server)
      await type('hawks')
      await eventually(
        'the search answered and settling',
        async () => {
          await act(async () => {})
          return settling.pending()
        },
        pending => pending > 0
      )
      await act(async () => {
        settling.fire()
      })
      expect(sent).deep.equals(['captured'])

      // The account changes while a search settles: it is not counted for
      // the account that did not search.
      await type('hawks c')
      await eventually(
        'that search answered and settling',
        async () => {
          await act(async () => {})
          return settling.pending()
        },
        pending => pending > 0
      )
      account = 2
      await act(async () => {
        settling.fire()
      })
      expect(sent).deep.equals(['captured'])

      // A search still settling when its socket closes counts nothing.
      await type('hawks b')
      await eventually(
        'the next search answered and settling',
        async () => {
          await act(async () => {})
          return settling.pending()
        },
        pending => pending > 0
      )
      await act(async () => {
        root!.render(
          <App
            searchSocketFactory={() => {
              throw new Error('No connection here')
            }}
          />
        )
      })
      expect(says('Search needs a connection.')).equals(true)
      await act(async () => {
        settling.fire()
      })
      expect(sent).deep.equals(['captured'])
    } finally {
      settling.restore()
      Object.defineProperty(AnalyticsClient.prototype, 'emit', descriptors.emit)
      Object.defineProperty(
        AnalyticsClient.prototype,
        'capture',
        descriptors.capture
      )
    }
  })

  it('puts a chosen location pill in the field, clearing the text, and takes it out with its X', async () => {
    const server = new FakeSearchServer(frame =>
      frame.location == null
        ? {
            results: [hawks],
            locations: [
              sanDiego,
              { ...sanDiego, id: 'geonames:1', label: 'San Dimas, CA' },
              {
                kind: 'region',
                id: 'region:US:California',
                label: 'California',
                region: 'California',
                country: 'US'
              },
              {
                kind: 'country',
                id: 'country:US',
                label: 'USA',
                country: 'US'
              },
              { ...sanDiego, id: 'geonames:2', label: 'San Diego, TX' }
            ]
          }
        : { results: [hawks] }
    )
    await openSearch(server)
    await type('san die')
    const suggestions = document.querySelector(
      '[data-testid="location-suggestions"]'
    )!
    expect(
      [...suggestions.querySelectorAll('[data-testid="location-pill"]')].map(
        pill => pill.textContent
      )
    ).deep.equals(['San Diego, CA', 'San Dimas, CA', 'California', 'USA'])

    await press('Choose San Diego, CA')
    expect(field()!.value).equals('')
    expect(server.last).deep.include({ text: '', location: sanDiego })
    const dock = document.querySelector('[data-testid="Search field"]')!
    expect(dock.textContent).includes('San Diego, CA')
    // With a place chosen, no more are suggested: they close.
    const suggested = document.querySelector(
      '[data-testid="location-suggestions"]'
    )
    expect(suggested == null || !reached(suggested)).equals(true)
    // The organizations in the place are listed with no text typed.
    expect(rows()).deep.equals(['Open Demo Hawks'])

    await type('hawks')
    expect(server.last).deep.include({ text: 'hawks', location: sanDiego })
    // Beside the pill, the input takes the width left up to the clear
    // button and never less than 25% of the field: past that the pill's
    // label ellipsizes, keeping the pill's height and circle.
    const input = getComputedStyle(field()!)
    expect([input.flexGrow, input.flexShrink, input.minWidth]).deep.equals([
      '1',
      '0',
      '25%'
    ])
    const pill = dock.querySelector<HTMLElement>(
      '[data-testid="location-pill"]'
    )!
    const label = [...pill.querySelectorAll<HTMLElement>('div')].find(
      node => node.textContent === 'San Diego, CA' && node.children.length === 0
    )!
    expect(getComputedStyle(label).minWidth).equals('0px')
    expect(getComputedStyle(label).flexShrink).equals('1')
    expect(getComputedStyle(pill).height).equals('20px')
    await press('Clear search')
    expect(server.last).deep.include({ text: '', location: sanDiego })
    expect(rows()).deep.equals(['Open Demo Hawks'])

    await press('Remove San Diego, CA')
    expect(server.last).deep.include({ text: '', location: null })
    expect(dock.textContent).not.includes('San Diego, CA')
    expect(rows()).deep.equals([])
  })

  it('takes the chosen place out with Backspace in an empty field, and keeps it while there is text to delete', async () => {
    const server = new FakeSearchServer(frame =>
      frame.location == null
        ? { results: [hawks], locations: [sanDiego] }
        : { results: [hawks] }
    )
    await openSearch(server)
    // With no place chosen, Backspace in the empty field does nothing.
    await backspace()
    expect(server.last).equals(undefined)

    await type('san die')
    await press('Choose San Diego, CA')
    const dock = document.querySelector('[data-testid="Search field"]')!
    await type('x')
    // The key comes before the text changes: this one deletes the x.
    await backspace()
    expect(dock.textContent).includes('San Diego, CA')
    await type('')
    expect(server.last).deep.include({ text: '', location: sanDiego })

    await backspace()
    expect(dock.textContent).not.includes('San Diego, CA')
    expect(server.last).deep.include({ text: '', location: null })
    expect(rows()).deep.equals([])
  })

  it('in a browser, puts the field under the title, its pills under it and the results below', async () => {
    const server = new FakeSearchServer(frame =>
      frame.location == null
        ? { results: [hawks], locations: [sanDiego] }
        : { results: [hawks] }
    )
    await openSearch(server)
    await type('san die')
    const title = [...document.querySelectorAll('[role="heading"]')].find(
      node => node.textContent === 'Discover'
    )!
    const searchField = document.querySelector('[data-testid="Search field"]')!
    const suggestions = document.querySelector(
      '[data-testid="location-suggestions"]'
    )!
    const row = document.querySelector('[data-testid="search-result-row"]')!
    const before = (a: Node, b: Node): boolean =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    expect(before(title, searchField), 'title, then the field').equals(true)
    expect(before(searchField, suggestions), 'then its pills').equals(true)
    expect(before(suggestions, row), 'then the results').equals(true)
    // A finger's row: the pills' reach above and below falls inside it.
    const pillRow = suggestions.querySelector<HTMLElement>(
      '[data-testid="location-pill"]'
    )!.parentElement!
    expect(getComputedStyle(pillRow).minHeight).equals('44px')
    expect(getComputedStyle(pillRow).alignItems).equals('center')
    // The pills' shadows are not cut at the row's ends: it reaches into a
    // gutter on each side and pads it back, so they line up with the field.
    expect(getComputedStyle(pillRow).paddingLeft).equals('12px')
    expect(getComputedStyle(pillRow).paddingRight).equals('12px')
    expect(getComputedStyle(suggestions).marginLeft).equals('-12px')
    expect(getComputedStyle(suggestions).marginRight).equals('-12px')
    // In the page's flow, not floating over it.
    expect(getComputedStyle(searchField.parentElement!).position).not.equals(
      'absolute'
    )
  })

  it('on a phone, docks the pills above the field and keeps the same focused input when they appear', async () => {
    const server = new FakeSearchServer(frame =>
      frame.location == null
        ? { results: [hawks], locations: [sanDiego] }
        : { results: [hawks] }
    )
    const os = Platform.OS
    ;(Platform as { OS: string }).OS = 'ios'
    try {
      await openSearch(server)
      const input = field()!
      await act(async () => {
        input.focus()
      })
      await type('san die')
      const dock = document.querySelector('[data-testid="search-dock"]')!
      const suggestions = dock.querySelector(
        '[data-testid="location-suggestions"]'
      )!
      expect(suggestions, 'the pills ride in the dock').not.equals(null)
      expect(
        (suggestions.compareDocumentPosition(field()!) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
          0,
        'pills above the field'
      ).equals(true)
      // Not remounted: the keyboard stays up as the pills arrive.
      expect(field(), 'the same input').equals(input)
      expect(document.activeElement).equals(input)
      // The last result clears the field (its 48 points before it is
      // measured) by its 12-point gap, as before the page's end came down to
      // one card margin over the bar: the field floats a rem above that end.
      expect(
        getComputedStyle(
          document.querySelector('[data-testid="search-field-clearance"]')!
        ).height
      ).equals('76px')
    } finally {
      ;(Platform as { OS: string }).OS = os
    }
  })

  it('follows at once, flips back when the follow fails, and draws no Follow on the reader’s own group', async () => {
    let follows: 'follow' | 'following' = 'follow'
    const server = new FakeSearchServer(() => ({
      results: [{ ...hawks, follow: follows }, ownTeam]
    }))
    let finish: (() => void) | undefined
    TeamStationClient.prototype.follow = async ref => {
      followed.push(`follow:${ref.id}`)
      await new Promise<void>(resolve => {
        finish = resolve
      })
      follows = 'following'
      return asPublicGroup({
        id: ref.id,
        kind: ref.kind,
        name: 'Demo Hawks',
        imageUrl: null,
        locality: null
      })
    }
    await openSearch(server)
    await type('demo')
    expect(control('Follow Demo Owls')).equals(undefined)
    expect(control('Unfollow Demo Owls')).equals(undefined)

    // The pills share the name's line only; the city and association lines
    // sit beneath it, outside the pills' container, the full text width.
    const hawksRow = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="search-result-row"]'
      )
    ].find(row => row.textContent!.includes('Demo Hawks'))!
    const top = hawksRow.querySelector('[data-testid="search-result-top"]')!
    expect(top.textContent).equals('Demo HawksTeamFollow')
    const lines = [
      ...hawksRow.querySelectorAll('[data-testid="search-result-lines"] > *')
    ]
    expect(lines.map(line => line.textContent)).deep.equals([
      'Demo City, Demo Region',
      'Demo Spring · Demo League'
    ])
    for (const line of lines) {
      expect(top.contains(line)).equals(false)
      expect(line.parentElement!.parentElement).equals(top.parentElement)
    }
    const button = control('Follow Demo Hawks')
    await press('Follow Demo Hawks')
    // Following before the server has said so, on the same button.
    await motionSettled()
    expect(control('Unfollow Demo Hawks')).equals(button)
    expect(followed).deep.equals(['follow:tem_hawks'])
    await act(async () => {
      finish!()
    })
    await motionSettled()
    expect(control('Unfollow Demo Hawks')).not.equals(undefined)
    // A later answer agrees.
    await type('demo ')
    expect(control('Unfollow Demo Hawks')).not.equals(undefined)

    await press('Unfollow Demo Hawks')
    await motionSettled()
    expect(followed).deep.equals(['follow:tem_hawks', 'unfollow:tem_hawks'])
    expect(control('Follow Demo Hawks')).not.equals(undefined)

    TeamStationClient.prototype.follow = async () => {
      throw new Error('Demo Hawks could not be followed. Retry.')
    }
    follows = 'follow'
    await type('demo h')
    await press('Follow Demo Hawks')
    await motionSettled()
    expect(control('Follow Demo Hawks')).not.equals(undefined)
    expect(text()).includes('Demo Hawks could not be followed. Retry.')
  })

  it('SS1: draws each result’s kind pill, and its associations as one panning line', async () => {
    const server = new FakeSearchServer(() => ({ results: [hawks, person] }))
    await openSearch(server)
    await type('demo')
    const rows = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="search-result-row"]'
      )
    ]
    for (const [name, kind, associations] of [
      ['Demo Hawks', 'Team', hawks.associations],
      ['Mike Trout', 'Person', person.associations]
    ] as const) {
      const row = rows.find(node => node.textContent!.includes(name))!
      expect(
        row.querySelector('[data-testid="search-result-pills"]')!.textContent,
        name
      ).includes(kind)
      // `PersonAffiliationLine`'s ticker: its clip, its moving view, and the
      // line itself, which never wraps.
      const line = row.querySelector<HTMLElement>(
        '[data-testid="search-result-associations"]'
      )!
      expect(line.textContent).equals(associations)
      expect(getComputedStyle(line).whiteSpace).equals('nowrap')
      expect(
        row.querySelector(
          '[data-testid="search-result-associations-viewport"] [data-testid="search-result-associations-motion"]'
        )
      ).not.equals(null)
    }
  })

  it('opens each kind on its own page', async () => {
    const server = new FakeSearchServer(() => ({
      results: [league, division, spring, hawks, person]
    }))
    await openSearch(server)
    await type('demo')
    for (const [label, path] of [
      ['Open Demo League', '/groups/league/league_demo'],
      ['Open Demo Spring', '/groups/division/division_demo'],
      ['Open Spring 2027', '/seasons/szn_spring'],
      ['Open Demo Hawks', '/groups/team/tem_hawks'],
      ['Open Mike Trout', `/players/${person.userId}`]
    ] as const) {
      await press(label)
      expect(window.location.pathname, label).equals(path)
      await press('Back')
      expect(window.location.pathname).equals('/discover')
    }
  })

  it('opens a team from Search on the team’s own page, as anybody signed in who is not a member reads it', async () => {
    const proto = TeamStationClient.prototype
    const team = asPublicGroup({
      id: 'tem_hawks',
      kind: 'team',
      name: 'Demo Hawks',
      imageUrl: null,
      locality: null
    })
    const asked: string[] = []
    proto.group = async () =>
      asGroupDetail({
        nonMemberView: true,
        group: team,
        parents: [],
        children: [],
        participatingDivisions: [],
        competingTeams: [],
        games: [],
        staff: [],
        canManage: false
      })
    proto.teamGamesPage = async (_id, query) => pageOfGames([], query)
    proto.roster = async () => [
      asRosterEntry({
        userId: userIdOfGumbo(201),
        gumboId: 201,
        shortName: 'Alfonso S',
        jersey: '7',
        positions: ['SS'],
        isPlayer: true,
        role: 'member',
        section: 'player',
        staffRoles: [],
        inheritedFrom: null,
        avatarUrl: null
      })
    ]
    for (const method of ['teamStats', 'teamPitchingStats'] as const)
      proto[method] = async () => {
        asked.push(method)
        throw new Error('Kept for members')
      }
    const server = new FakeSearchServer(() => ({ results: [hawks] }))
    await openSearch(server)
    await type('Demo Hawks')
    await press('Open Demo Hawks')
    const tab = [
      ...document.querySelectorAll<HTMLElement>('[role="tab"]')
    ].find(
      node => (node.getAttribute('aria-label') ?? node.textContent) === 'Team'
    )
    await act(async () => {
      tab!.click()
    })
    await settle()
    const page = text()
    // The members' page, less what is kept for members: the roster, and
    // not the public summary's staff list or its membership notes.
    expect(page).includes('PLAYERS')
    expect(page).includes('Alfonso S')
    expect(page).not.includes('Standalone team')
    expect(page).not.includes('membership is required')
    expect(control('Follow Demo Hawks')).not.equals(undefined)
    const stats = [
      ...document.querySelectorAll<HTMLElement>('[role="tab"]')
    ].find(
      node => (node.getAttribute('aria-label') ?? node.textContent) === 'Stats'
    )
    await act(async () => {
      stats!.click()
    })
    await settle()
    expect(text()).includes(
      'You need to be a member of this team to see individual player stats.'
    )
    expect(asked).deep.equals([])
  })

  it('says it needs a connection while the socket is down, and searches again once it is back', async () => {
    const server = new FakeSearchServer(() => ({ results: [hawks] }))
    await openSearch(server)
    await type('hawks')
    expect(rows()).deep.equals(['Open Demo Hawks'])
    await act(async () => {
      server.disconnect()
    })
    await settle(20)
    expect(says('Search needs a connection.')).equals(true)
    expect(rows()).deep.equals([])
    const asked = server.frames.length
    server.online = true
    // The socket's first retry is a second later; it asks the same again.
    await settle(1200)
    expect(says('Search needs a connection.')).equals(false)
    expect(server.frames.length).greaterThan(asked)
    expect(server.last!.text).equals('hawks')
    expect(rows()).deep.equals(['Open Demo Hawks'])
  })

  it('says to sign in again once the server closes for a session it no longer takes, and asks no more with it', async () => {
    const server = new FakeSearchServer(() => ({ results: [hawks] }))
    await openSearch(server)
    await type('hawks')
    expect(rows()).deep.equals(['Open Demo Hawks'])
    const sockets = server.sockets.length
    await act(async () => {
      server.signOut()
    })
    await settle(20)
    expect(says(SEARCH_SIGNED_OUT_MESSAGE)).equals(true)
    expect(says('Search needs a connection.')).equals(false)
    expect(rows()).deep.equals([])
    // Past the first reconnect's second, no socket opens with the session.
    await type('hawks b')
    await settle(1200)
    expect(server.sockets.length).equals(sockets)
  })

  it('shows the one person a slug finds on a row that opens nothing, and keeps a shared row mounted as others go', async () => {
    const server = new FakeSearchServer(frame => ({
      results:
        frame.text === 'demo'
          ? [league, person, hawks]
          : [{ ...person, name: 'Mike T', associations: '', opens: false }]
    }))
    await openSearch(server)
    await type('demo')
    expect(rows()).length(3)
    const row = (): Element | undefined =>
      [...document.querySelectorAll('[data-testid="search-result-row"]')].find(
        node => reached(node) && node.textContent!.includes('Mike T')
      )
    const before = row()
    await type('miet-7k2q9xwd')
    expect(rows()).deep.equals([])
    expect(row()).equals(before)
    expect(row()!.querySelector('[role="button"]')).equals(null)
    // The two others are still closing.
    const drawnRows = (): number =>
      document.querySelectorAll('[data-testid="search-result-row"]').length
    expect(drawnRows()).equals(3)
    await settle(900)
    expect(drawnRows()).equals(1)
    const path = window.location.pathname
    await act(async () => {
      ;(row() as HTMLElement).click()
    })
    await settle()
    expect(window.location.pathname).equals(path)
  })

  it('shows a refused search, and signed out searches with no token', async () => {
    signedIn = false
    const server = new FakeSearchServer()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    window.history.replaceState(null, '', '/discover')
    await act(async () => {
      root!.render(<App searchSocketFactory={server.factory} />)
    })
    await settle(350)
    expect(server.made.length).greaterThan(0)
    expect(server.made.at(-1)!.token).equals(undefined)
    await type('hawks')
    await act(async () => {
      server.refuse('internal', 'Search failed. Try again.')
    })
    expect(says('Search failed. Try again.')).equals(true)
    await act(async () => {
      server.reply({ results: [{ ...hawks, follow: null }] })
    })
    expect(says('Search failed. Try again.')).equals(false)
    expect(control('Follow Demo Hawks')).equals(undefined)
  })

  it('offers following on a follow address only to a signed-in reader', async () => {
    const FOLLOW_HINT =
      'Follow leagues, divisions and teams to keep them on your Home.'
    const FIND_HINT = 'Find leagues, divisions, teams and people.'
    for (const reader of [false, true]) {
      signedIn = reader
      const server = new FakeSearchServer()
      host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      window.history.replaceState(null, '', '/discover?kind=team&follow=1')
      await act(async () => {
        root!.render(<App searchSocketFactory={server.factory} />)
      })
      await settle(350)
      if (reader) {
        expect(text(), 'signed in').includes(FOLLOW_HINT)
      } else {
        // Signed out, no row can be followed: the page says what it finds.
        expect(text(), 'signed out').includes(FIND_HINT)
        expect(text(), 'signed out').not.includes(FOLLOW_HINT)
      }
      await act(async () => root?.unmount())
      root = undefined
      host.remove()
      host = undefined
    }
  })

  it('opens a season its slug finds on a follow address too', async () => {
    const server = new FakeSearchServer(() => ({ results: [spring] }))
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    window.history.replaceState(null, '', '/discover?follow=1')
    await act(async () => {
      root!.render(<App searchSocketFactory={server.factory} />)
    })
    await settle(350)
    await type('spring2027-4k7m2')
    await press('Open Spring 2027')
    expect(window.location.pathname).equals('/seasons/szn_spring')
  })

  it('opens a discovery address on the Search tab, and following on Home', () => {
    expect(stackFor({ name: 'discover' })).deep.equals({})
    expect(
      stackFor({ name: 'discover', kind: 'team', follow: true })
    ).deep.equals({ home: [{ name: 'discover', kind: 'team', follow: true }] })
  })
})
