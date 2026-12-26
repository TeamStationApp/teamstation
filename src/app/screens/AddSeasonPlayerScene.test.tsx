import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'

import type { RosterCandidate, TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import { candidate } from '../../test/fakeCandidateClient'
import { heldTimers } from '../../test/fakeScreenScope'
import { propsAbove } from '../../test/fiberProps'
import {
  fill,
  find,
  press,
  redraw,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { measureBoxes } from '../../test/measureBoxes'
import { Reveal, type RevealProps } from '../components/Reveal'
import { AddSeasonPlayerScene } from './AddSeasonPlayerScene'

const betts = candidate('Mookie Betts')
const judge = candidate('Aaron Judge')
const names = (from: number, count: number): RosterCandidate[] =>
  Array.from({ length: count }, (_, i) => candidate(`Player${from + i} Ohtani`))

interface Ask {
  q?: string
  after?: string
  signal?: AbortSignal
}
class FakeSeason {
  asks: Ask[] = []
  signals: AbortSignal[] = []
  adds: string[] = []
  offline = false
  /** What each search answers. */
  answer: (ask: Ask) => RosterCandidate[] = () => [judge, betts]
  next: string | null = null
  add: (userId: string) => Promise<void> = async () => undefined
  heard: ((offline: boolean) => void) | undefined
  client = {
    offline: false,
    subscribeOffline: (listener: (offline: boolean) => void) => {
      this.heard = listener
      return () => undefined
    },
    seasonCandidates: async (id: string, ask: Ask) => {
      expect(id).equals('szn_spring')
      this.asks.push({ q: ask.q, after: ask.after })
      if (ask.signal != null) this.signals.push(ask.signal)
      return {
        items: this.answer(ask),
        nextCursor: ask.after == null ? this.next : null
      }
    },
    addSeasonPlayer: async (_id: string, userId: string) => {
      this.adds.push(userId)
      await this.add(userId)
    }
  } as unknown as TeamStationClient
}

describe('Add Player for a season', function () {
  let restore: Array<() => void> = []
  let typing: ReturnType<typeof heldTimers>
  let season: FakeSeason
  let added: string[]
  let closed: number
  beforeEach(() => {
    typing = heldTimers(500)
    restore = [typing.restore, measureBoxes()]
    season = new FakeSeason()
    added = []
    closed = 0
  })
  afterEach(async () => {
    await unmount()
    for (const each of restore) each()
  })
  const show = async (visible = true): Promise<void> => {
    await redraw(
      <AddSeasonPlayerScene
        client={season.client}
        seasonId="szn_spring"
        visible={visible}
        onAdded={userId => added.push(userId)}
        onClose={() => closed++}
      />
    )
    await settle(20)
  }
  const type = async (value: string): Promise<void> => {
    await fill('Search players', value)
    await act(async () => {
      typing.fire()
    })
    await settle(20)
  }
  const cardOf = (label: string): RevealProps =>
    propsAbove<RevealProps>(find(label)!, Reveal)[0]

  it('adds with one tap, closes the card, says so and stays for the next', async function () {
    await show()
    expect(season.asks).deep.equals([{ q: '', after: undefined }])
    await press('Add Aaron J to this season')
    await settle(0)
    expect(season.adds).deep.equals([judge.userId])
    expect(added).deep.equals([judge.userId])
    expect(text()).includes('Added Aaron J')
    await settle(400)
    // Its card closed and left the list; the scene is still up.
    expect(find('Add Aaron J to this season')).equals(undefined)
    expect(cardOf('Add Mookie B to this season').shown).equals(true)
    expect(closed).equals(0)
    await press('Cancel')
    expect(closed).equals(1)
  })

  it('writes once for two taps, and keeps the card when it is refused or lost', async function () {
    let refuse: (error: unknown) => void = () => undefined
    season.add = async () => {
      await new Promise((_resolve, reject) => {
        refuse = reject
      })
    }
    await show()
    await act(async () => {
      find('Add Mookie B to this season')!.click()
      find('Add Mookie B to this season')!.click()
      find('Add Aaron J to this season')!.click()
    })
    expect(season.adds).deep.equals([betts.userId])
    await act(async () => {
      refuse(new HttpError('notFound', 'Choose a player of this league'))
    })
    expect(text()).includes('Choose a player of this league')
    expect(cardOf('Add Mookie B to this season').shown).equals(true)
    await act(async () => {
      find('Add Mookie B to this season')!.click()
    })
    await act(async () => {
      refuse(new Error('socket hang up'))
    })
    expect(text()).includes('Unable to add the player. Please try again.')
    expect(added).deep.equals([])
    season.add = async () => undefined
    await press('Add Mookie B to this season')
    expect(added).deep.equals([betts.userId])
  })

  it('asks once typing pauses, and reads the next page at the end', async function () {
    season.answer = ask => (ask.after == null ? names(0, 50) : names(50, 3))
    season.next = 'page2'
    await show()
    season.asks = []
    await fill('Search players', 'Pl')
    await fill('Search players', 'Player')
    expect(season.asks).deep.equals([])
    season.next = null
    await type('Player5 ')
    expect(season.asks).deep.equals([{ q: 'Player5', after: undefined }])
    season.answer = () => []
    await type('zzz')
    expect(text()).includes('No players match “zzz”.')
    await type('')
    expect(text()).includes('No other players of this league to add.')
  })

  it('goes on past an empty page of a search that has more', async function () {
    season.answer = ask => (ask.after == null ? [] : [betts])
    season.next = 'on'
    await show()
    expect(season.asks.map(ask => ask.after)).deep.equals([undefined, 'on'])
    expect(find('Add Mookie B to this season')).not.equals(undefined)
  })

  it('says what failed, with Retry, and waits for signal', async function () {
    let error: Error | undefined = new HttpError('forbidden', 'Not yours')
    season.answer = () => {
      if (error != null) throw error
      return [betts]
    }
    await show()
    expect(text()).includes('Not yours')
    error = new Error('socket hang up')
    await press('Retry')
    await settle(20)
    expect(text()).includes('Unable to load players. Please try again.')
    error = undefined
    await press('Retry')
    await settle(20)
    expect(find('Add Mookie B to this season')).not.equals(undefined)

    const asked = season.asks.length
    await act(async () => {
      season.heard!(true)
    })
    await settle(20)
    expect(text()).includes('Searching needs a connection.')
    expect(season.asks).has.length(asked)
    await act(async () => {
      season.heard!(false)
    })
    await settle(20)
    expect(season.asks).has.length(asked + 1)
  })

  it('asks for the server until the signal is back, and lists the people again', async function () {
    // Each wait is twice the last.
    const first = heldTimers(5000)
    const second = heldTimers(10_000)
    const waits = {
      pending: () => first.pending() + second.pending(),
      fire: () => {
        const held = first.pending() > 0 ? first : second
        held.fire()
      },
      restore: () => {
        second.restore()
        first.restore()
      }
    }
    try {
      await show()
      const { client } = season
      let reached = false
      season.answer = () => {
        if (!reached) throw new Error('socket hang up')
        // A request that gets through is what tells the client.
        if (client.offline) {
          client.offline = false
          season.heard!(false)
        }
        return [betts]
      }
      await act(async () => {
        client.offline = true
        season.heard!(true)
      })
      await settle(300)
      expect(text()).includes('Searching needs a connection.')
      for (const signal of [false, true]) {
        reached = signal
        expect(waits.pending()).equals(1)
        await act(async () => {
          waits.fire()
        })
        await settle(300)
        expect(find('Add Mookie B to this season') != null).equals(signal)
      }
      expect(waits.pending()).equals(0)
      // Opened with no signal, it asks at once.
      await show(false)
      await settle(700)
      client.offline = true
      season.asks = []
      await show()
      await settle(300)
      expect(season.asks[0]).deep.equals({ q: '', after: undefined })
      expect(find('Add Mookie B to this season')).not.equals(undefined)
    } finally {
      waits.restore()
    }
  })

  it('asks as the network comes back, not after the wait, and never twice at once', async function () {
    const waits = heldTimers(5000)
    try {
      await show()
      await act(async () => {
        season.heard!(true)
      })
      await settle(20)
      season.asks = []
      expect(waits.pending()).equals(1)
      await act(async () => {
        window.dispatchEvent(new window.Event('online'))
        window.dispatchEvent(new window.Event('online'))
      })
      await settle(20)
      expect(season.asks).deep.equals([{ q: '', after: undefined }])
      expect(waits.pending()).equals(0)
      // The scene gone, nothing asks any more.
      await unmount()
      window.dispatchEvent(new window.Event('online'))
      expect(season.asks).has.length(1)
    } finally {
      waits.restore()
    }
  })

  it('lets go of a search that was typed over, and of any as it closes', async function () {
    await show()
    await type('Mook')
    await type('Aaron')
    expect(season.signals.map(one => one.aborted)).deep.equals([
      true,
      true,
      false
    ])
    await unmount()
    expect(season.signals.map(one => one.aborted)).deep.equals([
      true,
      true,
      true
    ])
  })

  it('fades the list as a card leaves it, with Reduce Motion on', async function () {
    await show()
    const list = (): string =>
      document.querySelector<HTMLElement>('[data-testid="Candidate list"]')!
        .style.opacity
    expect(list()).equals('1')
    const seen: number[] = []
    await press('Add Aaron J to this season')
    for (let at = 0; at < 60; at++) {
      await settle(10)
      const there = find('Add Aaron J to this season') != null
      // The next card takes the place while nothing of the list shows.
      if (!there && seen.length === 0) seen.push(Number(list()))
    }
    expect(seen).has.length(1)
    expect(seen[0]).lessThan(0.3)
    expect(list()).equals('1')
  })

  it('does not show the only card again as it leaves, with Reduce Motion on', async function () {
    season.answer = () => [judge]
    await show()
    await settle(400)
    const list = document.querySelector<HTMLElement>(
      '[data-testid="Candidate list"]'
    )!
    const seen: string[] = []
    await press('Add Aaron J to this season')
    for (let at = 0; at < 30; at++) {
      await settle(10)
      seen.push(list.style.opacity)
    }
    // The words for nobody take its place in one fade, the list's own.
    expect(find('Add Aaron J to this season')).equals(undefined)
    expect(new Set(seen)).deep.equals(new Set(['1']))
  })

  it('starts afresh each time it opens', async function () {
    await show()
    await type('Mook')
    await show(false)
    season.asks = []
    await show()
    expect(
      (find('Search players') as HTMLInputElement | undefined)?.value ??
        document.querySelector<HTMLInputElement>('input')!.value
    ).equals('')
    expect(season.asks).deep.equals([{ q: '', after: undefined }])
  })
})
