import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform } from 'react-native'
import Animated from 'react-native-reanimated'
import { SafeAreaProvider } from 'react-native-safe-area-context'

import type { RosterCandidate, TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import {
  asSeasonPlayerPage,
  type SeasonPlayer,
  type SeasonPlayerPage
} from '../../common/seasons'
import { candidate } from '../../test/fakeCandidateClient'
import { propsOf } from '../../test/fiberProps'
import {
  fill,
  find,
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { measureBoxes } from '../../test/measureBoxes'
import { SeasonPlayersScreen } from './SeasonPlayersScreen'

const player = (
  name: string,
  over: Partial<SeasonPlayer> = {}
): SeasonPlayer => ({
  userId: `usr_${name.replace(/\W/g, '')}`,
  name,
  avatarUrl: null,
  teams: [{ id: 'tem_hawks', name: 'Demo Hawks', division: 'Majors' }],
  added: false,
  ...over
})
const aaron = player('Hank Aaron', { teams: [], added: true })
const griffey = player('Ken Griffey', { added: true })
const betts = player('Mookie Betts')
/** The league's players who are not in the season, found by their line. */
const soto = candidate('Juan Soto', { affiliations: 'Owls of soto' })
const griffeySr = candidate('George Griffey', {
  affiliations: 'Owls of griffey'
})

class FakeSeason {
  players: SeasonPlayer[] = [aaron, griffey, betts]
  others: RosterCandidate[] = [soto, griffeySr]
  reads: Array<{ q?: string; cursor?: string }> = []
  writes: unknown[][] = []
  pageSize = 50
  fail: Error | undefined
  refuseRemove: Error | undefined
  refuseAdd: Error | undefined
  nameFails = false
  /** What each creation answers, or throws. */
  create: () => SeasonPlayer = () =>
    player('Rickey Henderson', { teams: [], added: true })

  client = {
    offline: false,
    season: async () => {
      if (this.nameFails) throw new Error('socket hang up')
      return { name: 'Spring 2027' }
    },
    seasonPlayers: async (
      id: string,
      ask: { q?: string; cursor?: string }
    ): Promise<SeasonPlayerPage> => {
      expect(id).equals('szn_spring')
      this.reads.push({ q: ask.q, cursor: ask.cursor })
      if (this.fail != null) throw this.fail
      const q = (ask.q ?? '').toLowerCase()
      const all = this.players.filter(one => one.name.toLowerCase().includes(q))
      const from = Number(ask.cursor ?? 0)
      const to = from + this.pageSize
      return asSeasonPlayerPage({
        items: all.slice(from, to),
        nextCursor: to < all.length ? String(to) : null,
        prevCursor: null,
        anchorId: null,
        counts: null,
        ...(q === '' && from === 0 ? { total: all.length } : {})
      })
    },
    seasonCandidates: async (
      _id: string,
      ask: { q: string; after?: string }
    ) => {
      // Its first page of a search holds nobody, and there is a next one.
      if (ask.after == null) return { items: [], nextCursor: 'on' }
      const q = ask.q.toLowerCase()
      return {
        items: this.others.filter(one => one.affiliations.includes(q)),
        nextCursor: null
      }
    },
    removeSeasonPlayer: async (_id: string, userId: string) => {
      if (userId === aaron.userId && this.refuseRemove != null)
        throw this.refuseRemove
      this.writes.push(['remove', userId])
    },
    addSeasonPlayer: async (_id: string, userId: string) => {
      if (this.refuseAdd != null) throw this.refuseAdd
      this.writes.push(['add', userId])
      return player('Juan Soto', { userId, teams: [], added: true })
    },
    createSeasonPlayer: async (_id: string, entered: object) => {
      const { operationId, ...sent } = entered as { operationId: string }
      this.writes.push(['create', sent])
      expect(operationId).not.equals('')
      const made = this.create()
      this.players = [...this.players, made]
      return made
    }
  } as unknown as TeamStationClient
}

const names = (): string[] =>
  [...document.querySelectorAll('[data-testid="search-result-name"]')].map(
    node => node.textContent ?? ''
  )
const field = (): HTMLInputElement =>
  document.querySelector<HTMLInputElement>(
    '[data-testid="search-field-input"]'
  )!
const switchOf = (label: string): HTMLInputElement | null =>
  document.querySelector<HTMLInputElement>(
    `input[role="switch"][aria-label="${label}"]`
  )
/** Save itself, over the idle face it fades in on. */
const saveButton = (): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[role="button"]')]
    .filter(node => node.textContent === 'Save')
    .at(-1)
const save = async (): Promise<void> => {
  await act(async () => {
    saveButton()!.click()
  })
}
const flip = async (label: string): Promise<void> => {
  const node = switchOf(label)
  expect(node, label).not.equals(null)
  await act(async () => {
    node!.click()
  })
}
const key = async (name: string): Promise<void> => {
  await act(async () => {
    field().dispatchEvent(
      new window.KeyboardEvent('keydown', {
        key: name,
        bubbles: true,
        cancelable: true
      })
    )
  })
}
const pickedName = (): string | null | undefined =>
  document
    .querySelector('[aria-selected="true"]')
    ?.closest('[data-testid="search-result-row"]')
    ?.querySelector('[data-testid="search-result-name"]')?.textContent

describe('a season’s Players', function () {
  let season: FakeSeason
  let backs: number
  let restore: Array<() => void> = []
  beforeEach(() => {
    restore = [preferMotion(false), measureBoxes()]
    season = new FakeSeason()
    backs = 0
  })
  afterEach(async () => {
    await unmount()
    for (const each of restore) each()
  })
  const show = async (): Promise<void> => {
    await mount(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 390, height: 844 },
          insets: { top: 0, right: 0, bottom: 0, left: 0 }
        }}
      >
        <SeasonPlayersScreen
          client={season.client}
          seasonId="szn_spring"
          onBack={() => backs++}
        />
      </SafeAreaProvider>
    )
    await settle()
  }
  /** Types, and waits past the typing pause for the answer. */
  const type = async (value: string): Promise<void> => {
    await fill('Search players', value)
    await settle(700)
  }

  it('lists everybody once with their teams, switched on, and locked for who is in by a team alone', async function () {
    await show()
    expect(text()).includes('Spring 2027 · 3 players')
    expect(names()).deep.equals(['Hank Aaron', 'Ken Griffey', 'Mookie Betts'])
    expect(text()).includes('Not on a team')
    expect(text()).includes('Demo Hawks · Majors')
    expect(switchOf('Remove Hank Aaron')).include({
      checked: true,
      disabled: false
    })
    expect(switchOf('Remove Ken Griffey')).include({ disabled: false })
    expect(switchOf('Remove Mookie Betts')).include({
      checked: true,
      disabled: true
    })
    // Nothing is written until Save, which waits for a change.
    expect(saveButton()!.getAttribute('aria-disabled')).equals('true')
    await press('Cancel')
    expect(backs).equals(1)
  })

  it('counts one player as one, and shows the count without a name', async function () {
    season.players = [betts]
    season.nameFails = true
    await show()
    expect(text()).includes('1 player')
    expect(text()).not.includes('1 players')
    expect(text()).not.includes('Spring 2027')
  })

  it('finds those in the season and those to add on the one screen, picks with the arrow keys, and clears the search for the next', async function () {
    await show()
    const reads = season.reads.length
    await type('griffey')
    expect(names()).deep.equals(['Ken Griffey', griffeySr.shortName])
    expect(switchOf('Remove Ken Griffey')).include({ checked: true })
    expect(switchOf(`Add ${griffeySr.shortName}`)).include({ checked: false })
    await key('ArrowDown')
    await key('ArrowDown')
    expect(pickedName()).equals(griffeySr.shortName)
    await key('ArrowUp')
    expect(pickedName()).equals('Ken Griffey')
    await key('ArrowDown')
    await key('Enter')
    expect(field().value).equals('')
    expect(document.activeElement).equals(field())
    await settle(700)
    // The whole list is back as it was, unread, with them on it.
    expect(names()).deep.equals([
      griffeySr.shortName,
      'Hank Aaron',
      'Ken Griffey',
      'Mookie Betts'
    ])
    expect(season.reads.slice(reads).map(read => read.q)).deep.equals([
      'griffey'
    ])
    expect(season.writes).deep.equals([])
    await save()
    await settle()
    expect(season.writes).deep.equals([['add', griffeySr.userId]])
    expect(backs).equals(1)
  })

  it('takes off who was added, also found by a search, and asks first about one on a team', async function () {
    await show()
    await flip('Remove Hank Aaron')
    await settle(500)
    expect(names()).deep.equals(['Ken Griffey', 'Mookie Betts'])
    await type('ken')
    await flip('Remove Ken Griffey')
    await type('')
    expect(names()).deep.equals(['Mookie Betts'])
    await save()
    await settle()
    expect(text()).includes('Remove Ken Griffey from this season?')
    expect(text()).includes(
      'They stay in the season while they are on one of its teams.'
    )
    expect(season.writes).deep.equals([])
    await press('Remove')
    await settle()
    expect(season.writes).deep.equals([
      ['remove', aaron.userId],
      ['remove', griffey.userId]
    ])
    expect(backs).equals(1)
  })

  it('says why somebody could not be taken off, stays, and does not repeat what was saved', async function () {
    season.players = [player('Al Kaline', { teams: [], added: true }), aaron]
    season.refuseRemove = new HttpError('conflict', 'Picked in Spring draft')
    await show()
    await flip('Remove Al Kaline')
    await flip('Remove Hank Aaron')
    await save()
    await settle()
    expect(text()).includes('Picked in Spring draft')
    expect(backs).equals(0)
    season.refuseRemove = undefined
    await save()
    await settle()
    expect(season.writes).deep.equals([
      ['remove', 'usr_AlKaline'],
      ['remove', aaron.userId]
    ])
    expect(backs).equals(1)
  })

  it('creates somebody by the name typed, at once, and lists them', async function () {
    await show()
    await type('Rickey Henderson')
    expect(text()).includes('Nothing matches.')
    await press('Create player')
    await settle()
    await press('Add to season')
    await settle(700)
    expect(season.writes).deep.equals([
      ['create', { name: { firstName: 'Rickey', lastName: 'Henderson' } }]
    ])
    expect(field().value).equals('')
    expect(names()).includes('Rickey Henderson')
    expect(names().filter(name => name === 'Rickey Henderson')).has.length(1)
    expect(text()).includes('Spring 2027 · 4 players')
    // Saved already: there is nothing for Save to do.
    expect(saveButton()!.getAttribute('aria-disabled')).equals('true')
    expect(backs).equals(0)
  })

  it('shows the players of a new one’s name to choose from first', async function () {
    const made = season.create
    season.create = () => {
      throw new HttpError('conflict', 'Choose', {
        matches: [
          {
            userId: 'usr_other',
            name: 'Rickey Henderson',
            registrationVersion: 2,
            sources: ['Demo Owls']
          }
        ]
      })
    }
    await show()
    await type('Rickey Henderson')
    await press('Create player')
    await settle()
    await press('Add to season')
    await settle()
    expect(text()).includes('Choose the player to add')
    season.create = made
    await press('Create a different player')
    await settle(700)
    expect(season.writes.at(-1)).deep.equals([
      'create',
      {
        name: { firstName: 'Rickey', lastName: 'Henderson' },
        createDistinct: true
      }
    ])
    expect(names()).includes('Rickey Henderson')
  })

  it('says nobody is in an empty season, and that nothing matches', async function () {
    season.players = []
    await show()
    expect(text()).includes('No players in this season yet')
    expect(text()).includes('Spring 2027 · 0 players')
    await type('zzz')
    expect(text()).includes('Nothing matches.')
  })

  it('reads the whole list on as its end comes near', async function () {
    season.players = [
      ...Array.from({ length: season.pageSize }, (_, i) =>
        player(`Player${i} Ohtani`)
      ),
      betts
    ]
    await show()
    expect(text()).includes('51 players')
    expect(season.reads).has.length(1)
    const [list] = propsOf<{ onEndReached?: () => void }>(Animated.FlatList)
    await act(async () => {
      list.onEndReached?.()
      list.onEndReached?.()
    })
    await settle()
    expect(season.reads.map(read => read.cursor)).deep.equals([undefined, '50'])
  })

  it('tells whoever may not see them so, with nothing to act on', async function () {
    season.fail = new HttpError('forbidden', 'Not yours')
    await show()
    await settle(600)
    expect(text()).includes(
      'Only this league’s administrators can see a season’s players.'
    )
    expect(saveButton()).equals(undefined)
    expect(document.querySelector('input')).equals(null)
  })

  it('says when the players could not load, and retries', async function () {
    season.fail = new Error('socket hang up')
    await show()
    expect(text()).includes('socket hang up')
    season.fail = undefined
    await press('Retry')
    await settle(600)
    expect(names()).includes('Mookie Betts')
    expect(find('Retry')).equals(undefined)
  })

  it('floats its search at the bottom on a phone', async function () {
    const was = Platform.OS
    Platform.OS = 'ios'
    try {
      await show()
      const dock = document.querySelector('[data-testid="search-dock"]')
      expect(dock?.contains(find('Create player')!)).equals(true)
    } finally {
      Platform.OS = was
    }
  })
})
