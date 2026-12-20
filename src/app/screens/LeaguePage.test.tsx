import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { asRosterEntry, TeamStationClient } from '../../common/api'
import type { GroupRef } from '../../common/groupCreation'
import type { ParentAction } from '../../common/groupLinks'
import {
  asGroupDetail,
  asPublicGroup,
  type GroupDetail,
  type PublicGroup
} from '../../common/publicGroups'
import {
  asSeasonSummary,
  type SeasonPage,
  type SeasonSummary
} from '../../common/seasons'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import { userIdOfGumbo } from '../../common/userId'
import {
  chatAgeSheet,
  clickPill,
  pillTabs,
  pressChatAge,
  TestChatAge
} from '../../test/chatAgeTesting'
import { rowLeaf, rowTextColor } from '../../test/gameFormDom'
import type { ChatAccess } from '../chat/AgeGate'
import { divisionTint } from '../components/teamTile'
import { ScopedThemeProvider, ThemeProvider } from '../theme/ThemeContext'
import { tsDark } from '../theme/tsDark'
import type { GroupLinkChoice } from './GroupScreen'
import { GroupScreen } from './GroupScreen'
import { LeaguePage, type LeaguePageProps } from './LeaguePage'

let root: Root | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  document.body.replaceChildren()
})
async function mount(element: React.ReactElement): Promise<void> {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
  })
}
function button(label: string): HTMLElement | undefined {
  return [
    ...document.querySelectorAll<HTMLElement>('[role="button"], [role="tab"]')
  ].find(
    node => (node.getAttribute('aria-label') ?? node.textContent) === label
  )
}
async function press(label: string): Promise<void> {
  const node = button(label)
  expect(node, label).not.equals(undefined)
  await act(async () => {
    node!.click()
    // The ⋮ menu places itself from a measurement that answers a frame later.
    await new Promise(resolve => setTimeout(resolve, 50))
  })
}
/** The labels shown, in page order, among `wanted`. */
function labels(wanted: (label: string) => boolean): string[] {
  return [...document.querySelectorAll<HTMLElement>('[aria-label]')]
    .map(node => node.getAttribute('aria-label')!)
    .filter(wanted)
}
const text = (): string => document.body.textContent ?? ''
/** The alerts shown, in page order. */
const alerts = (): string[] =>
  [...document.querySelectorAll('[role="alert"]')].map(
    node => node.textContent ?? ''
  )

const league = asPublicGroup({
  id: 'league_demo',
  kind: 'league',
  name: 'Demo League',
  imageUrl: null,
  locality: null
})
const division = (
  id: string,
  name: string,
  startsOn: string,
  endsOn: string,
  season: { id: string; name: string } | null = null
): PublicGroup =>
  asPublicGroup({
    id,
    kind: 'division',
    name,
    imageUrl: null,
    locality: null,
    startsOn,
    endsOn,
    season
  })
const team = (id: string, name: string, external = false): PublicGroup =>
  asPublicGroup({
    id,
    kind: 'team',
    name,
    imageUrl: null,
    locality: null,
    external
  })
const detail = asGroupDetail({
  nonMemberView: false,
  group: league,
  parents: [],
  children: [
    // Named as its season, which then adds nothing to its chip.
    division('division_old', 'Demo Fall', '2025-09-01', '2025-11-30', {
      id: 'szn_fall',
      name: 'Demo Fall'
    }),
    division('division_new', 'Demo Spring', '2026-03-01', '2026-05-31', {
      id: 'szn_spring',
      name: 'Spring 2026'
    }),
    division('division_custom', 'Demo Classic', '2025-12-26', '2025-12-28'),
    team('team_hawks', 'Demo Hawks')
  ],
  participatingDivisions: [],
  competingTeams: [],
  keptTeams: [team('team_kept', 'Demo Placeholder', true)],
  teamDivisions: [
    { teamId: 'team_hawks', divisionIds: ['division_new', 'division_old'] }
  ],
  staff: [],
  games: [
    {
      id: 'game_demo',
      homeTeam: { id: 'team_hawks', name: 'Demo Hawks' },
      awayTeam: { id: 'team_kept', name: 'Demo Placeholder' },
      divisionId: 'division_new',
      startAt: '2026-04-01T18:00:00Z',
      venue: null,
      status: 'final',
      homeScore: 3,
      awayScore: 2,
      cancellationReason: null,
      withdrawnByTeamId: null
    }
  ],
  canManage: true,
  canViewPrivate: true,
  canManagePeople: true,
  canSeePeople: true
})

const seasonDivision = (
  id: string,
  name: string,
  teams = 0
): SeasonSummary['divisions'][number] => ({
  id,
  name,
  logoUrl: null,
  leaguePictureUrl: null,
  teams
})
const season = (
  id: string,
  name: string,
  startsOn: string,
  endsOn: string,
  divisions: SeasonSummary['divisions'] = []
): SeasonSummary =>
  asSeasonSummary({
    id,
    name,
    startsOn,
    endsOn,
    timezone: 'UTC',
    leagueId: league.id,
    divisions
  })
/** The league's seasons, newest-ending first, as the server lists them. */
const seasons = [
  season('szn_spring', 'Spring 2026', '2026-03-01', '2026-05-31', [
    seasonDivision('division_new', 'Demo Spring', 1)
  ]),
  season('szn_classic', 'Demo Classic', '2025-12-26', '2025-12-28', [
    seasonDivision('division_custom', 'Demo Classic')
  ]),
  season('szn_fall', 'Demo Fall', '2025-09-01', '2025-11-30', [
    seasonDivision('division_old', 'Demo Fall', 1)
  ])
]
/** Seasons `n` of a long list, each with a division of its own. */
const numbered = (from: number, count: number): SeasonSummary[] =>
  Array.from({ length: count }, (unused, i) =>
    season(
      `szn_${from + i}`,
      `Season ${from + i}`,
      '2026-03-01',
      '2026-05-31',
      [seasonDivision(`division_${from + i}`, `Division ${from + i}`)]
    )
  )

interface Paging {
  limit?: number
  offset?: number
}
/** A client whose league reads `detail` and lists `read`'s seasons. */
function leagueClient(
  read: (page: Paging) => Promise<SeasonPage> = async () => ({
    seasons,
    more: false
  }),
  asked: Paging[] = []
): TeamStationClient {
  const api = new TeamStationClient({ baseUrl: '/api/v1' })
  api.group = async () => detail
  api.seasons = async (leagueId, page = {}) => {
    expect(leagueId).equals(league.id)
    asked.push(page)
    return await read(page)
  }
  return api
}
/** `all`, served a page at a time as the route serves it. */
const paged =
  (all: SeasonSummary[]) =>
  async (page: Paging): Promise<SeasonPage> => {
    const offset = page.offset ?? 0
    const limit = page.limit ?? 20
    return {
      seasons: all.slice(offset, offset + limit),
      more: offset + limit < all.length
    }
  }

interface Opened {
  groups: GroupRef[]
  links: GroupLinkChoice[]
  created: Array<string | [string, string | undefined]>
  seasons: string[]
  createSeason: GroupRef[]
}
function opened(): Opened {
  return { groups: [], links: [], created: [], seasons: [], createSeason: [] }
}

function render(
  api: TeamStationClient,
  into: Opened = opened(),
  initialTab?: string
): React.ReactElement {
  return (
    <GroupScreen
      client={api}
      groupRef={{ kind: 'league', id: league.id }}
      onOpen={group => into.groups.push(group)}
      onCreate={(kind, parent, locality, seasonId) =>
        into.created.push(kind === 'division' ? [kind, seasonId] : kind)
      }
      onOpenSeason={id => into.seasons.push(id)}
      onCreateSeason={group => into.createSeason.push(group)}
      onSettings={() => {}}
      onLink={choice => into.links.push(choice)}
      onPrivate={() => {}}
      initialTab={initialTab}
    />
  )
}

/** The League page alone, for a `detail` handed to it again. */
function page(
  api: TeamStationClient,
  shown: GroupDetail,
  props: Partial<LeaguePageProps> = {}
): React.ReactElement {
  return (
    <ThemeProvider>
      <LeaguePage
        client={api}
        detail={shown}
        onOpen={() => {}}
        onCreate={() => {}}
        onSettings={() => {}}
        onLink={() => {}}
        onChanged={() => {}}
        {...props}
      />
    </ThemeProvider>
  )
}
const settle = async (ms = 20): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

describe('the league page', () => {
  it('keeps dark-theme division names readable on the shared surface', async () => {
    const api = leagueClient()
    await mount(
      <ScopedThemeProvider theme={tsDark}>
        {render(api, opened(), 'divisions')}
      </ScopedThemeProvider>
    )
    await settle()
    expect(rowTextColor('Demo Spring')).equals('rgb(31, 36, 24)')
    // The division's tile sits on its league's colour, whatever the theme.
    let tile: HTMLElement = rowLeaf('DS')
    while (getComputedStyle(tile).backgroundColor === 'rgba(0, 0, 0, 0)')
      tile = tile.parentElement!
    const tint = divisionTint({ id: 'division_new', leagueId: league.id })
    expect(getComputedStyle(tile).backgroundColor).equals(
      `rgb(${[1, 3, 5].map(i => parseInt(tint.slice(i, i + 2), 16)).join(', ')})`
    )
    // Its letters are white, readable on every tile colour.
    expect(rowTextColor('DS')).equals('rgb(255, 255, 255)')
  })
  it('keeps its dark league card readable, with no Auto-Scheduler where none is offered', async () => {
    const api = leagueClient()
    await mount(
      <ScopedThemeProvider theme={tsDark}>{render(api)}</ScopedThemeProvider>
    )
    const leaf = (words: string): HTMLElement =>
      [...document.querySelectorAll<HTMLElement>('*')].find(
        node => node.children.length === 0 && node.textContent === words
      )!
    expect(getComputedStyle(leaf('Demo League')).color).equals(
      'rgb(31, 36, 24)'
    )
    // Its settings gear stands out on its dark disc.
    const gear = button('League settings')!
    const glyph = [...gear.querySelectorAll<HTMLElement>('*')].find(
      node => node.children.length === 0
    )!
    expect(getComputedStyle(glyph).color).equals('rgb(232, 228, 216)')
    expect(getComputedStyle(glyph.parentElement!).backgroundColor).equals(
      'rgb(31, 36, 24)'
    )
    // Its hero names what it is, left of the gear.
    const pill = document.querySelector('[data-testid="hero-kind-pill"]')
    expect(pill?.textContent).equals('League')
    expect(
      pill!.compareDocumentPosition(gear) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    // Nobody handed it the Auto-Scheduler: no tab draws its row.
    for (const tab of ['Seasons', 'Divisions', 'People']) {
      await press(tab)
      expect(text(), tab).not.includes('Auto-Scheduler')
    }
  })
  it('opens on Seasons, with Create Season for its admins and no Add', async () => {
    const asked: Paging[] = []
    const api = leagueClient(undefined, asked)
    const into = opened()
    await mount(render(api, into))
    await settle()
    expect(pillTabs()).deep.equals({
      labels: ['Seasons', 'Divisions', 'Chats', 'People'],
      selected: 'Seasons'
    })
    expect(asked).deep.equals([{ limit: 20, offset: 0 }])
    expect(text()).not.includes('Schedule and results')
    expect(text()).not.includes('Demo Hawks at')
    // Each season as Home draws a row: the league's emblem, its name, its dates.
    expect(
      labels(label => seasons.some(one => label.startsWith(`${one.name}, `)))
    ).deep.equals(
      seasons.map(
        one => `${one.name}, ${seasonPeriodLabel(one.startsOn, one.endsOn)}`
      )
    )
    expect(text()).includes('Spring 2026').and.includes('Fall 2025')
    expect(button('Create season')!.textContent).equals('Create')
    for (const gone of ['Add', 'Add season', 'See more seasons'])
      expect(button(gone), gone).equals(undefined)
    await press('Demo Fall, Fall 2025')
    expect(into.seasons).deep.equals(['szn_fall'])
    await press('Create season')
    expect(into.createSeason).deep.equals([{ kind: 'league', id: league.id }])
  })
  it('says a league with no seasons has none, and offers a visitor no Create', async () => {
    const api = leagueClient(async () => ({ seasons: [], more: false }))
    // No divisions either: one with no season would list on its own.
    api.group = async () => ({
      ...detail,
      children: detail.children.filter(child => child.kind !== 'division'),
      canManage: false
    })
    await mount(render(api))
    await settle()
    expect(text()).includes('No seasons in this league yet.')
    expect(button('Create season')).equals(undefined)
    await press('Divisions')
    expect(text()).includes('No divisions in this league yet.')
    expect(button('Create division')).equals(undefined)
    expect(button('See more')).equals(undefined)
  })
  it('shows twenty seasons more with each See more, read again from the first', async () => {
    const asked: Paging[] = []
    const api = leagueClient(paged(numbered(1, 45)), asked)
    await mount(render(api))
    await settle()
    const shown = (): number =>
      labels(label => label.startsWith('Season ')).length
    expect(shown()).equals(20)
    await press('See more seasons')
    await settle()
    expect(shown()).equals(40)
    await press('See more seasons')
    await settle()
    expect(shown()).equals(45)
    expect(button('See more seasons')).equals(undefined)
    expect(asked).deep.equals([
      { limit: 20, offset: 0 },
      { limit: 40, offset: 0 },
      { limit: 50, offset: 0 }
    ])
  })
  it('shows a season added before See more once, in its place', async () => {
    const all = numbered(1, 45)
    const api = leagueClient(paged(all))
    await mount(render(api))
    await settle()
    // Another admin's season, newest-ending: a page read from the twentieth
    // would repeat Season 20.
    all.unshift(
      season('szn_new', 'Summer 2027', '2027-06-01', '2027-08-31', [
        seasonDivision('division_new_summer', 'Demo Summer')
      ])
    )
    await press('See more seasons')
    await settle()
    const rows = labels(label => /^(Season \d+|Summer 2027), /.test(label))
    expect(rows.map(label => label.split(',')[0])).deep.equals([
      'Summer 2027',
      ...numbered(1, 39).map(one => one.name)
    ])
    await press('Divisions')
    await press('See more')
    expect(
      labels(label => label.startsWith('Open season ')).map(label =>
        label.slice('Open season '.length)
      )
    ).deep.equals(['Summer 2027', ...numbered(1, 39).map(one => one.name)])
  })
  it('keeps the newer read when See more and a reread meet, either first', async () => {
    const all = numbered(1, 45)
    const asked: Paging[] = []
    /** Reads answered when let go, each with the league as it was asked. */
    const held: Array<() => void> = []
    let holding = false
    const serve = paged(all)
    const api = leagueClient(async page => {
      const answer = await serve(page)
      if (holding) await new Promise<void>(resolve => held.push(resolve))
      return answer
    }, asked)
    await mount(page(api, detail))
    await settle()
    const shown = (): string[] =>
      labels(label =>
        /^(Season \d+|Summer 2027|Autumn 2027), /.test(label)
      ).map(label => label.split(',')[0])
    const rehand = async (): Promise<void> => {
      await act(async () => {
        root!.render(<ThemeProvider>{page(api, { ...detail })}</ThemeProvider>)
      })
    }
    // A note's reread is out, then a season is added and See more pressed:
    // See more reads from the first, and the reread answering last changes
    // nothing.
    holding = true
    await rehand()
    all.unshift(season('szn_summer', 'Summer 2027', '2027-06-01', '2027-08-31'))
    holding = false
    await press('See more seasons')
    await settle()
    const summerFirst = ['Summer 2027', ...numbered(1, 39).map(one => one.name)]
    expect(shown()).deep.equals(summerFirst)
    await act(async () => {
      held.shift()!()
    })
    await settle()
    expect(shown()).deep.equals(summerFirst)
    // See more is out when another season is added and the page is shown
    // again: the reread carries See more's page, and See more answering last
    // changes nothing.
    asked.length = 0
    holding = true
    await press('See more seasons')
    all.unshift(season('szn_autumn', 'Autumn 2027', '2027-09-01', '2027-11-30'))
    holding = false
    await rehand()
    await settle()
    const every = [
      'Autumn 2027',
      'Summer 2027',
      ...numbered(1, 45).map(one => one.name)
    ]
    expect(shown()).deep.equals(every)
    await act(async () => {
      held.shift()!()
    })
    await settle()
    expect(shown()).deep.equals(every)
    expect(button('See more seasons')).equals(undefined)
    expect(asked).deep.equals([
      { limit: 50, offset: 0 },
      { limit: 50, offset: 0 }
    ])
  })
  it('groups the Divisions tab by season: twenty, then twenty more', async () => {
    const asked: Paging[] = []
    const api = leagueClient(paged(numbered(1, 45)), asked)
    const into = opened()
    await mount(render(api, into, 'divisions'))
    await settle()
    const pills = (): string[] =>
      labels(label => label.startsWith('Open season '))
    // Each season's pill, then its divisions, in order.
    expect(
      labels(
        label =>
          label.startsWith('Open season ') || label.startsWith('Open Division')
      ).slice(0, 4)
    ).deep.equals([
      'Open season Season 1',
      'Open Division 1',
      'Open season Season 2',
      'Open Division 2'
    ])
    expect(pills()).length(20)
    await press('See more')
    expect(pills()).length(40)
    await press('See more')
    await settle()
    expect(pills()).length(45)
    expect(button('See more')).equals(undefined)
    // Every season is read before the tab lists any.
    expect(asked).deep.equals([{ limit: 50, offset: 0 }])
    await press('Open season Season 3')
    expect(into.seasons).deep.equals(['szn_3'])
    await press('Open Division 3')
    expect(into.groups).deep.equals([{ kind: 'division', id: 'division_3' }])
  })
  it('lists the Divisions tab only once every season is read, the latest start first', async () => {
    // The last page holds the season that starts latest: pages run by end.
    const all = [
      ...numbered(1, 24),
      season('szn_late', 'Season late', '2026-04-15', '2026-05-01')
    ]
    const serve = paged(all)
    let letGo: () => void = () => {}
    const asked: Paging[] = []
    const api = leagueClient(async page => {
      if (page.limit === 50)
        await new Promise<void>(resolve => {
          letGo = resolve
        })
      return await serve(page)
    }, asked)
    // From Seasons, whose first page is read and has more after it.
    await mount(page(api, detail))
    await settle()
    await press('Divisions')
    await settle()
    const pills = (): string[] =>
      labels(label => label.startsWith('Open season '))
    // Still reading: no list yet, and no word that there is none.
    expect(pills()).deep.equals([])
    expect(text()).not.includes('No divisions in this league yet.')
    expect(text()).includes('Loading…')
    letGo()
    await settle(400)
    expect(text()).not.includes('Loading…')
    expect(pills()[0]).equals('Open season Season late')
    expect(asked).deep.equals([
      { limit: 20, offset: 0 },
      { limit: 50, offset: 0 }
    ])
    // Read once: going back and forth asks for nothing more.
    await press('Seasons')
    await press('Divisions')
    await settle()
    expect(asked).length(2)
  })
  it('keeps the Seasons tab its own pages once Divisions has read every season', async () => {
    const asked: Paging[] = []
    const api = leagueClient(paged(numbered(1, 45)), asked)
    await mount(page(api, detail))
    await settle()
    const shown = (): number =>
      labels(label => label.startsWith('Season ')).length
    expect(shown()).equals(20)
    await press('Divisions')
    await settle(400)
    await press('Seasons')
    await settle(400)
    expect(shown()).equals(20)
    const read = asked.length
    // A page more comes from those loaded, with nothing read.
    await press('See more seasons')
    await settle()
    expect(shown()).equals(40)
    expect(asked).length(read)
    // Read again, the tab keeps its length.
    await act(async () => {
      root!.render(<ThemeProvider>{page(api, { ...detail })}</ThemeProvider>)
    })
    await settle()
    expect(shown()).equals(40)
    await press('See more seasons')
    await settle()
    expect(shown()).equals(45)
    expect(button('See more seasons')).equals(undefined)
  })
  it('says when a season has no divisions', async () => {
    const api = leagueClient(async () => ({
      seasons: [season('szn_empty', 'Fall 2027', '2027-09-01', '2027-11-30')],
      more: false
    }))
    await mount(render(api, opened(), 'divisions'))
    await settle()
    expect(text()).includes('No divisions yet')
    expect(button('See more')).equals(undefined)
  })
  it('asks for the season before Create and Add Division', async () => {
    const api = leagueClient()
    const into = opened()
    await mount(render(api, into, 'divisions'))
    await settle()
    await press('Create division')
    expect(text()).includes('Choose a season')
    // Newest-ending first, each with its dates.
    expect(
      labels(label =>
        ['Spring 2026', 'Demo Classic', 'Demo Fall'].includes(label)
      )
    ).deep.equals(['Spring 2026', 'Demo Classic', 'Demo Fall'])
    await press('Demo Classic')
    expect(into.created).deep.equals([['division', 'szn_classic']])
    await press('Add division')
    await press('Spring 2026')
    expect(into.links).deep.equals([
      {
        subject: { kind: 'league', id: league.id },
        targetKind: 'division',
        relationship: 'parent',
        direction: 'children',
        seasonId: 'szn_spring'
      }
    ])
  })
  it("draws the league's Auto-Scheduler below its divisions, for its admins only", async () => {
    const api = leagueClient()
    const schedulers: GroupRef[] = []
    await mount(
      page(api, detail, {
        initialTab: 'divisions',
        onAutoScheduler: group => schedulers.push(group)
      })
    )
    await settle()
    const row = (): HTMLElement | undefined =>
      button('Auto-Scheduler, Fields, division settings and schedules')
    expect(row()).not.equals(undefined)
    // Below the last division on the tab.
    const last = button('Open Demo Spring')!
    expect(
      last.compareDocumentPosition(row()!) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    await act(async () => {
      row()!.click()
    })
    expect(schedulers).deep.equals([{ kind: 'league', id: league.id }])
    // Not on its other tabs.
    await press('Seasons')
    expect(row()).equals(undefined)
    // A visitor has none.
    await act(async () => {
      root!.render(
        page(
          api,
          { ...detail, canManage: false },
          {
            initialTab: 'divisions',
            onAutoScheduler: group => schedulers.push(group)
          }
        )
      )
    })
    await settle()
    expect(button('Open Demo Spring')).not.equals(undefined)
    expect(row()).equals(undefined)
  })
  it('lists seasons and divisions with no season together, newest start first, with team counts', async () => {
    const withSeasonless = asGroupDetail({
      ...detail,
      children: [
        division('division_majors', 'Majors', '2027-03-01', '2027-06-30'),
        division('division_minors', 'Minors', '2026-09-01', '2026-11-30'),
        division('division_12u', '12U', '2027-03-08', '2027-06-30', {
          id: 'szn_2027',
          name: 'Spring 2027'
        }),
        team('team_tigers', 'Tigers'),
        team('team_owls', 'Owls')
      ],
      divisionTeams: [
        { divisionId: 'division_minors', teams: 2 },
        { divisionId: 'division_12u', teams: 1 }
      ]
    })
    const api = leagueClient(async () => ({
      seasons: [
        season('szn_2027', 'Spring 2027', '2027-03-08', '2027-06-30', [
          seasonDivision('division_12u', '12U', 1)
        ]),
        season('szn_2025', 'Fall 2025', '2025-09-01', '2025-11-30')
      ],
      more: false
    }))
    const into = opened()
    await mount(
      page(api, withSeasonless, {
        initialTab: 'divisions',
        onOpen: group => into.groups.push(group),
        onOpenSeason: id => into.seasons.push(id)
      })
    )
    await settle()
    const order = (): string[] =>
      labels(
        label =>
          label.startsWith('Open season ') ||
          ['Open Majors', 'Open Minors', 'Open 12U'].includes(label)
      )
    // A season holding its divisions.
    expect(order()).deep.equals([
      'Open season Spring 2027',
      'Open 12U',
      'Open Majors',
      'Open Minors',
      'Open season Fall 2025'
    ])
    // A seasonless division counts its teams, as a season's divisions do.
    expect(rowLeaf('2 teams')).not.equals(undefined)
    expect(rowLeaf('0 teams')).not.equals(undefined)
    expect(button('Leave Minors from Demo League')).not.equals(undefined)
    await press('Open Minors')
    expect(into.groups).deep.equals([
      { kind: 'division', id: 'division_minors' }
    ])
    // A division that leaves (the page read again without it) goes.
    await act(async () => {
      root!.render(
        page(
          api,
          {
            ...withSeasonless,
            children: withSeasonless.children.filter(
              child => child.id !== 'division_majors'
            )
          },
          { initialTab: 'divisions' }
        )
      )
    })
    await settle(600)
    expect(button('Open Majors')).equals(undefined)
    expect(button('Open Minors')).not.equals(undefined)
  })
  it('offers No season in the sheet, which reports the division to the league', async () => {
    const api = leagueClient()
    const into = opened()
    await mount(render(api, into, 'divisions'))
    await settle()
    await press('Create division')
    const none = button('No season')
    expect(none?.textContent).includes('Reports to Demo League directly.')
    await press('No season')
    expect(into.created).deep.equals([['division', undefined]])
    await press('Add division')
    await act(async () => {
      ;[...document.querySelectorAll<HTMLElement>('[role="button"]')]
        .filter(node => node.getAttribute('aria-label') === 'No season')
        .at(-1)!
        .click()
    })
    expect(into.links).deep.equals([
      {
        subject: { kind: 'league', id: league.id },
        targetKind: 'division',
        relationship: 'parent',
        direction: 'children'
      }
    ])
  })
  it('makes a division with no season in a league with none', async () => {
    const api = leagueClient(async () => ({ seasons: [], more: false }))
    const into = opened()
    await mount(render(api, into, 'divisions'))
    await settle()
    await press('Create division')
    expect(text()).not.includes('Choose a season')
    expect(into.created).deep.equals([['division', undefined]])
    await press('Add division')
    expect(into.links).deep.equals([
      {
        subject: { kind: 'league', id: league.id },
        targetKind: 'division',
        relationship: 'parent',
        direction: 'children'
      }
    ])
  })
  it('offers every season in the sheet, past those the tabs have loaded', async () => {
    const asked: Paging[] = []
    const api = leagueClient(paged(numbered(1, 45)), asked)
    const into = opened()
    await mount(render(api, into, 'divisions'))
    await settle()
    asked.length = 0
    await press('Create division')
    await settle()
    expect(text()).includes('Choose a season')
    expect(labels(label => /^Season \d+$/.test(label))).length(45)
    // The tab has read them all.
    expect(asked).deep.equals([])
    await press('Season 45')
    expect(into.created).deep.equals([['division', 'szn_45']])
  })
  it('makes nothing until the seasons are known: read first, or say they could not load', async () => {
    let fail = true
    let empty = false
    const api = leagueClient(async () => {
      if (fail) throw new Error('offline')
      return { seasons: empty ? [] : seasons, more: false }
    })
    const into = opened()
    await mount(render(api, into, 'divisions'))
    await settle()
    expect(text()).includes('The seasons could not load.')
    // A league with seasons, whose read failed: no division of its own, and
    // the tab's alert says why, once.
    await press('Create division')
    await settle()
    expect(alerts()).deep.equals(['The seasons could not load.'])
    expect(text()).not.includes('Choose a season')
    expect(into.created).deep.equals([])
    // Read again on the press: the sheet asks for the season.
    fail = false
    await press('Add division')
    await settle()
    expect(text()).not.includes('The seasons could not load. Retry.')
    expect(text()).includes('Choose a season')
    await press('Demo Fall')
    expect(into.links.map(link => link.seasonId)).deep.equals(['szn_fall'])
    // A read that answers none: the division makes its own.
    empty = true
    await press('Create division')
    await settle()
    expect(into.created).deep.equals([['division', undefined]])
  })
  it("clears the sheet's error once the seasons are known, and never repeats the tab's", async () => {
    let fail = true
    const api = leagueClient(async () => {
      if (fail) throw new Error('offline')
      return { seasons, more: false }
    })
    await mount(render(api, opened(), 'divisions'))
    await settle()
    await press('Add division')
    await settle()
    expect(alerts()).deep.equals(['The seasons could not load.'])
    // The tab's Retry makes them known: no alert is left.
    fail = false
    await press('Retry seasons')
    await settle()
    expect(alerts()).deep.equals([])
    expect(button('Open season Spring 2026')).not.equals(undefined)
  })
  it("says why the sheet did not open, until the tab's next good read", async () => {
    // The tab's own read is still out, so the sheet makes one, which fails.
    let fail = false
    const all = numbered(1, 45)
    const api = leagueClient(async paging => {
      if (fail) throw new Error('offline')
      fail = true
      return await new Promise<SeasonPage>(() => {})
    })
    await mount(page(api, detail, { initialTab: 'divisions' }))
    await settle()
    await press('Create division')
    await settle()
    expect(alerts()).deep.equals(['The seasons could not load. Retry.'])
    // A new detail reads the seasons again.
    api.seasons = async (_, asked = {}) => await paged(all)(asked)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          {page(api, { ...detail }, { initialTab: 'divisions' })}
        </ThemeProvider>
      )
    })
    await settle()
    expect(alerts()).deep.equals([])
  })
  it('says the seasons are loading while the sheet waits for them', async () => {
    let answer: (page: SeasonPage) => void = () => undefined
    let first = true
    const api = leagueClient(async () => {
      if (first) {
        first = false
        throw new Error('offline')
      }
      return await new Promise<SeasonPage>(resolve => {
        answer = resolve
      })
    })
    const into = opened()
    await mount(render(api, into, 'divisions'))
    await settle()
    await press('Create division')
    expect(text()).includes('Loading seasons…')
    expect(into.created).deep.equals([])
    // Closed before the answer: the answer opens nothing.
    await press('Cancel')
    await act(async () => {
      answer({ seasons: [], more: false })
    })
    await settle()
    expect(into.created).deep.equals([])
  })
  it('reviews a division row departure and cancels without applying it', async () => {
    const api = leagueClient()
    const asked: ParentAction[][] = []
    api.parentPreview = async actions => {
      asked.push(actions)
      return {
        actions,
        effects: actions,
        expected: {},
        explanation: ['Only management permissions change.']
      }
    }
    let writes = 0
    api.changeParents = async () => {
      writes++
    }
    await mount(render(api, opened(), 'divisions'))
    await settle()
    // Its team count, where its dates were: the season has them.
    expect(rowLeaf('1 team')).not.equals(undefined)
    await press('Leave Demo Spring from Demo League')
    expect(asked).length(1)
    expect(asked[0][0].child).deep.equals({
      kind: 'division',
      id: 'division_new'
    })
    await press('Cancel')
    expect(writes).equals(0)
  })
  it('keeps the relationship and hides management from a visitor', async () => {
    const api = leagueClient()
    api.group = async () => ({
      ...detail,
      canManage: false,
      canManagePeople: false,
      canSeePeople: false
    })
    await mount(render(api, opened(), 'divisions'))
    await settle()
    expect(button('People')).equals(undefined)
    expect(button('Add division')).equals(undefined)
    expect(button('Leave Demo Spring from Demo League')).equals(undefined)
    expect(button('Open Demo Spring')).not.equals(undefined)
  })
  it('reads its seasons again with each detail, as many as are loaded', async () => {
    const all = numbered(1, 60)
    const asked: Paging[] = []
    const api = leagueClient(paged(all), asked)
    await mount(page(api, detail))
    await settle()
    await press('See more seasons')
    await press('See more seasons')
    await settle()
    expect(labels(label => label.startsWith('Season '))).length(60)
    asked.length = 0
    // A season added since: GroupScreen's next read hands a new detail.
    all.unshift(
      season('szn_new', 'Summer 2027', '2027-06-01', '2027-08-31', [
        seasonDivision('division_new_summer', 'Demo Summer')
      ])
    )
    await act(async () => {
      root!.render(<ThemeProvider>{page(api, { ...detail })}</ThemeProvider>)
    })
    await settle()
    expect(asked).deep.equals([
      { limit: 50, offset: 0 },
      { limit: 10, offset: 50 }
    ])
    // The loaded length is kept, the new season first.
    const shown = labels(
      label => label.startsWith('Season ') || label.startsWith('Summer 2027')
    )
    expect(shown).length(60)
    expect(shown[0]).equals('Summer 2027, Summer 2027')
    await press('Divisions')
    await settle()
    expect(
      labels(label => label.startsWith('Open season ')).slice(0, 2)
    ).deep.equals(['Open season Summer 2027', 'Open season Season 1'])
  })
  it('says when the seasons could not load, inside the tab, and retries', async () => {
    let fail = true
    const api = leagueClient(async () => {
      if (fail) throw new Error('offline')
      return { seasons, more: false }
    })
    await mount(render(api))
    await settle()
    expect(text()).includes('The seasons could not load.')
    // The header and the other tabs are as they were.
    expect(text()).includes('Demo League')
    expect(button('Create season')).not.equals(undefined)
    await press('Divisions')
    expect(text()).includes('The seasons could not load.')
    expect(button('Create division')).not.equals(undefined)
    await press('Seasons')
    fail = false
    await press('Retry seasons')
    await settle()
    expect(text()).not.includes('The seasons could not load.')
    expect(button('Demo Fall, Fall 2025')).not.equals(undefined)
  })
  it('lists the divisions with no season under the error when the seasons could not load, and the seasons once they do', async () => {
    let fail = true
    const api = leagueClient(async () => {
      if (fail) throw new Error('offline')
      return {
        seasons: [
          season('szn_2027', 'Spring 2027', '2027-03-08', '2027-06-30', [
            seasonDivision('division_12u', '12U', 1)
          ])
        ],
        more: false
      }
    })
    const mixed = asGroupDetail({
      ...detail,
      children: [
        ...Array.from({ length: 21 }, (_, index) =>
          division(
            `division_clinic_${index}`,
            `Clinic ${index + 1}`,
            '2026-09-01',
            '2026-11-30'
          )
        ),
        division('division_12u', '12U', '2027-03-08', '2027-06-30', {
          id: 'szn_2027',
          name: 'Spring 2027'
        })
      ]
    })
    await mount(page(api, mixed, { initialTab: 'divisions' }))
    await settle()
    const rows = (): string[] => labels(label => label.startsWith('Open '))
    expect(alerts()).deep.equals(['The seasons could not load.'])
    expect(text()).not.includes('Loading…')
    expect(rows()).length(20)
    expect(rows()[0]).equals('Open Clinic 1')
    // One in a season the page could not read is not passed off as having none.
    expect(rows()).not.includes('Open 12U')
    await press('See more')
    await settle(400)
    expect(rows()).length(21)
    fail = false
    await press('Retry seasons')
    await settle(600)
    expect(alerts()).deep.equals([])
    expect(rows()).length(23)
    expect(rows().slice(0, 3)).deep.equals([
      'Open season Spring 2027',
      'Open 12U',
      'Open Clinic 1'
    ])
  })
  it('lists each division once, where the league now has it, when the seasons fail to load after a change', async () => {
    let fail = false
    const read = [
      season('szn_2027', 'Spring 2027', '2027-03-08', '2027-06-30', [
        seasonDivision('division_12u', '12U'),
        seasonDivision('division_10u', '10U'),
        seasonDivision('division_gone', 'Gone')
      ]),
      season('szn_2025', 'Fall 2025', '2025-09-01', '2025-11-30')
    ]
    const api = leagueClient(async () => {
      if (fail) throw new Error('offline')
      return { seasons: read, more: false }
    })
    const spring = { id: 'szn_2027', name: 'Spring 2027' }
    const at = (
      id: string,
      name: string,
      into: { id: string; name: string } | null
    ): PublicGroup => division(id, name, '2027-03-08', '2027-06-30', into)
    const before = asGroupDetail({
      ...detail,
      children: [
        at('division_12u', '12U', spring),
        at('division_10u', '10U', spring),
        at('division_gone', 'Gone', spring),
        at('division_majors', 'Majors', null)
      ]
    })
    const rows = (): string[] => labels(label => label.startsWith('Open '))
    await mount(page(api, before, { initialTab: 'divisions' }))
    await settle()
    expect(rows()).deep.equals([
      'Open season Spring 2027',
      'Open 12U',
      'Open 10U',
      'Open Gone',
      'Open Majors',
      'Open season Fall 2025'
    ])
    // 12U out of its season, Majors into it, 10U into the other, and Gone out
    // of the league; the league's read answers and the seasons' fails.
    fail = true
    const after = {
      ...before,
      children: [
        at('division_12u', '12U', null),
        at('division_10u', '10U', { id: 'szn_2025', name: 'Fall 2025' }),
        at('division_majors', 'Majors', spring)
      ]
    }
    await act(async () => {
      root!.render(
        <ThemeProvider>
          {page(api, after, { initialTab: 'divisions' })}
        </ThemeProvider>
      )
    })
    await settle(600)
    expect(alerts()).deep.equals(['The seasons could not load.'])
    expect(rows()).deep.equals([
      'Open season Spring 2027',
      'Open 10U',
      'Open 12U',
      'Open Majors',
      'Open season Fall 2025'
    ])
    // Retry puts each in its season.
    fail = false
    read[0] = season('szn_2027', 'Spring 2027', '2027-03-08', '2027-06-30', [
      seasonDivision('division_majors', 'Majors')
    ])
    read[1] = season('szn_2025', 'Fall 2025', '2025-09-01', '2025-11-30', [
      seasonDivision('division_10u', '10U')
    ])
    await press('Retry seasons')
    await settle(600)
    expect(rows()).deep.equals([
      'Open season Spring 2027',
      'Open Majors',
      'Open 12U',
      'Open season Fall 2025',
      'Open 10U'
    ])
  })
  it('says there are no divisions only once the seasons are read', async () => {
    const api = leagueClient(async () => {
      throw new Error('offline')
    })
    await mount(
      page(api, asGroupDetail({ ...detail, children: [] }), {
        initialTab: 'divisions'
      })
    )
    await settle()
    expect(alerts()).deep.equals(['The seasons could not load.'])
    expect(text()).not.includes('No divisions in this league yet.')
  })
  /** The league as the phone stored it, with a division since gone. */
  const stored = {
    ...detail,
    children: [
      ...detail.children,
      division('division_stored', 'Demo Stored', '2026-01-01', '2026-02-01')
    ]
  }
  it('paints what the phone stored for the league while its read is out, then the answer', async () => {
    const api = leagueClient()
    const asked: string[] = []
    api.cached = async <T,>(
      key: string,
      cleaner: (raw: unknown) => T
    ): Promise<T | undefined> => {
      asked.push(key)
      return key === `/leagues/${league.id}`
        ? cleaner(JSON.parse(JSON.stringify(stored)))
        : undefined
    }
    // Offline the read answers only at its deadline; here, when told to.
    let answer: (found: typeof detail) => void = () => {}
    api.group = async () =>
      await new Promise<typeof detail>(resolve => {
        answer = resolve
      })
    await mount(render(api, opened(), 'divisions'))
    expect(asked).deep.equals([`/leagues/${league.id}`])
    const words = text()
    expect(words).not.includes('Loading…')
    expect(words).includes('Demo League')
    expect(button('Open Demo Stored')).not.equals(undefined)
    await act(async () => {
      answer({
        ...detail,
        children: [
          division('division_owls', 'Demo Owls', '2026-01-01', '2026-02-01')
        ]
      })
    })
    await settle(400)
    expect(button('Open Demo Owls')).not.equals(undefined)
    expect(button('Open Demo Stored')).equals(undefined)
  })
  it('does not paint the stored league over an answer already shown', async () => {
    const api = leagueClient()
    let release: () => void = () => {}
    api.cached = async <T,>(
      _key: string,
      cleaner: (raw: unknown) => T
    ): Promise<T | undefined> => {
      await new Promise<void>(resolve => {
        release = resolve
      })
      return cleaner(JSON.parse(JSON.stringify(stored)))
    }
    api.group = async () => ({
      ...detail,
      children: [
        division('division_owls', 'Demo Owls', '2026-01-01', '2026-02-01')
      ]
    })
    await mount(render(api, opened(), 'divisions'))
    await act(async () => {
      release()
    })
    await settle(400)
    expect(button('Open Demo Owls')).not.equals(undefined)
    expect(button('Open Demo Stored')).equals(undefined)
  })
})

describe('a league’s People tab', () => {
  it('lists only its admins and staff, and opens a player’s page and anybody else’s profile', async () => {
    const api = new TeamStationClient({ baseUrl: '/api/v1' })
    api.group = async () => detail
    api.levelPeople = async (kind, id) => {
      expect([kind, id]).deep.equals(['league', league.id])
      return {
        people: [
          asRosterEntry({
            userId: userIdOfGumbo(201),
            gumboId: 201,
            shortName: 'Alfonso S',
            jersey: null,
            positions: [],
            isPlayer: true,
            role: 'member',
            // Nobody is listed for playing: Alfonso also coaches.
            section: 'staff',
            staffRoles: [],
            inheritedFrom: null
          }),
          asRosterEntry({
            userId: userIdOfGumbo(271),
            gumboId: 271,
            shortName: 'Leo G',
            jersey: null,
            positions: [],
            isPlayer: false,
            role: 'member',
            section: 'admin',
            staffRoles: [],
            inheritedFrom: null
          }),
          // A league lists no family and no spectators.
          ...(['family', 'spectator'] as const).map((section, i) =>
            asRosterEntry({
              userId: userIdOfGumbo(300 + i),
              gumboId: 300 + i,
              shortName: `Hidden ${section}`,
              jersey: null,
              positions: [],
              isPlayer: false,
              role: 'member',
              section,
              staffRoles: [],
              inheritedFrom: null
            })
          )
        ],
        manages: true,
        admin: true
      }
    }
    const players: unknown[] = []
    const persons: unknown[] = []
    const adds: unknown[] = []
    await mount(
      <GroupScreen
        client={api}
        groupRef={{ kind: 'league', id: league.id }}
        onAddPeople={group => {
          adds.push(group)
        }}
        initialTab="people"
        onOpen={() => {}}
        onCreate={() => {}}
        onSettings={() => {}}
        onLink={() => {}}
        onPrivate={() => {}}
        onOpenPlayer={(userId, name) => {
          players.push([userId, name])
        }}
        onOpenPerson={(group, userId) => {
          persons.push([group, userId])
        }}
      />
    )
    for (const name of ['Alfonso S', 'Leo G']) {
      const row = [
        ...document.querySelectorAll<HTMLElement>('[role="button"]')
      ].find(node => node.textContent?.includes(name) === true)
      expect(row, name).not.equals(undefined)
      await act(async () => {
        row!.click()
        await new Promise(resolve => setTimeout(resolve, 20))
      })
    }
    expect(players).deep.equals([[userIdOfGumbo(201), 'Alfonso S']])
    expect(persons).deep.equals([
      [{ kind: 'league', id: league.id }, userIdOfGumbo(271)]
    ])
    // No Players, Family or Spectators; Add Admin and Add Staff open the
    // league's Add People.
    for (const gone of ['PLAYERS', 'FAMILY', 'SPECTATORS', 'Hidden'])
      expect(document.body.textContent).not.includes(gone)
    expect(
      document.querySelector(
        `[role="button"][aria-label="Add Spectator to ${league.name}"]`
      )
    ).equals(null)
    for (const label of [
      `Add Admin to ${league.name}`,
      `Add Staff to ${league.name}`
    ]) {
      const add = document.querySelector<HTMLElement>(
        `[role="button"][aria-label="${label}"]`
      )
      expect(add, label).not.equals(null)
      await act(async () => {
        add!.click()
      })
    }
    expect(adds).deep.equals([
      { kind: 'league', id: league.id },
      { kind: 'league', id: league.id }
    ])
  })

  const leagueChats = (
    api: TeamStationClient,
    access: ChatAccess,
    initialTab?: string
  ): React.ReactElement => (
    <TestChatAge access={access}>
      <LeaguePage
        client={api}
        detail={detail}
        onOpen={() => {}}
        onCreate={() => {}}
        onSettings={() => {}}
        onLink={() => {}}
        onChanged={() => {}}
        initialTab={initialTab}
        chats={[{ id: 'cnv_league', title: 'League chat' }]}
        onOpenChat={() => {}}
      />
    </TestChatAge>
  )
  const settleAfter = async (action: () => void): Promise<void> => {
    await act(async () => {
      action()
      await new Promise(resolve => setTimeout(resolve, 20))
    })
  }
  const chatList = (): Element | null =>
    document.querySelector('[data-testid="entity-chat-list"]')

  it('always shows its Chats pill, and asks for the age sheet before listing chats', async () => {
    const api = leagueClient()
    await mount(leagueChats(api, 'ask'))
    expect(pillTabs().labels).includes('Chats')
    await settleAfter(() => {
      clickPill('Divisions')
    })
    await settleAfter(() => {
      clickPill('Chats')
    })
    expect(chatAgeSheet()).not.equals(null)
    expect(chatList()).equals(null)
    await settleAfter(() => {
      pressChatAge('close')
    })
    // Back where it was, and the kept Chats page leaves no sheet behind.
    expect(pillTabs().selected).equals('Divisions')
    expect(chatAgeSheet()).equals(null)
    await settleAfter(() => {
      clickPill('Chats')
    })
    expect(chatAgeSheet()).not.equals(null)
    await settleAfter(() => {
      pressChatAge('adult')
    })
    expect(chatAgeSheet()).equals(null)
    expect(pillTabs().selected).equals('Chats')
    expect(chatList()).not.equals(null)
  })

  it('sends a Chats address back to Seasons on Not Now, and under 13 shows only the notice', async () => {
    const api = leagueClient()
    await mount(leagueChats(api, 'ask', 'chats'))
    expect(chatAgeSheet()).not.equals(null)
    await settleAfter(() => {
      pressChatAge('close')
    })
    expect(pillTabs().selected).equals('Seasons')
    await act(async () => root?.unmount())
    document.body.replaceChildren()
    await mount(leagueChats(api, 'blocked'))
    expect(pillTabs().labels).includes('Chats')
    await settleAfter(() => {
      clickPill('Chats')
    })
    expect(document.body.textContent).includes('Chat Is for Ages 13 and Up')
    expect(document.querySelector('[data-testid="chat-age-adult"]')).equals(
      null
    )
    await settleAfter(() => {
      pressChatAge('ok')
    })
    expect(pillTabs().selected).equals('Seasons')
    expect(chatList()).equals(null)
  })
})
