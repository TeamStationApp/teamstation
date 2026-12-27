import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { GroupRef } from '../../common/groupCreation'
import {
  asSeasonDetail,
  asSeasonSummary,
  type SeasonDetail,
  type SeasonDivision,
  type SeasonSummary
} from '../../common/seasons'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import { onAndroid } from '../../test/androidFrames'
import { copyOf, opacityThrough } from '../../test/fadingCopy'
import { propsAbove, propsOf } from '../../test/fiberProps'
import { preferMotion } from '../../test/gameFormDom'
import { heroRow } from '../../test/heroRow'
import { layOutInside } from '../../test/miniLayout'
import { Reveal, type RevealProps } from '../components/Reveal'
import { SceneShownProvider } from '../components/sceneShown'
import { EXIT_MS } from '../components/stateMotion'
import { ThemeProvider } from '../theme/ThemeContext'
import type { GroupLinkChoice } from './GroupScreen'
import { SeasonScreen } from './SeasonScreen'

let root: Root | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.replaceChildren()
})

const settle = async (ms = 20): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
const text = (): string => document.body.textContent ?? ''
function button(label: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
    node => (node.getAttribute('aria-label') ?? node.textContent) === label
  )
}
/**
 * Ends every web modal animation: a sheet kept drawn while hidden leaves the
 * page once its way out has played, which the test DOM never plays.
 */
async function animationsEnd(): Promise<void> {
  await act(async () => {
    for (const node of document.body.querySelectorAll('div'))
      for (const name of ['animationend', 'webkitAnimationEnd'])
        node.dispatchEvent(new window.Event(name, { bubbles: true }))
  })
}
async function press(label: string): Promise<void> {
  const node = button(label)
  expect(node, label).not.equals(undefined)
  await act(async () => {
    node!.click()
  })
  await settle()
  await animationsEnd()
  if (label.toLowerCase().includes('sort')) await faded()
}
/**
 * Long enough, with Reduce Motion, for the list to fade out and back in with
 * its grips, and for the header's old pills to have gone.
 */
async function faded(): Promise<void> {
  // A scope for each half: what the first half sets is drawn as it closes.
  await settle(130)
  await settle(130)
}
/** The grips on show: Sort's, which have width only while it is on. */
const grips = (): Element[] =>
  [...document.querySelectorAll('[data-roster-grip]')].filter(
    node => node.closest('[aria-hidden="true"]') == null
  )
/** The labels shown, in page order, that start with `start`. */
const labelled = (start: string): string[] =>
  [...document.querySelectorAll('[aria-label]')]
    .map(node => node.getAttribute('aria-label')!)
    .filter(label => label.startsWith(start))

/** In Sort mode, lifts the row at `index`, moves it by `keys`, and drops it. */
async function sortKeys(index: number, keys: string[]): Promise<void> {
  const row = document.querySelector<HTMLElement>(
    `[data-roster-target="division-${index}"]`
  )!
  for (const name of [' ', ...keys, 'Enter'])
    await act(async () => {
      row.dispatchEvent(
        new window.KeyboardEvent('keydown', { key: name, bubbles: true })
      )
    })
}

const league = { id: 'lea_demo', name: 'Demo League', logoUrl: null }
const division = (id: string, name: string, teams = 0): SeasonDivision => ({
  id,
  name,
  logoUrl: null,
  leaguePictureUrl: null,
  teams
})
const spring = (divisions: SeasonDivision[], canManage = true): SeasonDetail =>
  asSeasonDetail({
    id: 'szn_spring',
    name: 'Spring 2027',
    startsOn: '2027-03-01',
    endsOn: '2027-05-31',
    timezone: 'UTC',
    leagueId: league.id,
    divisions,
    league,
    canManage
  })
const summary = (
  id: string,
  name: string,
  endsOn: string,
  divisions: SeasonDivision[] = []
): SeasonSummary =>
  asSeasonSummary({
    id,
    name,
    startsOn: `${endsOn.slice(0, 4)}-01-01`,
    endsOn,
    timezone: 'UTC',
    leagueId: league.id,
    divisions
  })

interface Fake {
  client: TeamStationClient
  reads: number
  calls: unknown[][]
  shown: SeasonDetail
  fail: { read: boolean; change: boolean; seasons: boolean }
}
/** A server holding the season `shown`, and the league's `others`. */
function fake(
  shown: SeasonDetail,
  others: SeasonSummary[] = [],
  pageSize = 50,
  /** The league's divisions with no season: name and start date. */
  loose: Array<{ id: string; name: string; startsOn: string | null }> = []
): Fake {
  const f: Fake = {
    client: undefined as unknown as TeamStationClient,
    reads: 0,
    calls: [],
    shown,
    fail: { read: false, change: false, seasons: false }
  }
  const all = [...others, { ...shown }]
  const change = (
    call: unknown[],
    answer: () => SeasonDetail
  ): SeasonDetail => {
    f.calls.push(call)
    if (f.fail.change) throw new Error('The season is busy')
    f.shown = answer()
    return f.shown
  }
  f.client = {
    // The league read: every division, with its season and dates.
    group: async (ref: GroupRef) => {
      expect(ref).deep.equals({ kind: 'league', id: league.id })
      return {
        children: [
          ...all.flatMap(one =>
            one.divisions.map(row => ({
              id: row.id,
              kind: 'division',
              name: row.name,
              startsOn: one.startsOn,
              endsOn: one.endsOn,
              season: { id: one.id, name: one.name }
            }))
          ),
          ...loose.map(row => ({
            ...row,
            kind: 'division',
            endsOn: null,
            season: null
          }))
        ]
      }
    },
    season: async (id: string) => {
      f.reads++
      if (f.fail.read) throw new Error('No such season')
      expect(id).equals('szn_spring')
      return f.shown
    },
    seasons: async (
      leagueId: string,
      page: { limit?: number; offset?: number } = {}
    ) => {
      f.calls.push(['seasons', leagueId, page])
      if (f.fail.seasons) throw new Error('Seasons offline')
      const offset = page.offset ?? 0
      return {
        seasons: all.slice(
          offset,
          offset + Math.min(page.limit ?? 20, pageSize)
        ),
        more: offset + pageSize < all.length
      }
    },
    sortSeasonDivisions: async (id: string, ids: string[]) =>
      change(['sort', id, ids], () => {
        // As the server does: every division of the season, once.
        const held = f.shown.divisions.map(row => row.id)
        if (
          new Set(ids).size !== ids.length ||
          ids.length !== held.length ||
          ids.some(one => !held.includes(one))
        )
          throw new Error('List every division of this season once')
        return {
          ...f.shown,
          divisions: ids.map(one =>
            f.shown.divisions.find(row => row.id === one)!
          )
        }
      }),
    copySeasonDivisions: async (id: string, from: string, key: string) =>
      change(['copy', id, from, key], () => ({
        ...f.shown,
        divisions: [
          ...f.shown.divisions,
          ...all
            .find(one => one.id === from)!
            .divisions.map(row => ({
              ...row,
              id: `${row.id}_copy${f.calls.length}`,
              teams: 0
            }))
        ]
      })),
    updateGroup: async (ref: GroupRef, fields: unknown) => {
      change(['move', ref, fields], () => ({
        ...f.shown,
        divisions: [
          ...f.shown.divisions,
          ...all.flatMap(one => one.divisions).filter(row => row.id === ref.id)
        ]
      }))
      return {}
    }
  } as unknown as TeamStationClient
  return f
}

interface Moves {
  leagues: GroupRef[]
  divisions: GroupRef[]
  settings: string[]
  creates: Array<[GroupRef, string]>
  links: GroupLinkChoice[]
  schedulers: Array<[GroupRef, string]>
  players: string[]
  programs: Array<[string, GroupRef, string]>
}
function screen(
  f: Fake,
  moves: Moves,
  shown = true,
  scheduler = true
): React.ReactElement {
  return (
    <ThemeProvider>
      <SceneShownProvider value={shown}>
        <SeasonScreen
          client={f.client}
          seasonId="szn_spring"
          onOpenLeague={ref => moves.leagues.push(ref)}
          onOpenDivision={ref => moves.divisions.push(ref)}
          onSettings={id => moves.settings.push(id)}
          onCreateDivision={(ref, id) => moves.creates.push([ref, id])}
          onLink={choice => moves.links.push(choice)}
          onPlayers={id => moves.players.push(id)}
          onAssessments={(ref, id) =>
            moves.programs.push(['assessments', ref, id])
          }
          onDrafts={(ref, id) => moves.programs.push(['drafts', ref, id])}
          onAutoScheduler={
            scheduler
              ? (ref, id) => moves.schedulers.push([ref, id])
              : undefined
          }
        />
      </SceneShownProvider>
    </ThemeProvider>
  )
}
async function mount(f: Fake, shown = true, scheduler = true): Promise<Moves> {
  const moves: Moves = {
    leagues: [],
    divisions: [],
    settings: [],
    creates: [],
    links: [],
    schedulers: [],
    players: [],
    programs: []
  }
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(screen(f, moves, shown, scheduler))
  })
  await settle()
  return moves
}

/** The "No divisions yet" card's `Reveal`, and the list's. */
function emptyAndList(): { empty: RevealProps; list: RevealProps } {
  const reveals = propsOf<RevealProps>(Reveal)
  return {
    empty: reveals.find(props => props.testID === 'season-no-divisions')!,
    list: reveals.find(props => props.testID === 'season-divisions')!
  }
}
const revealsAbove = (node: Element): RevealProps[] =>
  propsAbove<RevealProps>(node, Reveal)
/** Shows the screen again, so it reads the season again. */
async function showAgain(f: Fake): Promise<void> {
  const moves: Moves = {
    leagues: [],
    divisions: [],
    settings: [],
    creates: [],
    links: [],
    schedulers: [],
    players: [],
    programs: []
  }
  await act(async () => {
    root!.render(screen(f, moves, false))
  })
  await act(async () => {
    root!.render(screen(f, moves, true))
  })
}

const AUTO_SCHEDULER = 'Auto-Scheduler, Fields, division settings and schedules'
const PLAYERS = 'Players, On a team or added to the season'

describe('the Season screen', () => {
  it('reads when first shown and again each time it is shown again', async () => {
    const f = fake(spring([division('sea_c', 'C')]))
    const moves = await mount(f, false)
    // Mounted beneath another screen, it still has its first read.
    expect(f.reads).equals(1)
    f.shown = spring([division('sea_c', 'C'), division('sea_b', 'B')])
    await act(async () => {
      root!.render(screen(f, moves, true))
    })
    await settle()
    expect(f.reads).equals(2)
    expect(labelled('Open ')).deep.equals(['Open C', 'Open B'])
  })

  it('shows its name, dates and league, a gear for its admins, and its divisions', async () => {
    const f = fake(spring([division('sea_c', 'C', 2), division('sea_b', 'B')]))
    const moves = await mount(f)
    expect(text())
      .includes('Spring 2027')
      .and.includes(seasonPeriodLabel('2027-03-01', '2027-05-31'))
      .and.includes('PARENT LEAGUE')
    await press('Season settings')
    expect(moves.settings).deep.equals(['szn_spring'])
    await press('Demo League')
    expect(moves.leagues).deep.equals([{ kind: 'league', id: league.id }])
    // Each division by name alone: the season is the screen's.
    expect(labelled('Open ')).deep.equals(['Open C', 'Open B'])
    expect(button('Open C')!.textContent).not.includes('Spring 2027')
    await press('Open B')
    expect(moves.divisions).deep.equals([{ kind: 'division', id: 'sea_b' }])
    // The league's Auto-Scheduler, after the divisions.
    const row = button(AUTO_SCHEDULER)!
    expect(
      button('Open B')!.compareDocumentPosition(row) &
        window.Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    // Its players stand between the two.
    const players = button(PLAYERS)!
    const { DOCUMENT_POSITION_FOLLOWING: after } = window.Node
    expect(
      button('Open B')!.compareDocumentPosition(players) & after
    ).not.equals(0)
    expect(players.compareDocumentPosition(row) & after).not.equals(0)
    await press(PLAYERS)
    expect(moves.players).deep.equals(['szn_spring'])
    await press(AUTO_SCHEDULER)
    // On the season it was opened from.
    expect(moves.schedulers).deep.equals([
      [{ kind: 'league', id: league.id }, 'szn_spring']
    ])
  })

  it('offers a visitor no gear, no menu, no Sort, no Players and no Auto-Scheduler', async () => {
    await mount(
      fake(spring([division('sea_c', 'C'), division('sea_b', 'B')], false))
    )
    for (const gone of [
      'Season settings',
      'Add Division',
      'Sort divisions',
      PLAYERS,
      AUTO_SCHEDULER
    ])
      expect(button(gone), gone).equals(undefined)
    expect(labelled('Open ')).deep.equals(['Open C', 'Open B'])
  })

  it('eases Players and the Auto-Scheduler in and out as a re-read changes who may manage', async () => {
    const restore = preferMotion(false)
    const laid = layOutInside(() => document.body)
    const f = fake(spring([division('sea_c', 'C')]))
    await mount(f)
    await settle(300)
    const rows = [PLAYERS, AUTO_SCHEDULER].map(label => button(label)!)
    f.shown = { ...f.shown, canManage: false }
    await showAgain(f)
    for (const row of rows) {
      expect(row.isConnected).equals(true)
      const [reveal] = revealsAbove(row)
      expect([reveal.shown, reveal.still]).deep.equals([false, undefined])
      expect(row.closest('[inert]')).not.equals(null)
    }
    await settle(400)
    for (const row of rows) expect(row.isConnected).equals(false)
    f.shown = { ...f.shown, canManage: true }
    await showAgain(f)
    for (const label of [PLAYERS, AUTO_SCHEDULER])
      expect(revealsAbove(button(label)!)[0].shown).equals(true)
    laid.restore()
    restore()
  })

  it('ends with Player Assessments and Draft, each for whoever may open one', async () => {
    const opens = (assessments: boolean, drafts: boolean): SeasonDetail => ({
      ...spring([division('sea_c', 'C')]),
      canOpenAssessments: assessments,
      canOpenDrafts: drafts
    })
    const card = (): Element | null =>
      document.querySelector('[data-testid="season-programs"]')
    const closing = (): boolean =>
      revealsAbove(card()!).some(reveal => reveal.shown === false)
    const f = fake(opens(true, true))
    const moves = await mount(f)
    // The loading words, drawn over the page, have faded.
    await settle(300)
    const page = text()
    const at = ['Auto-Scheduler', 'Player Assessments', 'Draft'].map(row =>
      page.lastIndexOf(row)
    )
    expect(at).deep.equals([...at].sort((a, b) => a - b))
    expect(at[0]).greaterThan(-1)
    const rows = [...card()!.querySelectorAll('[role="button"]')]
    expect(rows.at(-1), 'the last row').equals(button('Draft'))
    expect(page.endsWith(card()!.textContent ?? '-'), 'the last card').equals(
      true
    )
    await press('Player Assessments')
    await press('Draft')
    expect(moves.programs).deep.equals([
      ['assessments', { kind: 'league', id: league.id }, 'szn_spring'],
      ['drafts', { kind: 'league', id: league.id }, 'szn_spring']
    ])
    // One row goes: the card stays, its other row in it.
    f.shown = opens(true, false)
    await showAgain(f)
    await settle(600)
    expect(button('Draft')).equals(undefined)
    expect(button('Player Assessments')).not.equals(undefined)
    expect(closing()).equals(false)
    // The last goes, and the card with it: one Reveal closes around both.
    f.shown = opens(false, false)
    await showAgain(f)
    await settle()
    expect(propsOf<RevealProps>(Reveal).at(-1)!.shown).equals(false)
    expect(card()).equals(null)
    // And opens again with its first.
    f.shown = opens(false, true)
    await showAgain(f)
    await settle(600)
    expect(closing()).equals(false)
    expect(button('Draft')).not.equals(undefined)
    expect(button('Player Assessments')).equals(undefined)
  })

  it('has neither row for somebody who may open none', async () => {
    await mount(fake(spring([division('sea_c', 'C')], false)))
    for (const gone of ['Player Assessments', 'Draft'])
      expect(button(gone), gone).equals(undefined)
    expect(document.querySelector('[data-testid="season-programs"]')).equals(
      null
    )
  })

  it('says when it has no divisions, and offers Sort only for two or more', async () => {
    const f = fake(spring([]))
    await mount(f, true, false)
    expect(text()).includes('No divisions yet')
    expect(button('Sort divisions')).equals(undefined)
    expect(button('Add Division')!.textContent).equals('Add Division')
    expect(button(AUTO_SCHEDULER)).equals(undefined)
  })

  it('cross-fades from loading to the season, and from a failure', async () => {
    const f = fake(spring([division('sea_c', 'C')]))
    let answer: () => void = () => undefined
    const read = f.client.season.bind(f.client)
    f.client.season = async id => {
      await new Promise<void>(resolve => {
        answer = resolve
      })
      return await read(id)
    }
    const leaf = (words: string): Element =>
      [...document.querySelectorAll('[dir="auto"]')].find(
        node => node.textContent === words
      )!
    await mount(f)
    const loading = leaf('Loading…')
    expect(copyOf(loading).leaving).equals(false)
    await act(async () => {
      answer()
    })
    expect(copyOf(loading).leaving).equals(true)
    // The page fades in whole, with the name's own copies in it.
    expect(opacityThrough(leaf('Spring 2027'))).lessThan(1)
    await settle(300)
    expect(opacityThrough(leaf('Spring 2027'))).equals(1)
    expect(text()).not.includes('Loading…')
  })

  it('fades a new name and new dates in where the old ones were, by a re-read', async () => {
    const f = fake(spring([division('sea_c', 'C')]))
    const moves = await mount(f)
    const leaf = (words: string): Element =>
      [...document.querySelectorAll('[dir="auto"]')].find(
        node => node.textContent === words
      )!
    const was = [
      'Spring 2027',
      seasonPeriodLabel('2027-03-01', '2027-05-31')
    ].map(leaf)
    await act(async () => {
      root!.render(screen(f, moves, false))
    })
    f.shown = { ...f.shown, name: 'Early Spring 2027', startsOn: '2027-02-01' }
    await act(async () => {
      root!.render(screen(f, moves))
    })
    const now = [
      'Early Spring 2027',
      seasonPeriodLabel('2027-02-01', '2027-05-31')
    ].map(leaf)
    for (const old of was) expect(copyOf(old).leaving).equals(true)
    for (const drawn of now) expect(copyOf(drawn).opacity).lessThan(1)
    expect(revealsAbove(now[0])[0].resizes).equals(true)
    await settle(300)
    for (const old of was) expect(old.isConnected).equals(false)
    for (const drawn of now) expect(copyOf(drawn).opacity).equals(1)
  })

  it('says why it could not load, and retries', async () => {
    const f = fake(spring([division('sea_c', 'C')]))
    f.fail.read = true
    await mount(f)
    expect(text()).includes('No such season')
    f.fail.read = false
    await press('Retry season')
    expect(labelled('Open ')).deep.equals(['Open C'])
  })

  it('shows a failed read again in the season’s place, with nothing to act on', async () => {
    const f = fake(spring([division('sea_c', 'C')]))
    const moves = await mount(f)
    expect(button('Season settings')).not.equals(undefined)
    // Deleted elsewhere: the read on its return answers 404.
    await act(async () => {
      root!.render(screen(f, moves, false))
    })
    f.fail.read = true
    await act(async () => {
      root!.render(screen(f, moves, true))
    })
    // The season fades out as what failed comes in.
    await settle(300)
    expect(text()).includes('No such season')
    for (const gone of ['Season settings', 'Add Division', 'Open C'])
      expect(button(gone), gone).equals(undefined)
    f.fail.read = false
    await press('Retry season')
    expect(labelled('Open ')).deep.equals(['Open C'])
  })

  it("creates a division in it from the Add Division menu's first item", async () => {
    const moves = await mount(fake(spring([])))
    await press('Add Division')
    expect(
      [
        'Create division',
        'Copy divisions from a previous season',
        'Add existing division'
      ].map(label => button(label) != null)
    ).deep.equals([true, true, true])
    await press('Create division')
    expect(moves.creates).deep.equals([
      [{ kind: 'league', id: league.id }, 'szn_spring']
    ])
  })

  it("copies another season's divisions, from the league's other seasons newest-ending first", async () => {
    const f = fake(spring([]), [
      summary('szn_summer', 'Summer 2027', '2027-08-31'),
      summary('szn_fall', 'Fall 2026', '2026-11-30', [
        division('sea_fc', 'C', 3),
        division('sea_fb', 'B', 1)
      ])
    ])
    await mount(f)
    await press('Add Division')
    await press('Copy divisions from a previous season')
    expect(text()).includes('Copy divisions from')
    // Every season of the league but this one, as the server lists them.
    expect(
      [...document.querySelectorAll('[role="button"]')]
        .map(node => node.getAttribute('aria-label'))
        .filter(
          label =>
            label === 'Summer 2027' ||
            label === 'Fall 2026' ||
            label === 'Spring 2027'
        )
    ).deep.equals(['Summer 2027', 'Fall 2026'])
    await press('Fall 2026')
    expect(f.calls.at(-1)?.slice(0, 3)).deep.equals([
      'copy',
      'szn_spring',
      'szn_fall'
    ])
    expect(labelled('Open ')).deep.equals(['Open C', 'Open B'])
  })

  it('opens the seasons to copy from only once the Add divisions sheet has gone, on iOS', async () => {
    const os = Platform.OS
    const f = fake(spring([]), [
      summary('szn_fall', 'Fall 2026', '2026-11-30', [division('sea_x', 'X')])
    ])
    const seasonReads = (): number =>
      f.calls.filter(call => call[0] === 'seasons').length
    try {
      Platform.OS = 'ios'
      await mount(f)
      await press('Add Division')
      await act(async () => {
        button('Copy divisions from a previous season')!.click()
      })
      await settle()
      // iOS drops a modal presented over one still going down.
      expect(button('Fall 2026')).equals(undefined)
      expect(seasonReads()).equals(0)
      await settle(EXIT_MS + 30)
      expect(seasonReads()).equals(1)
      await press('Fall 2026')
      expect(f.calls.at(-1)?.slice(0, 3)).deep.equals([
        'copy',
        'szn_spring',
        'szn_fall'
      ])
    } finally {
      Platform.OS = os
    }
  })

  it('says when a copy fails, retries it with its retry key, and says when the league has no other season', async () => {
    const f = fake(spring([]), [
      summary('szn_fall', 'Fall 2026', '2026-11-30', [division('sea_x', 'X')]),
      summary('szn_summer', 'Summer 2026', '2026-08-31')
    ])
    f.fail.change = true
    await mount(f)
    const copy = async (from: string): Promise<void> => {
      await press('Add Division')
      await press('Copy divisions from a previous season')
      await press(from)
    }
    await copy('Fall 2026')
    expect(text()).includes('The season is busy')
    // Chosen again after a failure, the same copy sends the same key, so one
    // made whose answer was lost is not made twice; another season's has its
    // own.
    await copy('Fall 2026')
    await copy('Summer 2026')
    f.fail.change = false
    await copy('Fall 2026')
    // Once a copy answers, copying again is a new copy.
    await copy('Fall 2026')
    const keys = f.calls
      .filter(call => call[0] === 'copy')
      .map(call => [call[2], call[3]])
    expect(keys.map(([from]) => from)).deep.equals([
      'szn_fall',
      'szn_fall',
      'szn_summer',
      'szn_fall',
      'szn_fall'
    ])
    const fall = keys[0][1] as string
    expect(fall).match(/^copy-.{8,}/)
    expect(keys.slice(1, 4).map(([, key]) => key === fall)).deep.equals([
      true,
      false,
      true
    ])
    expect(keys[4][1]).not.equals(fall)
    await act(async () => root?.unmount())
    document.body.replaceChildren()
    await mount(fake(spring([])))
    await press('Add Division')
    await press('Copy divisions from a previous season')
    expect(text()).includes('No other seasons in this league')
  })

  it('reads every page of the league’s seasons, and says when it cannot', async () => {
    const others = Array.from({ length: 3 }, (unused, i) =>
      summary(`szn_${i}`, `Season ${i}`, `202${i}-05-31`)
    )
    const f = fake(spring([]), others, 2)
    await mount(f)
    await press('Add Division')
    await press('Copy divisions from a previous season')
    expect(f.calls.filter(call => call[0] === 'seasons')).deep.equals([
      ['seasons', league.id, { limit: 50, offset: 0 }],
      ['seasons', league.id, { limit: 50, offset: 2 }]
    ])
    expect(
      labelled('Season ').filter(label => /^Season \d/.test(label))
    ).deep.equals(['Season 0', 'Season 1', 'Season 2'])
    await press('Cancel')
    f.fail.seasons = true
    await press('Add Division')
    await press('Copy divisions from a previous season')
    await settle()
    expect(text()).includes('The seasons could not load.')
    // Read again where it says so.
    f.fail.seasons = false
    await press('Retry')
    await settle()
    expect(button('Season 2')).not.equals(undefined)
  })

  it("opens the league's search for an existing division, in this season", async () => {
    const f = fake(spring([division('sea_c', 'C')]))
    const moves = await mount(f)
    await press('Add Division')
    await press('Add existing division')
    expect(moves.links).deep.equals([
      {
        subject: { kind: 'league', id: league.id },
        targetKind: 'division',
        relationship: 'parent',
        direction: 'children',
        seasonId: 'szn_spring'
      }
    ])
  })

  it('tells same-named seasons apart, each its own row', async () => {
    // A 10U from each year, each in a season of its own named as it is.
    const f = fake(spring([]), [
      summary('szn_10u_2026', '10U', '2026-05-31', [division('sea_a', '10U')]),
      summary('szn_10u_2025', '10U', '2025-05-31', [division('sea_b', '10U')])
    ])
    const errors: unknown[][] = []
    const error = console.error
    console.error = (...args: unknown[]) => errors.push(args)
    try {
      await mount(f)
      await press('Add Division')
      await press('Copy divisions from a previous season')
      expect(
        [...document.querySelectorAll('[role="button"]')].filter(
          node => node.getAttribute('aria-label') === '10U'
        )
      ).length(2)
    } finally {
      console.error = error
    }
    expect(
      errors.filter(args => String(args[0]).includes('same key'))
    ).deep.equals([])
  })

  it('sorts its divisions with grips, and Done sends the order', async () => {
    const f = fake(
      spring([
        division('sea_b', 'B'),
        division('sea_c', 'C'),
        division('sea_d', 'D')
      ])
    )
    await mount(f)
    expect(grips()).length(0)
    await press('Sort divisions')
    expect(grips()).length(3)
    expect(button('Add Division')).equals(undefined)
    expect(button('Done sorting divisions')!.textContent).equals('Done')
    const row = (index: number): HTMLElement =>
      document.querySelector<HTMLElement>(
        `[data-roster-target="division-${index}"]`
      )!
    const key = async (node: HTMLElement, name: string): Promise<void> => {
      await act(async () => {
        node.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: name, bubbles: true })
        )
      })
    }
    // C up one: C, B, D.
    await key(row(1), ' ')
    await key(row(1), 'ArrowUp')
    await key(row(1), 'Enter')
    expect(labelled('Open ')).deep.equals(['Open C', 'Open B', 'Open D'])
    // B down one: C, D, B.
    await key(row(1), ' ')
    await key(row(1), 'ArrowDown')
    await key(row(1), 'Enter')
    expect(labelled('Open ')).deep.equals(['Open C', 'Open D', 'Open B'])
    await press('Done sorting divisions')
    expect(f.calls).deep.equals([
      ['sort', 'szn_spring', ['sea_c', 'sea_d', 'sea_b']]
    ])
    expect(grips()).length(0)
    expect(labelled('Open ')).deep.equals(['Open C', 'Open D', 'Open B'])
    // An order left as it was sends nothing.
    await press('Sort divisions')
    await press('Done sorting divisions')
    expect(f.calls).length(1)
  })

  it('keeps the order arranged on show until the sort answers, and after it fails', async () => {
    const f = fake(spring([division('sea_b', 'B'), division('sea_c', 'C')]))
    await mount(f)
    const sort = f.client.sortSeasonDivisions.bind(f.client)
    let release = (): void => undefined
    f.client.sortSeasonDivisions = async (id, ids) => {
      await new Promise<void>(resolve => {
        release = resolve
      })
      return await sort(id, ids)
    }
    const swap = async (): Promise<void> => {
      const row = document.querySelector<HTMLElement>(
        '[data-roster-target="division-1"]'
      )!
      for (const name of [' ', 'ArrowUp', 'Enter'])
        await act(async () => {
          row.dispatchEvent(
            new window.KeyboardEvent('keydown', { key: name, bubbles: true })
          )
        })
    }
    const gripCount = (): number => grips().length
    await press('Sort divisions')
    await swap()
    await press('Done sorting divisions')
    // Saving: the order arranged stays, with nothing to press meanwhile.
    expect(text()).includes('Saving…')
    expect(labelled('Open ')).deep.equals(['Open C', 'Open B'])
    expect(button('Done sorting divisions')).equals(undefined)
    expect(button('Sort divisions')).equals(undefined)
    expect(button('Add Division')).equals(undefined)
    await act(async () => {
      release()
    })
    await settle()
    await faded()
    expect(labelled('Open ')).deep.equals(['Open C', 'Open B'])
    expect(gripCount()).equals(0)
    expect(text()).not.includes('Saving…')
    // A save that fails keeps the order arranged, in Sort mode, to save again.
    f.client.sortSeasonDivisions = sort
    f.fail.change = true
    await press('Sort divisions')
    await swap()
    await press('Done sorting divisions')
    expect(text()).includes('The season is busy')
    expect(labelled('Open ')).deep.equals(['Open B', 'Open C'])
    expect(gripCount()).equals(2)
    f.fail.change = false
    await press('Done sorting divisions')
    expect(f.calls.at(-1)).deep.equals([
      'sort',
      'szn_spring',
      ['sea_b', 'sea_c']
    ])
    expect(gripCount()).equals(0)
    expect(labelled('Open ')).deep.equals(['Open B', 'Open C'])
  })

  it('keeps the order arranged up with a read during Sort, and Done saves the whole list', async () => {
    const f = fake(
      spring([
        division('sea_b', 'B'),
        division('sea_c', 'C'),
        division('sea_d', 'D')
      ])
    )
    const moves = await mount(f)
    await press('Sort divisions')
    await sortKeys(1, ['ArrowUp'])
    expect(labelled('Open ')).deep.equals(['Open C', 'Open B', 'Open D'])
    // Opened from Sort, B moves to another season; another admin adds E
    // and renames D. Shown again, the screen reads the season again.
    await act(async () => {
      root!.render(screen(f, moves, false))
    })
    f.shown = spring([
      division('sea_c', 'C'),
      division('sea_e', 'E'),
      division('sea_d', 'D2')
    ])
    await act(async () => {
      root!.render(screen(f, moves, true))
    })
    await settle()
    // B is gone, D is renamed where it was arranged, and E follows.
    expect(labelled('Open ')).deep.equals(['Open C', 'Open D2', 'Open E'])
    expect(grips()).length(3)
    await sortKeys(2, ['ArrowUp', 'ArrowUp'])
    expect(labelled('Open ')).deep.equals(['Open E', 'Open C', 'Open D2'])
    await press('Done sorting divisions')
    expect(f.calls).deep.equals([
      ['sort', 'szn_spring', ['sea_e', 'sea_c', 'sea_d']]
    ])
    expect(text()).not.includes('List every division')
    expect(grips()).length(0)
    // A read that takes the admin's rights away ends Sort.
    await press('Sort divisions')
    f.shown = { ...f.shown, canManage: false }
    await act(async () => {
      root!.render(screen(f, moves, false))
    })
    await act(async () => {
      root!.render(screen(f, moves, true))
    })
    await settle()
    await faded()
    expect(grips()).length(0)
    expect(button('Done sorting divisions')).equals(undefined)
  })

  it('reads the season again after a refused sort, and the next Done saves', async () => {
    const f = fake(spring([division('sea_b', 'B'), division('sea_c', 'C')]))
    await mount(f)
    await press('Sort divisions')
    await sortKeys(1, ['ArrowUp'])
    // Another admin adds D, which this screen has not read.
    f.shown = spring([...f.shown.divisions, division('sea_d', 'D')])
    const reads = f.reads
    await press('Done sorting divisions')
    expect(text()).includes('List every division of this season once')
    expect(f.reads).equals(reads + 1)
    expect(labelled('Open ')).deep.equals(['Open C', 'Open B', 'Open D'])
    expect(grips()).length(3)
    await press('Done sorting divisions')
    expect(f.calls.at(-1)).deep.equals([
      'sort',
      'szn_spring',
      ['sea_c', 'sea_b', 'sea_d']
    ])
    expect(text()).not.includes('List every division')
    expect(grips()).length(0)
    // A read that fails then leaves the screen as it was, with the refusal.
    await press('Sort divisions')
    await sortKeys(1, ['ArrowUp'])
    f.fail.change = true
    f.fail.read = true
    await press('Done sorting divisions')
    expect(text()).includes('The season is busy')
    expect(text()).not.includes('No such season')
    expect(labelled('Open ')).deep.equals(['Open B', 'Open C', 'Open D'])
  })

  it('cancels Sort, back to the season’s order with nothing sent', async () => {
    const f = fake(spring([division('sea_b', 'B'), division('sea_c', 'C')]))
    await mount(f)
    await press('Sort divisions')
    expect(button('Cancel sorting divisions')!.textContent).equals('Cancel')
    await sortKeys(1, ['ArrowUp'])
    expect(labelled('Open ')).deep.equals(['Open C', 'Open B'])
    await press('Cancel sorting divisions')
    expect(f.calls).deep.equals([])
    expect(grips()).length(0)
    expect(labelled('Open ')).deep.equals(['Open B', 'Open C'])
    expect(button('Sort divisions')).not.equals(undefined)
    // A failed save's message goes with it.
    f.fail.change = true
    await press('Sort divisions')
    await sortKeys(1, ['ArrowUp'])
    await press('Done sorting divisions')
    expect(text()).includes('The season is busy')
    await press('Cancel sorting divisions')
    expect(text()).not.includes('The season is busy')
    expect(labelled('Open ')).deep.equals(['Open B', 'Open C'])
  })

  it('offers no Sort or Add Division while a copy runs', async () => {
    const f = fake(spring([division('sea_b', 'B'), division('sea_c', 'C')]), [
      summary('szn_fall', 'Fall 2026', '2026-11-30', [division('sea_x', 'X')])
    ])
    await mount(f)
    const copy = f.client.copySeasonDivisions.bind(f.client)
    let release = (): void => undefined
    f.client.copySeasonDivisions = async (id, from, key) => {
      await new Promise<void>(resolve => {
        release = resolve
      })
      return await copy(id, from, key)
    }
    await press('Add Division')
    await press('Copy divisions from a previous season')
    await press('Fall 2026')
    expect(text()).includes('Saving…')
    await faded()
    expect(button('Sort divisions')).equals(undefined)
    expect(button('Add Division')).equals(undefined)
    await act(async () => {
      release()
    })
    await settle()
    expect(labelled('Open ')).deep.equals(['Open B', 'Open C', 'Open X'])
    expect(button('Sort divisions')).not.equals(undefined)
    expect(button('Add Division')).not.equals(undefined)
  })

  it('names its add pill Add Division, and its hero a Season', async () => {
    await mount(fake(spring([division('sea_c', 'C')])))
    const add = button('Add Division')!
    expect(add.getAttribute('aria-label')).equals('Add Division')
    expect(add.textContent).equals('Add Division')
    const { kind, slot } = heroRow()
    expect(kind).equals('Season')
    // Left of the gear, in one row.
    expect(slot.contains(button('Season settings')!)).equals(true)
    expect(parseFloat(slot.style.width)).equals(48)
  })

  it('has no gear, and no room for one, for whoever may not manage it', async () => {
    await mount(fake(spring([division('sea_c', 'C')], false)))
    const { kind, slot } = heroRow()
    expect(kind).equals('Season')
    expect(parseFloat(slot.style.width)).equals(0)
    expect(button('Season settings')).equals(undefined)
  })

  it('keeps each row as it is drawn through Sort: one drag wrapper, its grip shown only in Sort', async () => {
    const f = fake(spring([division('sea_b', 'B'), division('sea_c', 'C')]))
    await mount(f)
    const wrappers = (): HTMLElement[] => [
      ...document.querySelectorAll<HTMLElement>(
        '[data-roster-target^="division-"]'
      )
    ]
    const before = wrappers()
    expect(before).length(2)
    // Outside Sort the wrapper holds no drag: nothing to lift, nothing read,
    // and the page scrolls from a row.
    for (const node of before) {
      expect(node.style.touchAction).equals('auto')
      expect(node.getAttribute('data-roster-player')).equals(null)
      expect(node.getAttribute('aria-label')).equals(null)
      expect(node.getAttribute('tabindex')).equals(null)
      // Drawn as it reads: never disabled, never dimmed.
      expect(node.getAttribute('aria-disabled')).equals(null)
      for (
        let at: HTMLElement | null = node;
        at != null && at !== document.body;
        at = at.parentElement
      )
        expect(getComputedStyle(at).opacity, 'opacity').not.equals('0.5')
    }
    expect(grips()).length(0)
    // The grip column takes no width at rest.
    for (const box of document.querySelectorAll<HTMLElement>(
      '[data-testid="sort-grip"]'
    ))
      expect(parseFloat(box.style.width)).equals(0)
    await press('Sort divisions')
    const during = wrappers()
    // The same nodes: nothing remounted.
    expect(during[0]).equals(before[0])
    expect(during[1]).equals(before[1])
    expect(
      during.map(node => node.getAttribute('data-roster-player'))
    ).deep.equals(['1', '2'])
    expect(during[0].getAttribute('aria-label')).equals('Reorder B')
    // Lifted by a hold, so a swipe on it still scrolls the page.
    expect(during[0].style.touchAction).equals('auto')
    expect(grips()).length(2)
    await press('Cancel sorting divisions')
    const after = wrappers()
    expect(after[0]).equals(before[0])
    expect(after[1]).equals(before[1])
    expect(after[0].getAttribute('data-roster-player')).equals(null)
    expect(grips()).length(0)
  })

  it('draws whoever may not sort the rows alone, with no drag around them', async () => {
    const f = fake({
      ...spring([division('sea_b', 'B'), division('sea_c', 'C')]),
      canManage: false
    })
    await mount(f)
    expect(labelled('Open ')).deep.equals(['Open B', 'Open C'])
    expect(document.querySelectorAll('[data-roster-target]')).length(0)
    expect(document.querySelectorAll('[data-testid="sort-grip"]')).length(0)
  })

  it('wakes for nothing outside a drag', async () => {
    const f = fake(spring([division('sea_b', 'B'), division('sea_c', 'C')]))
    const { setInterval: set, clearInterval: clear } = globalThis
    /** Those running: jsdom keeps its animation frames by one too. */
    const running = new Set<unknown>()
    let started = 0
    globalThis.setInterval = ((...args: Parameters<typeof set>) => {
      const timer = set(...args)
      running.add(timer)
      started++
      return timer
    }) as typeof set
    globalThis.clearInterval = ((timer: ReturnType<typeof set>) => {
      running.delete(timer)
      clear(timer)
    }) as typeof clear
    try {
      await mount(f)
      // The page has faded in; what faded out is then taken away, which asks
      // for one frame more. After that nothing runs, and nothing starts again.
      await settle(300)
      await settle(100)
      expect(running.size).equals(0)
      started = 0
      await settle(300)
      expect(started).equals(0)
    } finally {
      globalThis.setInterval = set
      globalThis.clearInterval = clear
    }
  })

  it('slides the rows back on Cancel, and moves none on a drop', async () => {
    const f = fake(spring([division('sea_b', 'B'), division('sea_c', 'C')]))
    const restore = preferMotion(false)
    try {
      await mount(f)
      /** Whether B's row was last drawn with a move of its own. */
      const moves = (): boolean =>
        revealsAbove(button('Open B')!).some(props => props.layout != null)
      await press('Sort divisions')
      await sortKeys(1, ['ArrowUp'])
      expect(labelled('Open ')).deep.equals(['Open C', 'Open B'])
      expect(moves()).equals(false)
      await act(async () => {
        button('Cancel sorting divisions')!.click()
      })
      expect(labelled('Open ')).deep.equals(['Open B', 'Open C'])
      expect(moves()).equals(true)
    } finally {
      restore()
    }
  })

  it('on Android, holds the rows for a frame with their move, then puts them back', async () => {
    const f = fake(spring([division('sea_b', 'B'), division('sea_c', 'C')]))
    const restore = preferMotion(false)
    let android: ReturnType<typeof onAndroid> | undefined
    try {
      await mount(f)
      const moves = (): boolean =>
        revealsAbove(button('Open B')!).some(props => props.layout != null)
      await press('Sort divisions')
      await sortKeys(1, ['ArrowUp'])
      expect(labelled('Open ')).deep.equals(['Open C', 'Open B'])
      android = onAndroid()
      await act(async () => {
        button('Cancel sorting divisions')!.click()
      })
      expect(labelled('Open ')).deep.equals(['Open C', 'Open B'])
      expect(moves()).equals(true)
      await android.frame()
      expect(labelled('Open ')).deep.equals(['Open B', 'Open C'])
      expect(moves()).equals(true)
    } finally {
      android?.restore()
      restore()
    }
  })

  it('keeps its sheets drawn while down, and grows a division that joins in', async () => {
    const f = fake(spring([division('sea_b', 'B')]), [
      summary('szn_fall', 'Fall 2026', '2026-11-30', [division('sea_x', 'X')])
    ])
    await mount(f)
    await press('Add Division')
    expect(text()).includes('Add divisions')
    await press('Copy divisions from a previous season')
    expect(text()).includes('Copy divisions from')
    await press('Fall 2026')
    await settle(400)
    expect(labelled('Open ')).deep.equals(['Open B', 'Open X'])
    // A division read away collapses out of the list.
    f.shown = spring([division('sea_x', 'X')])
    await act(async () => {
      root!.render(
        screen(
          f,
          {
            leagues: [],
            divisions: [],
            settings: [],
            creates: [],
            links: [],
            schedulers: [],
            players: [],
            programs: []
          },
          false
        )
      )
    })
    await act(async () => {
      root!.render(
        screen(
          f,
          {
            leagues: [],
            divisions: [],
            settings: [],
            creates: [],
            links: [],
            schedulers: [],
            players: [],
            programs: []
          },
          true
        )
      )
    })
    await settle(600)
    expect(labelled('Open ')).deep.equals(['Open X'])
  })

  it('drops a dragged division before a row', async () => {
    const f = fake(spring([division('sea_b', 'B'), division('sea_c', 'C')]))
    await mount(f)
    await press('Sort divisions')
    const row = (index: number): HTMLElement =>
      document.querySelector<HTMLElement>(
        `[data-roster-target="division-${index}"]`
      )!
    const box = (index: number): DOMRect => {
      const rect = { x: 0, y: index * 60, width: 300, height: 56 }
      return {
        ...rect,
        top: rect.y,
        left: rect.x,
        right: rect.x + rect.width,
        bottom: rect.y + rect.height,
        toJSON: () => rect
      }
    }
    // Each row, and the box around it and its gap, which a drop aims at.
    for (let i = 0; i < 2; i++)
      for (const node of [row(i), row(i).parentElement!])
        node.getBoundingClientRect = () => box(i)
    const pointer = async (
      node: Element,
      type: string,
      at: { x: number; y: number }
    ): Promise<void> => {
      const event = new window.MouseEvent(type, {
        bubbles: true,
        clientX: at.x,
        clientY: at.y,
        button: 0
      })
      Object.defineProperties(event, {
        pointerType: { value: 'mouse' },
        pointerId: { value: 1 }
      })
      await act(async () => {
        node.dispatchEvent(event)
        await new Promise(resolve => setTimeout(resolve, 20))
      })
    }
    const lifted = row(1)
    await pointer(lifted, 'pointerdown', { x: 20, y: 88 })
    await pointer(lifted, 'pointermove', { x: 20, y: 100 })
    await settle(200)
    await pointer(lifted, 'pointermove', { x: 20, y: 4 })
    await pointer(lifted, 'pointerup', { x: 20, y: 4 })
    await settle(200)
    expect(labelled('Open ')).deep.equals(['Open C', 'Open B'])
    f.fail.change = true
    await press('Done sorting divisions')
    expect(text()).includes('The season is busy')
  })

  it('draws "No divisions yet" in its own Reveal, the list in another, neither resizing', async () => {
    const f = fake(spring([]))
    await mount(f)
    const { empty, list } = emptyAndList()
    expect(empty.shown).equals(true)
    expect(list.shown).equals(false)
    expect(empty.resizes ?? false).equals(false)
    expect(list.resizes ?? false).equals(false)
  })

  it('grows the list in for the first division as the card collapses, and back when the last leaves', async () => {
    const f = fake(spring([]))
    await mount(f)
    f.shown = spring([division('sea_x', 'X')])
    await showAgain(f)
    await settle()
    let both = emptyAndList()
    expect(both.empty.shown).equals(false)
    expect(both.list.shown).equals(true)
    // Its row stands inside the list as the list grows in.
    const row = revealsAbove(button('Open X')!)
    expect(row[0].appear).equals(false)
    for (const reveal of row) expect(reveal.resizes ?? false).equals(false)
    await settle(600)
    // The last division read away: its row collapses, and the card comes
    // back once it has gone.
    f.shown = spring([])
    await showAgain(f)
    await settle()
    const going = button('Open X')
    if (going != null)
      expect(revealsAbove(going)[0].shown, 'the row collapses').equals(false)
    await settle(600)
    both = emptyAndList()
    expect(both.empty.shown).equals(true)
    expect(both.list.shown).equals(false)
  })

  it('grows a division that joins a list with rows in through its own Reveal, with no resizing box above it', async () => {
    const f = fake(spring([division('sea_b', 'B')]))
    await mount(f)
    f.shown = spring([division('sea_b', 'B'), division('sea_x', 'X')])
    await showAgain(f)
    await settle()
    const row = revealsAbove(button('Open X')!)
    expect(row[0].appear).equals(true)
    expect(row[0].shown).equals(true)
    for (const reveal of row) expect(reveal.resizes ?? false).equals(false)
  })
})
