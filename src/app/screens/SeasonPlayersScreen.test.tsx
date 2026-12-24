import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'

import type { SeasonCandidatePage, TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import {
  asSeasonPlayerPage,
  type SeasonPlayer,
  type SeasonPlayerPage
} from '../../common/seasons'
import { candidate } from '../../test/fakeCandidateClient'
import { heldTimers } from '../../test/fakeScreenScope'
import { propsAbove } from '../../test/fiberProps'
import {
  fill,
  find,
  layOutAll,
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { measureBoxes } from '../../test/measureBoxes'
import { reachEnd } from '../../test/PagedListStandIn'
import { Reveal, type RevealProps } from '../components/Reveal'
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
const soto = candidate('Juan Soto')

class FakeSeason {
  players: SeasonPlayer[] = [aaron, griffey, betts]
  reads: Array<{ q?: string; cursor?: string }> = []
  removed: string[] = []
  pageSize = 50
  fail: Error | undefined
  refuseRemove: Error | undefined
  nameFails = false
  beforeAdd: () => Promise<void> = async () => undefined
  client = {
    offline: false,
    subscribeOffline: () => () => undefined,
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
    removeSeasonPlayer: async (_id: string, userId: string) => {
      if (this.refuseRemove != null) throw this.refuseRemove
      this.removed.push(userId)
      this.players = this.players.filter(one => one.userId !== userId)
    },
    seasonCandidates: async () =>
      ({ items: [soto], nextCursor: null }) as unknown as SeasonCandidatePage,
    addSeasonPlayer: async (_id: string, userId: string) => {
      await this.beforeAdd()
      this.players = [
        ...this.players,
        player('Juan Soto', { userId, teams: [], added: true })
      ]
    }
  } as unknown as TeamStationClient
}

/** The row that reads `name`, by the words of its title. */
const title = (name: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
    node => node.textContent === name
  )
const revealOf = (name: string): RevealProps =>
  propsAbove<RevealProps>(title(name)!, Reveal)[0]

/** How much of `node` shows, through everything that fades around it. */
const fadeOf = (node: HTMLElement): number => {
  let shown = 1
  for (let at: HTMLElement | null = node; at != null; at = at.parentElement)
    if (at.style.opacity !== '') shown *= Number(at.style.opacity)
  return shown
}

describe('a season’s Players', function () {
  let typing: ReturnType<typeof heldTimers>
  let season: FakeSeason
  let restore: Array<() => void> = []
  // Timers of 500 ms are the typing pause's, held: no wait here is that long.
  beforeEach(() => {
    typing = heldTimers(500)
    restore = [typing.restore, preferMotion(false), measureBoxes()]
    season = new FakeSeason()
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
        <SeasonPlayersScreen client={season.client} seasonId="szn_spring" />
      </SafeAreaProvider>
    )
    // A row closes from the height it was drawn at.
    await layOutAll()
  }
  const type = async (value: string): Promise<void> => {
    await fill('Search players', value)
    await act(async () => {
      typing.fire()
    })
    await settle()
  }

  it('lists everybody once, with their teams, and Remove for those added', async function () {
    await show()
    expect(text()).includes('Spring 2027 · 3 players')
    expect(text()).includes('Not on a team')
    expect(text()).includes('Demo Hawks · Majors')
    expect(find('Remove Hank Aaron from this season')).not.equals(undefined)
    expect(find('Remove Ken Griffey from this season')).not.equals(undefined)
    expect(find('Remove Mookie Betts from this season')).equals(undefined)
  })

  it('counts one player as one, and shows the count without a name', async function () {
    season.players = [betts]
    season.nameFails = true
    await show()
    expect(text()).includes('1 player')
    expect(text()).not.includes('1 players')
    expect(text()).not.includes('Spring 2027')
  })

  it('takes back who was added after asking, closing the row', async function () {
    await show()
    await press('Remove Hank Aaron from this season')
    await settle()
    expect(text()).includes('Remove Hank Aaron from this season?')
    expect(text()).includes('You can add them again.')
    expect(season.removed).deep.equals([])
    await press('Remove Hank Aaron')
    await settle(0)
    expect(season.removed).deep.equals([aaron.userId])
    expect(revealOf('Hank Aaron').shown).equals(false)
    await settle(520)
    expect(title('Hank Aaron')).equals(undefined)
    expect(text()).includes('Spring 2027 · 2 players')
  })

  it('fades the only row out once, as the words for nobody come, with Reduce Motion on', async function () {
    restore.unshift(preferMotion(true))
    season.players = [aaron]
    await show()
    await press('Remove Hank Aaron from this season')
    await settle()
    await press('Remove Hank Aaron')
    const seen: number[] = []
    for (let at = 0; at < 40; at++) {
      const row = title('Hank Aaron')
      seen.push(row == null ? 0 : fadeOf(row))
      await settle(10)
    }
    expect(season.removed).deep.equals([aaron.userId])
    // It never shows again on its way out.
    for (let at = 1; at < seen.length; at++)
      expect(seen[at], `at ${at}`).at.most(seen[at - 1] + 0.001)
    expect(seen[seen.length - 1]).equals(0)
    expect(text()).includes('No players in this season yet')
  })

  it('fades the list as a row leaves it, with Reduce Motion on, the row standing until none of it shows', async function () {
    restore.unshift(preferMotion(true))
    await show()
    await press('Remove Hank Aaron from this season')
    await settle()
    await press('Remove Hank Aaron')
    let dropped: number | undefined
    for (let at = 0; at < 60; at++) {
      await settle(10)
      const row = title('Hank Aaron')
      if (row != null) expect(revealOf('Hank Aaron').shown).equals(true)
      else dropped ??= fadeOf(title('Ken Griffey')!)
    }
    expect(dropped).not.equals(undefined)
    expect(dropped).lessThan(0.3)
    expect(fadeOf(title('Ken Griffey')!)).equals(1)
  })

  it('keeps who is also on a team, and fades their Remove where it stood', async function () {
    await show()
    const above: HTMLElement[] = []
    let box = find('Remove Ken Griffey from this season')!.parentElement
    for (; box != null; box = box.parentElement) above.push(box)
    await press('Remove Ken Griffey from this season')
    await settle()
    expect(text()).includes(
      'They stay in the season while they are on one of its teams.'
    )
    await press('Remove Ken Griffey')
    await settle(0)
    expect(revealOf('Ken Griffey').shown).equals(true)
    await settle(520)
    expect(find('Remove Ken Griffey from this season')).equals(undefined)
    // Its room stays, so their teams beside it do not wrap anew.
    const room = above.find(node => node.isConnected)!
    expect(parseFloat(room.style.width)).greaterThan(0)
    expect(parseFloat(room.style.height)).greaterThan(0)
    expect(text()).includes('Spring 2027 · 3 players')
  })

  it('says why somebody could not be removed, and keeps them', async function () {
    season.refuseRemove = new HttpError(
      'conflict',
      'A draft of this season has picked them.'
    )
    await show()
    await press('Remove Hank Aaron from this season')
    await settle()
    await press('Remove Hank Aaron')
    await settle()
    expect(text()).includes('A draft of this season has picked them.')
    expect(revealOf('Hank Aaron').shown).equals(true)
    expect(text()).includes('Spring 2027 · 3 players')
  })

  it('grows in those added once Add Player has closed', async function () {
    await show()
    await press('Add Player to this season')
    await settle()
    await press('Add Juan S to this season')
    await settle()
    // Behind the scene the list has not moved yet.
    expect(text()).includes('Spring 2027 · 3 players')
    expect(title('Juan Soto')).equals(undefined)
    await press('Cancel')
    await settle(700)
    expect(text()).includes('Spring 2027 · 4 players')
    expect(revealOf('Juan Soto')).include({ shown: true, appear: true })
    expect(revealOf('Mookie Betts').appear).equals(false)
  })

  it('shows somebody whose adding ends after Add Player was closed', async function () {
    await show()
    let answer: () => void = () => undefined
    season.beforeAdd = async () => {
      await new Promise<void>(resolve => {
        answer = resolve
      })
    }
    await press('Add Player to this season')
    await settle()
    await press('Add Juan S to this season')
    await press('Cancel')
    await settle(700)
    expect(text()).includes('Spring 2027 · 3 players')
    await act(async () => {
      answer()
    })
    await settle(700)
    expect(text()).includes('Spring 2027 · 4 players')
    expect(revealOf('Juan Soto')).include({ shown: true, appear: true })
  })

  it('reads nothing again when Add Player closes with nobody added', async function () {
    await show()
    const reads = season.reads.length
    await press('Add Player to this season')
    await settle()
    await press('Cancel')
    await settle(700)
    expect(season.reads).has.length(reads)
  })

  it('shows the first player added to an empty season', async function () {
    season.players = []
    await show()
    expect(text()).includes('No players in this season yet')
    expect(text()).includes('Spring 2027 · 0 players')
    await press('Add Player to this season')
    await settle()
    await press('Add Juan S to this season')
    await press('Cancel')
    await settle(900)
    expect(title('Juan Soto')).not.equals(undefined)
    expect(text()).includes('Spring 2027 · 1 player')
  })

  it('searches once typing pauses, and keeps the season’s count', async function () {
    await show()
    season.reads = []
    await fill('Search players', 'be')
    expect(season.reads).deep.equals([])
    await type(' Betts ')
    expect(season.reads).deep.equals([{ q: 'Betts', cursor: undefined }])
    expect(title('Hank Aaron')).equals(undefined)
    expect(title('Mookie Betts')).not.equals(undefined)
    expect(text()).includes('3 players')
    await type('zzz')
    expect(text()).includes('No players match “zzz”.')
  })

  it('reads the next page at the end of the list', async function () {
    season.players = [
      ...Array.from({ length: season.pageSize }, (_, i) =>
        player(`Player${i} Ohtani`)
      ),
      betts
    ]
    await show()
    expect(text()).includes('51 players')
    expect(title('Mookie Betts')).equals(undefined)
    await act(async () => {
      reachEnd()
    })
    await settle()
    expect(title('Mookie Betts')).not.equals(undefined)
    expect(season.reads.map(read => read.cursor)).deep.equals([undefined, '50'])
  })

  it('tells whoever may not see them so, with nothing to act on', async function () {
    season.fail = new HttpError('forbidden', 'Not yours')
    await show()
    await settle()
    expect(text()).includes(
      'Only this league’s administrators can see a season’s players.'
    )
    expect(find('Add Player to this season')).equals(undefined)
    expect(document.querySelector('input')).equals(null)
  })

  it('says when the players could not load, and retries', async function () {
    season.fail = new Error('socket hang up')
    await show()
    expect(text()).includes('socket hang up')
    // Nobody is added to a list that has not been read, and the header has
    // the pill's height already, so the search below stays put when it joins.
    expect(find('Add Player to this season')).equals(undefined)
    const heading = [...document.querySelectorAll<HTMLElement>('*')].find(
      node =>
        node.children.length === 0 && node.textContent === 'IN THIS SEASON'
    )!
    expect(getComputedStyle(heading.parentElement!).minHeight).equals('48px')
    season.fail = undefined
    await act(async () => {
      ;[...document.querySelectorAll<HTMLElement>('[role="button"]')]
        .find(node => (node.textContent ?? '').includes('Retry'))!
        .click()
    })
    await settle()
    expect(title('Mookie Betts')).not.equals(undefined)
    expect(find('Add Player to this season')).not.equals(undefined)
  })

  it('floats its search at the bottom on a phone', async function () {
    const was = Platform.OS
    Platform.OS = 'ios'
    try {
      await show()
      expect(document.querySelector('[data-testid="search-dock"]')).not.equals(
        null
      )
    } finally {
      Platform.OS = was
    }
  })
})
