import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { Profiler } from 'react'

import type {
  DivisionGame,
  DivisionSummary,
  HomeLists,
  TeamStationClient
} from '../../common/api'
import { asDivisionGame, asTeamSummary } from '../../common/api'
import { asPublicGroup } from '../../common/publicGroups'
import { onAndroid } from '../../test/androidFrames'
import {
  find,
  layOutAll,
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { NoticesProvider, ScreenNotices } from '../../test/screenNotices'
import { steadily } from '../../test/steadyClock'
import { initialsOf } from '../components/initials'
import { SCREENFUL } from '../components/useScreenful'
import { HOME_LIST_EXPANDED_KEY } from './homeListExpanded'
import { HomeScreen } from './HomeScreen'

/** A member division of Riverside LL, as `/me/home` serves it. */
function member(
  id: string,
  name: string,
  patch: Partial<DivisionSummary> = {}
): HomeLists['divisions'][number] {
  return {
    id,
    leagueId: 'lea_riverside',
    leagueName: 'Riverside LL',
    leaguePictureUrl: null,
    name,
    year: 2027,
    term: null,
    ageGroup: null,
    teams: 4,
    games: 0,
    videos: 0,
    logoUrl: null,
    season: null,
    endsOn: null,
    direct: true,
    source: 'member',
    ...patch
  }
}

function team(id: string, name: string): HomeLists['teams'][number] {
  return {
    ...asTeamSummary({
      id,
      name,
      shortName: null,
      logoPath: null,
      logoUrl: null,
      record: null,
      kind: 'full'
    }),
    direct: true,
    source: 'member'
  }
}

function game(id: string, away: string): DivisionGame {
  return asDivisionGame({
    id,
    homeTeamId: 'tem_home',
    awayTeamId: 'tem_away',
    homeTeamName: 'Bay Stars',
    awayTeamName: away,
    homeTeamExternal: false,
    awayTeamExternal: false,
    divisionId: 'sea_majors',
    startAt: '2026-05-20T17:00:00.000Z',
    venue: null,
    status: 'final',
    homeScore: 4,
    awayScore: 7,
    ingestStatus: 'done',
    videoCount: 0,
    durationSec: null,
    posterUrl: null,
    homeLogoUrl: null,
    awayLogoUrl: null,
    isLive: false,
    externalIds: [],
    exhibition: false,
    timezone: 'UTC',
    pendingApproval: false,
    pendingRequestId: null
  })
}

const SEASON_NAMES = [
  'Spring 2027',
  'Winter 2027',
  'Fall 2026',
  'Summer 2026',
  'Spring 2026',
  'Winter 2026',
  'Fall 2025'
]

/** Seven seasons of Riverside LL, one division of the user's in each. */
function sevenSeasons(): HomeLists['divisions'] {
  return SEASON_NAMES.map((name, index) =>
    member(`sea_${index}`, `Majors ${index}`, {
      season: { id: `szn_${index}`, name }
    })
  )
}

/** The seasons `/me/home` serves with these divisions, in their order. */
function seasonsOf(
  divisions: HomeLists['divisions'] = []
): NonNullable<HomeLists['seasons']> {
  const held = divisions.flatMap(({ source, season }) =>
    source === 'follow' || season == null ? [] : [season]
  )
  return held
    .filter((one, index) => held.findIndex(({ id }) => id === one.id) === index)
    .map(({ id, name }) => ({
      id,
      name,
      leagueId: 'lea_riverside',
      leagueName: 'Riverside LL',
      leaguePictureUrl: null,
      divisions: held.filter(one => one.id === id).length
    }))
}

/** Home on a client whose answers a test changes, and the notice that reads them again. */
async function home(first: Partial<HomeLists>): Promise<{
  answer: (next: Partial<HomeLists>) => void
  recent: (next: DivisionGame | null) => void
  refresh: () => Promise<void>
  seasons: string[]
  groups: Array<{ kind: string; id: string }>
  slid: () => string[]
  moves: () => string[][]
}> {
  const answered = (given: Partial<HomeLists>): HomeLists => ({
    teams: [],
    seasons: seasonsOf(given.divisions),
    divisions: [],
    leagues: [],
    ...given
  })
  let lists = answered(first)
  let newest: DivisionGame | null = null
  const opened: string[] = []
  const groups: Array<{ kind: string; id: string }> = []
  const client = {
    home: async () => lists,
    cached: async () => undefined,
    guardedPlayers: async () => [],
    recentGame: async () => newest,
    liveNow: async () => [],
    game: async (gameId: string) => ({ id: gameId, videos: [] }),
    playback: async () => ({ url: null })
  } as unknown as TeamStationClient
  const notices = new ScreenNotices()
  const slid = new Set<string>()
  const moves: string[][] = []
  const drawn = (): void => {
    const keys = sliding()
    if (keys.length > 0) moves.push(keys)
    for (const key of keys) slid.add(key)
  }
  await mount(
    <NoticesProvider notices={notices}>
      <Profiler id="home" onRender={drawn}>
        <HomeScreen
          client={client}
          now={() => Date.parse('2026-05-20T18:00:00.000Z')}
          onOpenTeam={() => undefined}
          onOpenDivision={() => undefined}
          onOpenGame={() => undefined}
          onCreateGroup={() => undefined}
          onOpenGroup={ref => groups.push(ref)}
          onOpenSeason={id => opened.push(id)}
        />
      </Profiler>
    </NoticesProvider>
  )
  return {
    answer: next => {
      lists = answered(next)
    },
    recent: next => {
      newest = next
    },
    refresh: async () => {
      await notices.changed()
      await settle(0)
    },
    seasons: opened,
    groups,
    slid: () => {
      const keys = [...slid].sort()
      slid.clear()
      return keys
    },
    // The rows given a move, in the order drawn, for each such commit.
    moves: () => moves
  }
}

/** The rows on show, by label, that are not on their way out. */
function rowsOn(): string[] {
  return [...document.querySelectorAll<HTMLElement>('[role="button"]')]
    .filter(node => node.closest('[aria-hidden="true"]') == null)
    .map(node => node.getAttribute('aria-label') ?? '')
}

/**
 * The keys of the rows the render just committed gives a move of their own.
 * Only the render that reorders them does: a later one no longer has it.
 */
function sliding(): string[] {
  const keys: string[] = []
  const walk = (fiber: Fiber | null): void => {
    for (let at = fiber; at != null; at = at.sibling) {
      const props = at.memoizedProps
      if (at.key != null && props?.shown != null && props.layout != null)
        // React marks the key of a child its parent lists again.
        keys.push(at.key.replace(/^\.\$/, ''))
      walk(at.child)
    }
  }
  for (const node of document.querySelectorAll('body *')) {
    const name = Object.keys(node).find(key =>
      key.startsWith('__reactContainer$')
    )
    if (name == null) continue
    const root = (node as unknown as Record<string, Fiber>)[name]
    walk(root.stateNode.current)
  }
  return keys
}

interface Fiber {
  key: string | null
  memoizedProps: Record<string, unknown> | null
  child: Fiber | null
  sibling: Fiber | null
  stateNode: { current: Fiber }
}

describe('Home Seasons section', () => {
  afterEach(async () => {
    await unmount()
    window.localStorage.removeItem(HOME_LIST_EXPANDED_KEY)
  })

  it('draws Seasons above Divisions only when a division the user is in has a season', async () => {
    const page = await home({
      divisions: [
        member('sea_10u', '10U'),
        {
          ...asPublicGroup({
            id: 'sea_followed',
            kind: 'division',
            name: 'Followed',
            imageUrl: null,
            locality: null,
            season: { id: 'szn_followed', name: 'Followed Season' }
          }),
          direct: true,
          source: 'follow'
        }
      ]
    })
    expect(text()).includes('DIVISIONS')
    // A followed division's season is no season of the user's.
    expect(text()).not.includes('SEASONS')
    expect(find('Followed Season, 1 division')).equals(undefined)
    page.answer({
      divisions: [
        member('sea_majors', 'Majors', {
          season: { id: 'szn_spring', name: 'Spring 2027' }
        }),
        member('sea_minors', 'Minors', {
          season: { id: 'szn_spring', name: 'Spring 2027' }
        }),
        member('sea_10u', '10U')
      ],
      leagues: [
        {
          ...asPublicGroup({
            id: 'lea_riverside',
            kind: 'league',
            name: 'Riverside LL',
            imageUrl: null,
            locality: null
          }),
          direct: true,
          source: 'member'
        }
      ]
    })
    await page.refresh()
    const shown = text()
    expect(shown.indexOf('SEASONS')).greaterThan(-1)
    expect(shown.indexOf('SEASONS')).lessThan(shown.indexOf('DIVISIONS'))
    const row = find('Spring 2027, 2 divisions')
    expect(row, 'season row').not.equals(undefined)
    // Its emblem is the league's: drawn with the league's initials.
    const initials = initialsOf('Riverside LL')
    expect(initials).not.equals(initialsOf('Spring 2027'))
    expect(row!.textContent!.startsWith(`${initials}Spring 2027`)).equals(true)
    // Seasons are made in their league: no add action on Home.
    expect(find('Create Season')).equals(undefined)
    await press('Spring 2027, 2 divisions')
    expect(page.seasons).deep.equals(['szn_spring'])
    // The rows below it open their own groups.
    await press('Minors, Spring 2027')
    await press('Riverside LL')
    expect(page.groups).deep.equals([
      { kind: 'division', id: 'sea_minors' },
      { kind: 'league', id: 'lea_riverside' }
    ])
  })

  it('lists the seasons in the order the server sent, whatever the divisions’', async () => {
    const divisions = sevenSeasons().slice(0, 3)
    await home({ divisions, seasons: seasonsOf(divisions).reverse() })
    expect(
      rowsOn().filter(label => label.endsWith(', 1 division'))
    ).deep.equals([
      'Fall 2026, 1 division',
      'Winter 2027, 1 division',
      'Spring 2027, 1 division'
    ])
  })

  it('slides the rows a new order moves, and none as a season joins', async () => {
    const restore = preferMotion(false)
    try {
      const divisions = sevenSeasons().slice(0, 3)
      const seasons = seasonsOf(divisions)
      const page = await home({ divisions, seasons })
      page.slid()
      // The last one's first day moved past the others'.
      const moved = [seasons[2], seasons[0], seasons[1]]
      page.answer({ divisions, seasons: moved })
      await page.refresh()
      expect(
        rowsOn().filter(label => label.endsWith(', 1 division'))
      ).deep.equals(moved.map(({ name }) => `${name}, 1 division`))
      expect(page.slid()).deep.equals(seasons.map(({ id }) => id).sort())
      const joined = sevenSeasons().slice(0, 4)
      page.answer({
        divisions: joined,
        seasons: [...moved, seasonsOf(joined)[3]]
      })
      await page.refresh()
      expect(find('Summer 2026, 1 division')).not.equals(undefined)
      expect(page.slid()).deep.equals([])
    } finally {
      restore()
    }
  })

  it('draws each season row on the card’s own colour, so one that passes another covers it', async () => {
    const divisions = sevenSeasons().slice(0, 2)
    await home({ divisions, seasons: seasonsOf(divisions) })
    const labels = rowsOn().filter(label => label.endsWith(', 1 division'))
    expect(labels).length(2)
    for (const label of labels) {
      const row = find(label)!
      const other = find(labels.find(name => name !== label)!)!
      const grounds: string[] = []
      for (
        let box: HTMLElement | null = row.parentElement;
        box != null && !box.contains(other);
        box = box.parentElement
      )
        grounds.push(getComputedStyle(box).backgroundColor)
      expect(
        grounds.filter(ground => !/^$|transparent|, 0\)$/.test(ground)),
        label
      ).length(1)
    }
  })

  it('on Android, draws the old order once more with the slide, then the new one', async () => {
    const restore = preferMotion(false)
    let android: ReturnType<typeof onAndroid> | undefined
    try {
      const divisions = sevenSeasons().slice(0, 3)
      const seasons = seasonsOf(divisions)
      // Before the page is drawn: `Screen` holds its content otherwise there.
      android = onAndroid()
      const page = await home({ divisions, seasons })
      await android.frame()
      const was = seasons.map(({ id }) => id)
      page.answer({ divisions, seasons: [seasons[2], seasons[0], seasons[1]] })
      expect(page.moves()).deep.equals([])
      await page.refresh()
      expect(page.moves()).deep.equals([was])
      await android.frame()
      expect(page.moves()).deep.equals([was, [was[2], was[0], was[1]]])
    } finally {
      android?.restore()
      restore()
    }
  })

  it('shows five seasons and More with seven; More shows all and Less five, kept apart from Divisions', async () => {
    const restore = preferMotion(false)
    try {
      await home({ divisions: sevenSeasons() })
      const seasonRows = (): string[] =>
        rowsOn().filter(label =>
          SEASON_NAMES.some(name => label.startsWith(`${name},`))
        )
      expect(seasonRows()).deep.equals(
        SEASON_NAMES.slice(0, 5).map(name => `${name}, 1 division`)
      )
      expect(find('More seasons')).not.equals(undefined)
      await press('More seasons')
      await settle(0)
      expect(seasonRows()).length(7)
      expect(
        JSON.parse(window.localStorage.getItem(HOME_LIST_EXPANDED_KEY)!)
      ).deep.include({ seasonList: true, divisions: false })
      // Divisions keep their own window.
      expect(find('More divisions')).not.equals(undefined)
      await layOutAll()
      await press('Less seasons')
      // The rows past five collapse out, then leave.
      expect(seasonRows()).length(5)
      await settle(400)
      expect(text()).not.includes('Fall 2025')
      expect(find('More seasons')).not.equals(undefined)
    } finally {
      restore()
    }
  })

  it(
    'grows a row a refresh adds in, and collapses one a refresh takes away before it leaves',
    steadily(async () => {
      const restore = preferMotion(false)
      try {
        const page = await home({
          divisions: [
            member('sea_majors', 'Majors', {
              season: { id: 'szn_spring', name: 'Spring 2027' }
            })
          ]
        })
        page.answer({
          divisions: [
            member('sea_majors', 'Majors', {
              season: { id: 'szn_spring', name: 'Spring 2027' }
            }),
            member('sea_fall', 'Fall Majors', {
              season: { id: 'szn_fall', name: 'Fall 2026' }
            })
          ]
        })
        await page.refresh()
        expect(find('Fall 2026, 1 division')).not.equals(undefined)
        await layOutAll()
        page.answer({
          divisions: [
            member('sea_majors', 'Majors', {
              season: { id: 'szn_spring', name: 'Spring 2027' }
            })
          ]
        })
        await page.refresh()
        const going = find('Fall 2026, 1 division')
        expect(going?.closest('[aria-hidden="true"]')).not.equals(null)
        await settle(400)
        expect(find('Fall 2026, 1 division')).equals(undefined)
        expect(find('Spring 2027, 1 division')).not.equals(undefined)
      } finally {
        restore()
      }
    })
  )

  it('grows a screenful of a long list with More, the rest standing below, and draws a kept choice whole', async () => {
    const restore = preferMotion(false)
    try {
      const divisions = Array.from({ length: 60 }, (_, index) =>
        member(`sea_${index}`, `Majors ${index}`)
      )
      await home({ divisions })
      const drawn = (): number =>
        rowsOn().filter(label => label.startsWith('Majors ')).length
      expect(drawn()).equals(5)
      await press('More divisions')
      // The five there, and a screenful that grows in below them.
      expect(drawn()).equals(5 + SCREENFUL)
      await settle(400)
      expect(drawn()).equals(60)
      await unmount()
      // Expanded when last here: its rows come with the section, all at once.
      await home({ divisions })
      expect(drawn()).equals(60)
    } finally {
      restore()
    }
  })

  it('draws a Following badge in one slot, and slides it away when the follow becomes a role', async () => {
    const restore = preferMotion(false)
    try {
      const followed = {
        ...asPublicGroup({
          id: 'tem_hawks',
          kind: 'team',
          name: 'Hawks',
          imageUrl: null,
          locality: null
        }),
        direct: true,
        source: 'follow' as const
      }
      const page = await home({ teams: [followed] })
      const slot = (): HTMLElement | null =>
        find('Hawks')!.querySelector<HTMLElement>('[data-testid="slide-slot"]')
      const first = slot()
      expect(first?.style.width).equals('auto')
      await layOutAll()
      // Laid out, it is the slot it was, still as wide as its badge.
      expect(slot()).equals(first)
      expect(first?.style.width).equals('auto')
      page.answer({ teams: [team('tem_hawks', 'Hawks')] })
      await page.refresh()
      expect(find('Hawks')!.textContent).includes('Following')
      expect(slot()).equals(first)
      expect(first?.getAttribute('aria-hidden')).equals('true')
      await settle(400)
      expect(find('Hawks')!.textContent).not.includes('Following')
      // Back, its slot has room to spare over the 300 it was laid out at.
      page.answer({ teams: [followed] })
      await page.refresh()
      await settle(400)
      expect(find('Hawks')!.textContent).includes('Following')
      expect(parseFloat(slot()!.style.width)).greaterThan(300)
    } finally {
      restore()
    }
  })

  it('draws the Recent game in its own section, shown with a game, keyed on it, and collapsed without one', async () => {
    const restore = preferMotion(false)
    try {
      const page = await home({ teams: [team('tem_hawks', 'Alta Hawks')] })
      expect(text()).not.includes('RECENT GAME')
      page.recent(game('gam_one', 'Alta Hawks'))
      await page.refresh()
      expect(text()).includes('RECENT GAME')
      expect(
        document.querySelector('[data-testid="recent-game-gam_one"]')
      ).not.equals(null)
      // Another game takes the card's place through the keyed fade.
      page.recent(game('gam_two', 'River Owls'))
      await page.refresh()
      expect(
        document.querySelector('[data-testid="recent-game-gam_two"]')
      ).not.equals(null)
      expect(text()).includes('River Owls')
      await layOutAll()
      // Grown whole, or it would leave from the little it has grown to.
      await settle(400)
      page.recent(null)
      await page.refresh()
      // It collapses out, then is gone.
      const heading = [...document.querySelectorAll('[aria-hidden="true"]')]
      expect(
        heading.some(node => node.textContent?.includes('RECENT GAME') === true)
      ).equals(true)
      await settle(400)
      expect(text()).not.includes('RECENT GAME')
    } finally {
      restore()
    }
  })

  it('gives the empty hero’s cards way to the trailing ones, and lets a card go once the user has its kind', async () => {
    const restore = preferMotion(false)
    try {
      const page = await home({})
      for (const kind of ['League', 'Division', 'Team'])
        expect(text()).includes(`Create ${kind}`)
      page.answer({ teams: [team('tem_hawks', 'Alta Hawks')] })
      await page.refresh()
      await settle(400)
      // The hero gave way: two trailing cards below Your teams.
      expect(text()).includes('YOUR TEAMS')
      const cards = (): string[] =>
        [...document.querySelectorAll<HTMLElement>('[role="button"]')]
          .filter(node => node.closest('[aria-hidden="true"]') == null)
          .map(node => node.textContent ?? '')
          // A card carries its description; a header's Create does not.
          .filter(
            words =>
              /^Create (League|Division|Team)/.test(words) && words.length > 40
          )
      expect(cards()).length(2)
      await layOutAll()
      page.answer({
        teams: [team('tem_hawks', 'Alta Hawks')],
        divisions: [member('sea_10u', '10U')]
      })
      await page.refresh()
      // The Division card collapses out, drawn as it was and read by no one.
      const going = [...document.querySelectorAll('[aria-hidden="true"]')]
      expect(
        going.some(
          node => node.textContent?.startsWith('Create Division') === true
        )
      ).equals(true)
      expect(cards()).length(1)
      await settle(400)
      // Gone once its Reveal reports it gone.
      expect(
        [...document.querySelectorAll('[aria-hidden="true"]')].some(
          node => node.textContent?.startsWith('Create Division') === true
        )
      ).equals(false)
      expect(cards()).length(1)
      expect(cards()[0].startsWith('Create League')).equals(true)
    } finally {
      restore()
    }
  })
})
