import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import {
  asDivisionSummary,
  asSessionUser,
  TeamStationClient
} from '../common/api'
import { HttpError } from '../common/errors'
import { resolveGameRules } from '../common/gameRules/resolve'
import type { GroupRef } from '../common/groupCreation'
import { asGroupDetail, asPublicGroup } from '../common/publicGroups'
import {
  asSeasonDetail,
  asSeasonPlayerPage,
  asSeasonSummary,
  type CreateSeason,
  type SeasonDetail
} from '../common/seasons'
import { seasonTimeFrames } from '../common/seasonTimeFrames'
import { servedGameRules } from '../common/servedGameRules'
import { userIdOfGumbo } from '../common/userId'
import { confirmedChatAgeHooks } from '../test/chatAgeTesting'
import {
  fill,
  find,
  preferMotion,
  press,
  settle,
  text
} from '../test/gameFormDom'
import { App } from './App'

const proto = TeamStationClient.prototype
const originals = Object.getOwnPropertyDescriptors(proto)
let root: Root | undefined
let host: HTMLElement | undefined

const league = asPublicGroup({
  id: 'lea_a',
  kind: 'league',
  name: 'Demo League A',
  imageUrl: null,
  locality: null
})
const regularRef = { id: 'szn_a', name: 'Demo Regular' }
const regular = asPublicGroup({
  id: 'sea_a',
  kind: 'division',
  name: 'Demo Regular',
  imageUrl: null,
  locality: null,
  leagueId: league.id,
  startsOn: '2027-03-01',
  endsOn: '2027-05-31',
  season: regularRef
})
const seasonOf = (id: string, name: string, empty = false): SeasonDetail =>
  asSeasonDetail({
    ...asSeasonSummary({
      id,
      name,
      startsOn: '2027-03-01',
      endsOn: '2027-05-31',
      timezone: 'UTC',
      leagueId: league.id,
      divisions: empty
        ? []
        : [
            {
              id: regular.id,
              name: regular.name,
              logoUrl: null,
              leaguePictureUrl: null,
              teams: 2
            }
          ]
    }),
    league: { id: league.id, name: league.name, logoUrl: null },
    canManage: true
  })

/** What the app sent: seasons made and deleted, dates saved. */
interface Sent {
  created: CreateSeason[]
  deleted: string[]
  dates: unknown[][]
}
function signedIn(): Sent {
  const sent: Sent = { created: [], deleted: [], dates: [] }
  proto.whoAmI = async () =>
    asSessionUser({
      id: userIdOfGumbo(101),
      displayName: 'Demo Admin',
      isAdmin: false
    })
  proto.myRoles = async () => ({ teams: {}, guardianOf: [] })
  proto.hasNotifications = async () => false
  proto.teams = async () => []
  proto.home = async () => ({ teams: [], divisions: [], leagues: [] })
  proto.ownGroups = async () => []
  proto.discoverGroups = async () => []
  proto.divisions = async () => [
    asDivisionSummary({
      id: regular.id,
      leagueId: league.id,
      name: regular.name,
      year: 2027,
      term: null,
      ageGroup: null,
      teams: 2,
      games: 0,
      videos: 0,
      season: regularRef
    })
  ]
  proto.group = async (ref: GroupRef) =>
    asGroupDetail({
      nonMemberView: false,
      group: ref.kind === 'league' ? league : regular,
      parents: ref.kind === 'league' ? [] : [league],
      children: ref.kind === 'league' ? [regular] : [],
      competingTeams: [],
      participatingDivisions: [],
      staff: [],
      games: [],
      canManage: true,
      canViewPrivate: true
    })
  proto.seasons = async () => ({
    seasons: [seasonOf('szn_a', 'Demo Regular')],
    more: false
  })
  proto.season = async id =>
    id === 'szn_empty'
      ? seasonOf(id, 'Fall 2027', true)
      : seasonOf('szn_a', 'Demo Regular')
  proto.seasonPlayers = async () =>
    asSeasonPlayerPage({
      items: [],
      nextCursor: null,
      prevCursor: null,
      anchorId: null,
      counts: null,
      total: 0
    })
  proto.createSeason = async body => {
    sent.created.push(body)
    return seasonOf('szn_new', body.name, true)
  }
  proto.updateSeason = async (id, fields) => {
    sent.dates.push([id, fields])
    return seasonOf(id, 'Demo Regular')
  }
  proto.deleteSeason = async id => {
    sent.deleted.push(id)
  }
  return sent
}

const realFetch = globalThis.fetch
async function open(path: string): Promise<void> {
  // Whatever is not stubbed answers that it is not there, rather than that
  // the server cannot be reached: the app stays online, and creates open.
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: 'Not found' }), {
      status: 404,
      headers: { 'content-type': 'application/json' }
    })
  window.history.replaceState(null, '', path)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<App />)
  })
  await settle(150)
}
const address = (): string => window.location.pathname + window.location.search

afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  host?.remove()
  root = undefined
  window.history.replaceState(null, '', '/')
  globalThis.fetch = realFetch
  for (const [name, descriptor] of Object.entries(originals))
    Object.defineProperty(proto, name, descriptor)
})
/** A tab, or a season's row, by its name. */
async function pressTab(name: string): Promise<void> {
  const tab = document.querySelector<HTMLElement>(
    `:is([role="tab"], [role="radio"])[aria-label="${name}"]`
  )
  expect(tab, name).not.equals(null)
  await act(async () => {
    tab!.click()
  })
  await settle(50)
}

describe('a league’s seasons in the app', () => {
  // Moving, a step turns at once; with Reduce Motion on, once faded out.
  let putBack = (): void => {}
  beforeEach(() => {
    putBack = preferMotion(false)
  })
  afterEach(() => {
    putBack()
  })

  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()

  it('opens a season’s Game Rules from its settings and by its address', async () => {
    signedIn()
    let reads = 0
    const withRules = (detail: SeasonDetail): SeasonDetail => ({
      ...detail,
      gameRules: null,
      divisionPairs: null,
      resolvedGameRules: servedGameRules(
        resolveGameRules([{ level: 'league', stored: { preset: 'ipride.B' } }])
      )
    })
    proto.season = async id => {
      reads++
      return withRules(seasonOf(id, 'Demo Regular'))
    }
    await open('/seasons/szn_a/settings')
    expect(text()).includes('iPride · Division B — from League')
    const before = reads
    await press('Game Rules')
    expect(address()).equals('/seasons/szn_a/settings/game-rules')
    expect(text()).includes('Rule set')
    expect(
      document
        .querySelector(
          '[role="radiogroup"][aria-label="Rule set"] [aria-checked="true"]'
        )
        ?.getAttribute('aria-label')
    ).equals('Inherit')
    expect(reads).equals(before)
    await press('Done')
    expect(address()).equals('/seasons/szn_a/settings')
    await act(async () => {
      root?.unmount()
    })
    host?.remove()
    await open('/seasons/szn_a/settings/game-rules')
    expect(text()).includes('Rule set')
    await press('Done')
    expect(address()).equals('/seasons/szn_a/settings')
    expect(text()).includes('Season Settings')
  })

  it('opens each season address on its screen', async () => {
    signedIn()
    for (const [path, shows, lands = path] of [
      ['/seasons/szn_a', 'PARENT LEAGUE'],
      ['/seasons/szn_a/settings', 'Season Settings'],
      ['/seasons/szn_a/players', 'No players in this season yet'],
      // Its dates' old address opens its settings, where they are a row.
      [
        '/seasons/szn_a/settings/time-frame',
        'Season Settings',
        '/seasons/szn_a/settings'
      ],
      [`/create/season?league=${league.id}`, 'Create Season']
    ]) {
      await open(path)
      expect(text(), path).includes(shows)
      expect(address()).equals(lands)
      await act(async () => {
        root?.unmount()
      })
      host?.remove()
    }
  })

  it('opens a season signed out, by its address and from a public division’s hero', async () => {
    signedIn()
    proto.whoAmI = async () => {
      throw new HttpError('unauthorized', 'Sign in')
    }
    proto.season = async id => ({
      ...seasonOf(id, 'Demo Regular'),
      canManage: false
    })
    proto.group = async (ref: GroupRef) =>
      asGroupDetail({
        nonMemberView: true,
        group: ref.kind === 'league' ? league : regular,
        parents: ref.kind === 'league' ? [] : [league],
        children: ref.kind === 'league' ? [regular] : [],
        competingTeams: [],
        participatingDivisions: [],
        staff: [],
        games: [],
        canManage: false,
        canViewPrivate: false
      })
    await open('/seasons/szn_a')
    expect(address()).equals('/seasons/szn_a')
    expect(text()).includes('PARENT LEAGUE')
    expect(text()).includes('Demo Regular')
    // Nothing to change: no gear, Sort or Add Division.
    expect(find('Season settings')).equals(undefined)
    expect(find('Add Division')).equals(undefined)
    await act(async () => {
      root?.unmount()
    })
    host?.remove()
    await open(`/groups/division/${regular.id}`)
    await press('Open season Demo Regular')
    await settle()
    expect(address()).equals('/seasons/szn_a')
    expect(text()).includes('PARENT LEAGUE')
  })

  it('creates a season from the League page and opens it', async () => {
    const sent = signedIn()
    await open(`/groups/league/${league.id}`)
    await press('Create season')
    await settle()
    expect(address()).equals(`/create/season?league=${league.id}`)
    await fill('Season name', 'Spring 2027')
    await press('Continue')
    const preset = seasonTimeFrames()[1]
    await press(preset.label)
    await press('Create Season')
    await settle()
    expect(sent.created).deep.equals([
      {
        leagueId: league.id,
        name: 'Spring 2027',
        startsOn: preset.startsOn,
        endsOn: preset.endsOn,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        idempotencyKey: sent.created[0]?.idempotencyKey
      }
    ])
    expect(sent.created[0].idempotencyKey).match(/^create-/)
    expect(address()).equals('/seasons/szn_new')
  })

  it('opens a season from the League page, the Divisions tab and a division’s hero', async () => {
    signedIn()
    await open(`/groups/league/${league.id}`)
    await press('Demo Regular')
    await settle()
    expect(address()).equals('/seasons/szn_a')
    expect(text()).includes('PARENT LEAGUE')
    window.history.back()
    await settle(300)
    await pressTab('Divisions')
    await press('Open season Demo Regular')
    await settle()
    expect(address()).equals('/seasons/szn_a')
    await act(async () => {
      root?.unmount()
    })
    host?.remove()
    // The public page, and a member's division screen.
    for (const path of [
      `/groups/division/${regular.id}`,
      `/divisions/${regular.id}`
    ]) {
      await open(path)
      await press('Open season Demo Regular')
      await settle()
      expect(address(), path).equals('/seasons/szn_a')
      await act(async () => {
        root?.unmount()
      })
      host?.remove()
    }
  })

  it('goes from a season to its settings, and saves its dates there', async () => {
    const sent = signedIn()
    await open('/seasons/szn_a')
    await press('Season settings')
    await settle()
    expect(address()).equals('/seasons/szn_a/settings')
    const dates = [...document.querySelectorAll('[role="button"]')]
      .map(node => node.getAttribute('aria-label') ?? '')
      .find(label => label.startsWith('Time frame: '))!
    await press(dates)
    await settle()
    await pressTab('Summer 2027')
    await press('Use this range')
    await settle(300)
    expect(sent.dates).deep.equals([
      ['szn_a', { startsOn: '2027-06-01', endsOn: '2027-08-31' }]
    ])
    expect(address()).equals('/seasons/szn_a/settings')
  })

  it('opens a season’s players from the season, and by their address over it', async () => {
    signedIn()
    await open('/seasons/szn_a')
    await press('Players, On a team or added to the season')
    await settle()
    expect(address()).equals('/seasons/szn_a/players')
    expect(text()).includes('No players in this season yet')
    await act(async () => {
      root?.unmount()
    })
    host?.remove()
    await open('/seasons/szn_a/players')
    // Cancel leaves as Back does.
    await press('Cancel')
    await settle()
    expect(address()).equals('/seasons/szn_a')
  })

  it('asks before a Back loses unsaved switches, and not on Cancel or with none', async () => {
    signedIn()
    proto.seasonPlayers = async () =>
      asSeasonPlayerPage({
        items: [
          {
            userId: 'usr_aaron',
            name: 'Hank Aaron',
            avatarUrl: null,
            teams: [],
            added: true
          }
        ],
        nextCursor: null,
        prevCursor: null,
        anchorId: null,
        counts: null,
        total: 1
      })
    const QUESTION = 'Leave without saving?'
    const players = '/seasons/szn_a/players'
    const enter = async (): Promise<void> => {
      await press('Players, On a team or added to the season')
      await settle(400)
      expect(address()).equals(players)
    }
    /** The dialog goes, then the move is made, then the page slides away. */
    const leaves = async (): Promise<void> => {
      for (let step = 0; step < 24; step++) await settle(50)
    }
    const switchOff = async (): Promise<void> => {
      await act(async () => {
        document
          .querySelector<HTMLElement>('input[aria-label="Remove Hank Aaron"]')!
          .click()
      })
      await settle(50)
    }
    const browserBack = async (): Promise<void> => {
      await act(async () => {
        window.history.back()
      })
      await settle(400)
    }
    await open('/seasons/szn_a')
    await enter()
    // Nothing is unsaved: no question, either way.
    await press('Back')
    await settle(400)
    expect(text()).not.includes(QUESTION)
    expect(address()).equals('/seasons/szn_a')
    await enter()
    await browserBack()
    expect(text()).not.includes(QUESTION)
    expect(address()).equals('/seasons/szn_a')
    // The header's arrow, then the browser's Back: each asks, and stays.
    await enter()
    await switchOff()
    const arrowBack = async (): Promise<void> => {
      await press('Back')
    }
    for (const back of [arrowBack, browserBack]) {
      await back()
      await settle(400)
      expect(text()).includes(QUESTION)
      expect(address()).equals(players)
      await press('Keep editing')
      await settle(400)
      expect(text()).not.includes(QUESTION)
      expect(address()).equals(players)
      expect(
        document.querySelector('input[aria-label="Remove Hank Aaron"]'),
        'still switched off'
      ).equals(null)
    }
    // Leave goes one step, and asks once.
    await browserBack()
    await press('Leave')
    await leaves()
    expect(text()).not.includes(QUESTION)
    expect(address()).equals('/seasons/szn_a')
    await enter()
    await switchOff()
    await press('Back')
    await settle(400)
    await press('Leave')
    await leaves()
    expect(address()).equals('/seasons/szn_a')
    // Cancel says what it does.
    await enter()
    await switchOff()
    await press('Cancel')
    await settle(400)
    expect(text()).not.includes(QUESTION)
    expect(address()).equals('/seasons/szn_a')
  })

  it('returns to the league when an empty season is deleted', async () => {
    const sent = signedIn()
    // Opened by its address: the league's page takes the season's place.
    await open('/seasons/szn_empty/settings')
    // It asks first.
    await press('Delete season')
    await settle()
    expect(text()).includes('Delete Fall 2027?')
    expect(sent.deleted).deep.equals([])
    await press('Delete')
    await settle(300)
    expect(sent.deleted).deep.equals(['szn_empty'])
    expect(address()).equals(`/groups/league/${league.id}`)
    expect(text()).includes('Demo League A')
    await act(async () => {
      root?.unmount()
    })
    host?.remove()
    // Opened from the league: Back to the page it was opened from.
    proto.seasons = async () => ({
      seasons: [seasonOf('szn_empty', 'Fall 2027', true)],
      more: false
    })
    await open(`/groups/league/${league.id}`)
    await press('Fall 2027')
    await settle()
    await press('Season settings')
    await settle()
    expect(address()).equals('/seasons/szn_empty/settings')
    const opening = window.history.state?.tsRouteIndex as number
    await press('Delete season')
    await settle()
    await press('Delete')
    await settle(300)
    expect(address()).equals(`/groups/league/${league.id}`)
    expect(find('Season settings')).equals(undefined)
    // The browser's steps for the season went too: its Back from the league
    // goes where the league was opened from, not to the deleted season.
    expect(window.history.state?.tsRouteIndex).equals(opening - 2)
  })

  it('creates and links divisions into a season from its Add Division menu', async () => {
    signedIn()
    await open('/seasons/szn_a')
    await press('Add Division')
    await press('Create division')
    await settle()
    expect(address()).equals(
      `/create/division?parentKind=league&parentId=${league.id}&seasonId=szn_a`
    )
    expect(text()).includes('Create Division')
    window.history.back()
    await settle(300)
    await press('Add Division')
    // The league's search, its own divisions first.
    await press('Add existing division')
    await settle()
    expect(address()).equals(
      `/groups/league/${league.id}/link?target=division&relationship=parent&direction=children&seasonId=szn_a`
    )
  })
})
