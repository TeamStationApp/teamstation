import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'

import type {
  RosterCandidate,
  SeasonCandidatePage,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import {
  asSeasonPlayerPage,
  type CreateSeasonPlayer,
  type SeasonPlayer,
  type SeasonPlayerChanges,
  type SeasonPlayerPage
} from '../../common/seasons'
import { candidate } from '../../test/fakeCandidateClient'
import { heldTimers } from '../../test/fakeScreenScope'
import { FakeSearchServer } from '../../test/fakeSearchSocket'
import { innerProp, outerProp } from '../../test/fiberProps'
import {
  buttons,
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
import {
  NO_SECURE_SOURCE_MESSAGE,
  refusingSource,
  uuidAfter,
  withSecureSource
} from '../../test/secureSource'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { SearchSocketFactoryContext } from '../hooks/searchSocketFactory'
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
/** Somebody of the league, named in full as its administrators read them. */
const other = (
  name: string,
  over: Partial<RosterCandidate> = {}
): RosterCandidate => candidate(name, { shortName: name, ...over })
const REFUSED = 'Only this league’s administrators can see a season’s players.'

class FakeSeason {
  players: SeasonPlayer[] = [aaron, griffey, betts]
  others: RosterCandidate[] = [other('Juan Soto')]
  reads: Array<{ q?: string; cursor?: string; limit?: number }> = []
  asked: Array<{ q?: string; after?: string }> = []
  saves: SeasonPlayerChanges[] = []
  /** The request key of each Save. */
  keys: Array<string | undefined> = []
  creates: CreateSeasonPlayer[] = []
  fail: Error | undefined
  refuseSave: Error | undefined
  nameFails = false
  /** Holds each read of the season until it is let go. */
  hold: ((q: string) => Promise<void>) | undefined
  onCreate: (body: CreateSeasonPlayer) => SeasonPlayer = body =>
    player(`${body.name.firstName} ${body.name.lastName}`.trim(), {
      teams: [],
      added: true
    })

  client = {
    season: async () => {
      if (this.nameFails) throw new Error('socket hang up')
      return { name: 'Spring 2027' }
    },
    seasonPlayers: async (
      id: string,
      ask: { q?: string; cursor?: string; limit?: number }
    ): Promise<SeasonPlayerPage> => {
      expect(id).equals('szn_spring')
      this.reads.push({ q: ask.q, cursor: ask.cursor, limit: ask.limit })
      await this.hold?.(ask.q ?? '')
      if (this.fail != null) throw this.fail
      const q = (ask.q ?? '').toLowerCase()
      const all = this.players.filter(one => one.name.toLowerCase().includes(q))
      const from = Number(ask.cursor ?? 0)
      const to = from + ask.limit!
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
      ask: { q?: string; after?: string; limit?: number }
    ) => {
      this.asked.push({ q: ask.q, after: ask.after })
      const q = (ask.q ?? '').toLowerCase()
      const all = this.others.filter(one =>
        one.shortName.toLowerCase().includes(q)
      )
      const from = Number(ask.after ?? 0)
      const to = from + ask.limit!
      const page: unknown = {
        items: all.slice(from, to),
        nextCursor: to < all.length ? String(to) : null
      }
      return page as SeasonCandidatePage
    },
    saveSeasonPlayers: async (
      _id: string,
      changes: SeasonPlayerChanges,
      key?: string
    ) => {
      this.saves.push(changes)
      this.keys.push(key)
      if (this.refuseSave != null) throw this.refuseSave
      return { added: changes.add, removed: changes.remove }
    },
    createSeasonPlayer: async (_id: string, body: CreateSeasonPlayer) => {
      this.creates.push(body)
      return this.onCreate(body)
    }
  } as unknown as TeamStationClient
}

const switchOf = (name: string): HTMLInputElement | null =>
  document.querySelector<HTMLInputElement>(
    `input[role="switch"][aria-label="Remove ${name}"],` +
      `input[role="switch"][aria-label="Add ${name}"]`
  )
/** The names with a switch, in the order drawn. */
const names = (): string[] =>
  [...document.querySelectorAll('input[role="switch"]')].map(node =>
    node.getAttribute('aria-label')!.replace(/^(Remove|Add) /, '')
  )
const flip = async (name: string): Promise<void> => {
  await act(async () => {
    switchOf(name)!.click()
  })
}
const input = (label: string): HTMLInputElement =>
  document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
const key = async (name: string): Promise<void> => {
  await act(async () => {
    input('Search players').dispatchEvent(
      new window.KeyboardEvent('keydown', { key: name, bubbles: true })
    )
  })
}
const listed = (id: string): Element | null =>
  document.querySelector(`[data-testid="pool-list-${id}"]`)
/** The words of the error line, or none while it is shut. */
const errorLine = (): string =>
  document.querySelector('[data-testid="pool-search-error"]')?.textContent ?? ''
/** The dialog's own Cancel, over the screen's. */
const cancelDialog = async (): Promise<void> => {
  await act(async () => {
    buttons()
      .filter(node => node.textContent === 'Cancel')
      .at(-1)!
      .click()
  })
}
/** The live Save: a disabled copy, hidden from assistive tech, is under it. */
const saveButton = (): HTMLElement =>
  buttons().find(
    node =>
      node.textContent === 'Save' &&
      node.closest('[aria-hidden="true"]') === null
  )!
const save = async (): Promise<void> => {
  await act(async () => {
    saveButton().click()
  })
  await settle(0)
}
const saveOff = (): boolean =>
  saveButton().getAttribute('aria-disabled') === 'true'

describe('a season’s Players', function () {
  let typing: ReturnType<typeof heldTimers>
  let season: FakeSeason
  let server: FakeSearchServer
  let left = 0
  /** The check the screen holds now, as the shell would ask it. */
  let leaveCheck: (() => Promise<boolean>) | undefined
  let restore: Array<() => void> = []
  // Timers of 500 ms are the typing pause's, held: no wait here is that long.
  beforeEach(() => {
    typing = heldTimers(500)
    restore = [typing.restore, preferMotion(false), measureBoxes()]
    season = new FakeSeason()
    server = new FakeSearchServer()
    left = 0
    leaveCheck = undefined
  })
  afterEach(async () => {
    await unmount()
    for (const each of restore) each()
  })
  const show = async (presence = createModalPresence()): Promise<void> => {
    await mount(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 390, height: 844 },
          insets: { top: 0, right: 0, bottom: 0, left: 0 }
        }}
      >
        <ModalPresenceProvider presence={presence}>
          <SearchSocketFactoryContext.Provider value={server.factory}>
            <SeasonPlayersScreen
              client={season.client}
              seasonId="szn_spring"
              onBack={() => {
                left++
              }}
              onBeforeLeave={check => {
                leaveCheck = check
                return () => {
                  if (leaveCheck === check) leaveCheck = undefined
                }
              }}
            />
          </SearchSocketFactoryContext.Provider>
        </ModalPresenceProvider>
      </SafeAreaProvider>
    )
    await layOutAll()
    await settle(400)
  }
  const pause = async (): Promise<void> => {
    await act(async () => {
      typing.fire()
    })
    await settle(400)
  }
  const type = async (value: string): Promise<void> => {
    await fill('Search players', value)
    await pause()
  }
  const list = (): HTMLElement =>
    document.querySelector<HTMLElement>('[data-testid="pool-search-list"]')!
  interface RowProps {
    row: { choice: { id: string } }
    fresh: boolean
    onChoose: (row: unknown) => void
    onRemove: (row: unknown) => void
  }
  /** Every row the list holds, as it would draw it now: most are off screen. */
  const drawn = (): RowProps[] => {
    const renderItem = outerProp<
      (info: unknown) => React.ReactElement<RowProps>
    >(list(), 'renderItem')
    return outerProp<unknown[]>(list(), 'data').map(
      (item, index) => renderItem({ item, index }).props
    )
  }
  const flipAll = async (add: boolean): Promise<void> => {
    const rows = drawn()
    await act(async () => {
      for (const { row, onChoose, onRemove } of rows)
        if (add) onChoose(row)
        else onRemove(row)
    })
  }
  const readOn = async (): Promise<void> => {
    const onEndReached = outerProp<(info: { distanceFromEnd: number }) => void>(
      list(),
      'onEndReached'
    )
    await act(async () => {
      onEndReached({ distanceFromEnd: 0 })
    })
    await settle(400)
  }

  it('lists everybody once with a switch, locked on for whoever is there by a team alone', async function () {
    await show()
    expect(text()).includes('Spring 2027 · 3 players')
    expect(text()).includes('Not on a team')
    expect(text()).includes('Demo Hawks · Majors')
    expect(names()).deep.equals(['Hank Aaron', 'Ken Griffey', 'Mookie Betts'])
    for (const [name, locked] of [
      ['Hank Aaron', false],
      ['Ken Griffey', false],
      ['Mookie Betts', true]
    ] as const) {
      expect(switchOf(name)!.checked, name).equals(true)
      expect(switchOf(name)!.disabled, name).equals(locked)
    }
    expect(season.reads).deep.equals([{ q: '', cursor: undefined, limit: 100 }])
    expect(saveOff()).equals(true)
    // It asks no search socket, so it never waits on one either.
    expect(server.made).has.length(0)
  })

  it('counts one player as one, and shows the count without a name', async function () {
    season.players = [betts]
    season.nameFails = true
    await show()
    expect(text()).includes('1 player')
    expect(text()).not.includes('1 players')
    expect(text()).not.includes('Spring 2027')
  })

  it('says it is loading, and then who is there or that nobody is', async function () {
    let answer: () => void = () => undefined
    season.hold = async () => {
      await new Promise<void>(resolve => {
        answer = resolve
      })
    }
    season.players = []
    await show()
    expect(listed('loading')!.textContent).equals('Loading players…')
    expect(document.querySelector('[role="progressbar"]')).equals(null)
    await act(async () => {
      answer()
    })
    // Both are drawn while the one fades into the other.
    expect(listed('nobody')!.textContent).equals(
      'No players in this season yet'
    )
    expect(listed('loading')).not.equals(null)
    await settle(520)
    expect(listed('loading')).equals(null)
    expect(text()).includes('Spring 2027 · 0 players')
  })

  it('reads on at the end of the list, and offers Retry at its foot', async function () {
    season.players = [
      ...Array.from({ length: 100 }, (_, i) => player(`Player${i} Ohtani`)),
      betts
    ]
    await show()
    expect(text()).includes('101 players')
    season.fail = new Error('socket hang up')
    await readOn()
    // The list reports its end again as the foot grows to say so.
    await readOn()
    const foot = document.querySelector('[data-testid="paged-list-end-failed"]')
    expect(foot).not.equals(null)
    expect(listed('players')).not.equals(null)
    season.fail = undefined
    await act(async () => {
      foot!.querySelector<HTMLElement>('[role="button"]')!.click()
    })
    await settle(400)
    expect(season.reads.map(read => read.cursor)).deep.equals([
      undefined,
      '100',
      '100'
    ])
  })

  it('says when the players could not load, and retries', async function () {
    season.fail = new Error('socket hang up')
    await show()
    expect(listed('failed')!.textContent).includes('socket hang up')
    season.fail = undefined
    await act(async () => {
      listed('failed')!.querySelector<HTMLElement>('[role="button"]')!.click()
    })
    await settle(520)
    expect(listed('failed')).equals(null)
    expect(names()).includes('Mookie Betts')
  })

  it('cross-fades the whole page to who may see them, with nothing to act on', async function () {
    season.fail = new HttpError('forbidden', 'Not yours')
    await show()
    await settle(400)
    expect(text()).includes('Players')
    expect(text()).includes(REFUSED)
    expect(text()).not.includes('Not yours')
    for (const gone of ['Save', 'Cancel', 'Create player'])
      expect(find(gone), gone).equals(undefined)
    expect(document.querySelector('input')).equals(null)
  })

  it('searches the season and then the rest of the league, once typing pauses', async function () {
    season.others = [other('Hank Greenberg')]
    await show()
    season.reads = []
    await fill('Search players', 'Hank')
    expect(season.reads).deep.equals([])
    // What stood there stays until the answer lands.
    expect(names()).has.length(3)
    await pause()
    expect(season.reads).deep.equals([
      { q: 'Hank', cursor: undefined, limit: 50 }
    ])
    expect(season.asked).deep.equals([{ q: 'Hank', after: undefined }])
    expect(names()).deep.equals(['Hank Aaron', 'Hank Greenberg'])
    expect(switchOf('Hank Greenberg')!.checked).equals(false)
    expect(text()).includes('3 players')
    expect(text()).not.includes('Search needs a connection.')
    await type('zzz')
    expect(listed('no match')!.textContent).equals('Nothing matches.')
    // Clearing it draws the season again at once, asking nothing.
    season.reads = []
    await fill('Search players', '')
    await settle(400)
    expect(names()).has.length(3)
    expect(season.reads).deep.equals([])
  })

  it('reads all the season has of a name before the league’s others, from its two cursors', async function () {
    season.players = Array.from({ length: 60 }, (_, i) =>
      player(`Aa${String(i).padStart(2, '0')} Ripken`)
    )
    season.others = Array.from({ length: 55 }, (_, i) =>
      other(`Zz${String(i).padStart(2, '0')} Ripken`)
    )
    await show()
    for (const q of ['Ripken', 'Ripke']) {
      season.reads = []
      season.asked = []
      await type(q)
      for (let page = 0; page < 3; page++) await readOn()
      expect(season.reads.map(read => read.cursor)).deep.equals([
        undefined,
        '50'
      ])
      // The league's first page, asked beside the season's, is asked once,
      // and again only for another text.
      expect(season.asked).deep.equals([
        { q, after: undefined },
        { q, after: '50' }
      ])
      const order = outerProp<Array<{ choice: { name: string } }>>(
        list(),
        'data'
      ).map(row => row.choice.name)
      expect(order).has.length(115)
      expect(order).deep.equals([...order].sort())
    }
  })

  it('fades in nobody the list only scrolls to', async function () {
    season.players = Array.from({ length: 150 }, (_, i) =>
      player(`Player${i} Ohtani`)
    )
    await show()
    expect(drawn().filter(row => row.fresh)).has.length(0)
    await readOn()
    expect(drawn()).has.length(150)
    expect(drawn().filter(row => row.fresh)).has.length(0)
  })

  it('makes no row again for a letter typed, until its search answers', async function () {
    await show()
    const made = (): unknown[] => [
      outerProp(list(), 'data'),
      outerProp(list(), 'renderItem')
    ]
    const before = made()
    for (const typed of ['G', 'Gr']) {
      await fill('Search players', typed)
      expect(made()[0]).equals(before[0])
      expect(made()[1]).equals(before[1])
    }
    await pause()
    const answered = made()
    expect(answered[0]).not.equals(before[0])
    await fill('Search players', 'Gri')
    expect(made()[0]).equals(answered[0])
    expect(made()[1]).equals(answered[1])
  })

  it('says nobody is there once everybody is switched off', async function () {
    season.players = [aaron, griffey]
    await show()
    await flipAll(false)
    await settle(520)
    await settle(600)
    expect(listed('players')).equals(null)
    expect(listed('nobody')!.textContent).equals(
      'No players in this season yet'
    )
    // The words stay while a search is asked.
    await fill('Search players', 'Soto')
    expect(listed('nobody')).not.equals(null)
    expect(listed('loading')).equals(null)
    await pause()
    expect(names()).deep.equals(['Juan Soto'])
  })

  it('reads on when everybody read is switched off, with a Retry if it fails', async function () {
    season.players = [
      ...Array.from({ length: 100 }, (_, i) =>
        player(`Player${i} Ohtani`, { teams: [], added: true })
      ),
      betts
    ]
    await show()
    season.fail = new Error('socket hang up')
    await flipAll(false)
    await settle(520)
    await settle(600)
    expect(listed('failed')!.textContent).includes(
      'The players could not load.'
    )
    expect(season.reads.map(read => read.cursor)).deep.equals([
      undefined,
      '100'
    ])
    season.fail = undefined
    await act(async () => {
      listed('failed')!.querySelector<HTMLElement>('[role="button"]')!.click()
    })
    await settle(1000)
    expect(names()).deep.equals(['Mookie Betts'])
    expect(season.reads.map(read => read.cursor)).deep.equals([
      undefined,
      '100',
      '100'
    ])
  })

  it('cross-fades the list with the words of a search nobody matches, each way, the list never blanked first', async function () {
    // How far the list itself fades, inside the layer that cross-fades.
    const lowest = async (change: () => Promise<void>): Promise<number> => {
      const seen: number[] = []
      const watch = setInterval(() => {
        const list = document.querySelector('[data-testid="pool-search-list"]')
        if (list != null)
          seen.push(Number(getComputedStyle(list.parentElement!).opacity))
      }, 5)
      try {
        await change()
        await settle(600)
      } finally {
        clearInterval(watch)
      }
      return Math.min(...seen)
    }
    await show()
    const toWords = await lowest(async () => {
      await type('Nobody')
    })
    expect(toWords).equals(1)
    expect(listed('players')).equals(null)
    expect(listed('no match')).not.equals(null)
    const back = await lowest(async () => {
      await fill('Search players', '')
    })
    expect(back).equals(1)
    expect(names()).has.length(3)
    // From one list to the other there are no words to cross-fade with, so
    // the list fades in afresh.
    const turned = await lowest(async () => {
      await type('Griffey')
    })
    expect(turned).lessThan(0.9)
    expect(names()).has.length(1)
  })

  it('drops a slow answer to an earlier search', async function () {
    await show()
    const waiting = new Map<string, () => void>()
    season.hold = async q => {
      await new Promise<void>(resolve => waiting.set(q, resolve))
    }
    await type('Hank')
    await type('Mookie')
    await act(async () => {
      waiting.get('Mookie')!()
    })
    await settle(400)
    expect(names()).deep.equals(['Mookie Betts'])
    await act(async () => {
      waiting.get('Hank')!()
    })
    await settle(400)
    expect(names()).deep.equals(['Mookie Betts'])
  })

  it('adds by keyboard, clears the search with the cursor in it, and draws who was added first', async function () {
    await show()
    await type('Soto')
    const [soto] = names()
    input('Search players').focus()
    await key('ArrowDown')
    await key('Enter')
    await settle(400)
    expect(input('Search players').value).equals('')
    expect(document.activeElement).equals(input('Search players'))
    expect(names()[0]).equals(soto)
    expect(names()).has.length(4)
    expect(switchOf(soto)!.checked).equals(true)
    // Nothing is written until Save.
    expect(season.saves).deep.equals([])
    expect(saveOff()).equals(false)
    // Switched off again, it fades out before it goes, and nothing is left.
    await flip(soto)
    expect(names()).includes(soto)
    await settle(520)
    expect(names()).not.includes(soto)
    expect(saveOff()).equals(true)
  })

  it('fades out who is switched off, and leaves with nothing written on Cancel', async function () {
    await show()
    await flip('Hank Aaron')
    expect(names()).includes('Hank Aaron')
    await settle(520)
    expect(names()).deep.equals(['Ken Griffey', 'Mookie Betts'])
    // A search still finds them, switched off.
    await type('Aaron')
    expect(switchOf('Hank Aaron')!.checked).equals(false)
    await press('Cancel')
    expect(left).equals(1)
    expect(season.saves).deep.equals([])
  })

  /** Asks to leave, as a Back does, and says what came of it. */
  const back = async (): Promise<{ answer?: boolean }> => {
    const asked: { answer?: boolean } = {}
    await act(async () => {
      leaveCheck!()
        .then(answer => {
          asked.answer = answer
        })
        .catch(() => undefined)
    })
    await settle(400)
    return asked
  }
  const QUESTION = 'Leave without saving?'

  it('holds a Back only while something is unsaved, and answers it once the question has gone', async function () {
    await show()
    expect(leaveCheck).equals(undefined)
    await flip('Hank Aaron')
    const first = await back()
    expect(text()).includes(QUESTION)
    // Another Back under the question adds no second one.
    expect((await back()).answer).equals(false)
    expect(first.answer).equals(undefined)
    await press('Keep editing')
    expect(first.answer, 'the dialog is still leaving').equals(undefined)
    await settle(520)
    expect(first.answer).equals(false)
    expect(text()).not.includes(QUESTION)
    expect(saveOff()).equals(false)
    const second = await back()
    await press('Leave')
    await settle(520)
    expect(second.answer).equals(true)
    // The move goes on to ask again, and is let through.
    expect((await back()).answer).equals(true)
    expect(season.saves).deep.equals([])
  })

  it('saves after a Leave whose move led back here', async function () {
    await show()
    await flip('Hank Aaron')
    const asked = await back()
    await press('Leave')
    await settle(520)
    expect(asked.answer).equals(true)
    await save()
    expect(season.saves.length).equals(1)
    expect(left).equals(1)
  })

  it('asks nothing while a player is made and nothing is unsaved', async function () {
    let made = (): void => undefined
    const send = season.client.createSeasonPlayer.bind(season.client)
    season.client.createSeasonPlayer = async (...sent) => {
      await new Promise<void>(resolve => {
        made = resolve
      })
      return await send(...sent)
    }
    await show()
    await press('Create player')
    await fill('Last name', 'Ichiro')
    await press('Add to season')
    expect((await back()).answer).equals(true)
    expect(text()).not.includes(QUESTION)
    await act(async () => {
      made()
    })
  })

  it('puts away a dialog that is open before it asks', async function () {
    await show()
    await flip('Hank Aaron')
    await press('Create player')
    expect(input('First name')).not.equals(null)
    const asked = await back()
    await settle(520)
    expect(input('First name')).equals(null)
    expect(text()).includes(QUESTION)
    await press('Keep editing')
    await settle(520)
    expect(asked.answer).equals(false)
  })

  it('waits for any other dialog to go before it asks, and before it answers', async function () {
    const presence = createModalPresence()
    await show(presence)
    await flip('Hank Aaron')
    let done = presence.show()
    const asked = await back()
    expect(text()).not.includes(QUESTION)
    await act(async () => {
      done()
    })
    await settle(400)
    expect(text()).includes(QUESTION)
    await act(async () => {
      done = presence.show()
    })
    await press('Keep editing')
    await settle(1000)
    expect(asked.answer).equals(undefined)
    await act(async () => {
      done()
    })
    await settle(50)
    expect(asked.answer).equals(false)
  })

  it('leaves once, with no question left, when the Save ends under it', async function () {
    let saved = (): void => undefined
    const send = season.client.saveSeasonPlayers.bind(season.client)
    season.client.saveSeasonPlayers = async (...sent) => {
      await new Promise<void>(resolve => {
        saved = resolve
      })
      return await send(...sent)
    }
    await show()
    for (const choice of [undefined, 'Leave']) {
      left = 0
      if (switchOf('Hank Aaron') != null) await flip('Hank Aaron')
      await save()
      const asked = await back()
      expect(text()).includes(QUESTION)
      if (choice != null) {
        await press(choice)
        await settle(520)
      }
      await act(async () => {
        saved()
      })
      await settle(520)
      // It leaves after the dialog has gone.
      await settle(100)
      expect(text()).not.includes(QUESTION)
      // Its own way out when it was still asking, else the move it let go.
      expect(asked.answer).equals(choice != null)
      expect(left).equals(choice == null ? 1 : 0)
      await unmount()
      await show()
    }
  })

  it('leaves when the Save ends before the question is drawn', async function () {
    let saved = (): void => undefined
    const send = season.client.saveSeasonPlayers.bind(season.client)
    season.client.saveSeasonPlayers = async (...sent) => {
      await new Promise<void>(resolve => {
        saved = resolve
      })
      return await send(...sent)
    }
    await show()
    await flip('Hank Aaron')
    await save()
    let answer: boolean | undefined
    // One `act` draws nothing until it ends, as a phone's Back does not.
    await act(async () => {
      leaveCheck!()
        .then(accepted => {
          answer = accepted
        })
        .catch(() => undefined)
      saved()
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    await settle(520)
    expect(answer).equals(false)
    expect(text()).not.includes(QUESTION)
    expect(left).equals(1)
  })

  it('saves 120 changes in one request, and leaves', async function () {
    season.players = Array.from({ length: 60 }, (_, i) =>
      player(`Own${i} Ripken`, { teams: [], added: true })
    )
    season.others = Array.from({ length: 60 }, (_, i) =>
      other(`Other${i} Ripken`, { userId: `usr_other${i}` })
    )
    await show()
    await flipAll(false)
    await settle(520)
    await type('Other')
    await readOn()
    await flipAll(true)
    await settle(400)
    await save()
    await settle()
    expect(season.saves).has.length(1)
    expect(season.saves[0].add).has.length(60)
    expect(season.saves[0].remove).has.length(60)
    expect(left).equals(1)
  })

  it('says why a Save failed, keeps everything staged, and sends the same again', async function () {
    await show()
    await flip('Hank Aaron')
    await settle(520)
    await withSecureSource(refusingSource, async () => {
      await save()
      await settle(400)
    })
    expect(errorLine()).equals(NO_SECURE_SOURCE_MESSAGE)
    expect(season.saves).deep.equals([])
    for (const [refusal, words] of [
      [
        new HttpError('conflict', 'Hank Aaron: Picked in Spring draft.'),
        'Hank Aaron: Picked in Spring draft.'
      ],
      [
        new HttpError('rateLimited', 'Too many requests. Try again soon.'),
        'Too many requests. Try again soon.'
      ]
    ] as const) {
      season.refuseSave = refusal
      await save()
      await settle(400)
      expect(errorLine()).equals(words)
      expect(left).equals(0)
      expect(names()).deep.equals(['Ken Griffey', 'Mookie Betts'])
      expect(saveOff()).equals(false)
    }
    season.refuseSave = undefined
    await save()
    await settle(520)
    expect(errorLine()).equals('')
    expect(left).equals(1)
    expect(season.saves).has.length(3)
    for (const sent of season.saves)
      expect(sent).deep.equals({ add: [], remove: [aaron.userId] })
    // One key for them all: a Save whose answer was lost is not made twice.
    expect(season.keys[0]).matches(uuidAfter(''))
    expect(new Set(season.keys).size).equals(1)
  })

  it('sends other changes under a key of their own', async function () {
    const carew = player('Rod Carew', { added: true, teams: [] })
    season.players = [aaron, carew]
    await show()
    season.refuseSave = new HttpError('rateLimited', 'Try again soon.')
    await flip('Hank Aaron')
    await settle(520)
    await save()
    await settle(400)
    await flip('Rod Carew')
    await settle(520)
    await save()
    await settle(400)
    expect(season.saves.map(sent => sent.remove.length)).deep.equals([1, 2])
    expect(new Set(season.keys).size).equals(2)
  })

  it('asks before it takes back somebody a team also has', async function () {
    await show()
    await flip('Hank Aaron')
    await flip('Ken Griffey')
    await settle(520)
    await save()
    await settle(400)
    expect(season.saves).deep.equals([])
    // Hank Aaron is on no team, so the question is about one of the two.
    expect(text()).includes('Remove Ken Griffey from this season?')
    expect(text()).includes(
      'They stay in the season while they are on one of its teams.'
    )
    await press('Remove')
    await settle(400)
    expect(season.saves).deep.equals([
      { add: [], remove: [aaron.userId, griffey.userId] }
    ])
    expect(left).equals(1)
  })

  it('names everybody it asks about when a team has several', async function () {
    season.players = [griffey, player('Tony Gwynn', { added: true })]
    await show()
    await flip('Ken Griffey')
    await flip('Tony Gwynn')
    await save()
    await settle(400)
    expect(text()).includes('Remove 2 players from this season?')
    expect(text()).includes('Ken Griffey, Tony Gwynn. They stay in the season')
  })

  it('creates the player typed, with one operation id until the dialog closes', async function () {
    await show()
    await type('Rickey Nelson Henderson')
    await withSecureSource(refusingSource, async () => {
      await press('Create player')
    })
    expect(text()).includes(NO_SECURE_SOURCE_MESSAGE)
    expect(input('First name')).equals(null)
    await press('Create player')
    expect(input('First name').value).equals('Rickey Nelson')
    expect(input('Last name').value).equals('Henderson')
    const make = season.onCreate
    season.onCreate = () => {
      throw new Error('Connection interrupted')
    }
    await press('Add to season')
    await settle(400)
    expect(text()).includes('Connection interrupted')
    season.onCreate = make
    await press('Add to season')
    await settle(600)
    expect(season.creates).has.length(2)
    expect(season.creates[0].operationId).matches(uuidAfter(''))
    expect(season.creates[1]).deep.equals(season.creates[0])
    expect(season.creates[0].name).deep.equals({
      firstName: 'Rickey Nelson',
      lastName: 'Henderson'
    })
    // Written at once, so there is nothing to save; it stands first.
    expect(input('First name')).equals(null)
    expect(input('Search players').value).equals('')
    expect(names()[0]).equals('Rickey Nelson Henderson')
    expect(switchOf(names()[0])!.checked).equals(true)
    expect(text()).includes('Spring 2027 · 4 players')
    expect(saveOff()).equals(true)
    await press('Create player')
    expect(input('First name').value).equals('')
    await fill('First name', 'Rollie')
    await press('Add to season')
    await settle(400)
    expect(season.creates[2].operationId).not.equals(
      season.creates[0].operationId
    )
    // Taken back before leaving, it is removed by Save.
    await flip('Rollie')
    await save()
    await settle(400)
    expect(season.saves).deep.equals([{ add: [], remove: ['usr_Rollie'] }])
  })

  it('reads no search again for a player created from it, until its text is typed again', async function () {
    await show()
    await type('Rickey Henderson')
    const made = player('Rickey Henderson', { teams: [], added: true })
    season.onCreate = () => {
      season.players = [...season.players, made]
      return made
    }
    const searches = (): number =>
      season.reads.filter(read => read.q === 'Rickey Henderson').length
    expect([searches(), season.asked.length]).deep.equals([1, 1])
    await press('Create player')
    await press('Add to season')
    await settle(400)
    await pause()
    expect([searches(), season.asked.length]).deep.equals([1, 1])
    await type('Rickey Henderson')
    expect([searches(), season.asked.length]).deep.equals([2, 2])
    expect(names()).deep.equals(['Rickey Henderson'])
  })

  it('takes a single word typed as the last name', async function () {
    await show()
    await type('Ichiro')
    await press('Create player')
    expect(input('First name').value).equals('')
    expect(input('Last name').value).equals('Ichiro')
  })

  it('asks which player of the name is meant, those in the season not to be chosen', async function () {
    const matches = [
      {
        userId: aaron.userId,
        name: 'Hank Aaron',
        registrationVersion: 0,
        enrolled: true
      },
      {
        userId: 'usr_other',
        name: 'Hank Aaron',
        registrationVersion: 2,
        sources: ['Demo Owls'],
        enrolled: false
      }
    ]
    const make = season.onCreate
    season.onCreate = body => {
      if (body.matchUserId == null && body.createDistinct == null)
        throw new HttpError('conflict', 'Choose', { matches })
      return make(body)
    }
    await show()
    await type('Hank Aaron')
    await press('Create player')
    await press('Add to season')
    await settle(520)
    expect(text()).includes('Choose the player to add')
    expect(find('Add to season')).equals(undefined)
    const enrolled = find('Hank Aaron, Already enrolled')!
    expect(enrolled.getAttribute('aria-disabled')).equals('true')
    // A choice that fails says so there, and may be made again.
    season.onCreate = () => {
      throw new Error('Connection interrupted')
    }
    await press('Hank Aaron, Existing player · Demo Owls')
    await settle(400)
    expect(
      document.querySelector('[data-testid="pool-match-error"]')?.textContent
    ).equals('Connection interrupted')
    season.onCreate = body =>
      player('Hank Aaron', {
        userId: body.matchUserId ?? 'usr_new',
        teams: [],
        added: true
      })
    await press('Create a different player')
    await settle(600)
    expect(text()).not.includes('Choose the player to add')
    const [first, chosen, distinct] = season.creates
    expect(first).not.have.any.keys('matchUserId', 'createDistinct')
    expect(chosen).include({ matchUserId: 'usr_other', registrationVersion: 2 })
    expect(distinct).include({ createDistinct: true })
    for (const { operationId } of season.creates)
      expect(operationId).equals(first.operationId)
    expect(names().slice(0, 2)).deep.equals(['Hank Aaron', 'Hank Aaron'])
  })

  it('looks by team or division for two it cannot tell apart, and closes on Cancel', async function () {
    const alike = ['usr_a', 'usr_b'].map(userId => ({
      userId,
      name: 'Hank Aaron',
      registrationVersion: 0,
      enrolled: false
    }))
    season.onCreate = () => {
      throw new HttpError('conflict', 'Choose', { matches: alike })
    }
    await show()
    await press('Create player')
    await fill('First name', 'Hank')
    await fill('Last name', 'Aaron')
    await press('Add to season')
    await settle(520)
    await press('Find by team or division')
    await settle(520)
    expect(text()).not.includes('Choose the player to add')
    expect(input('Search players').value).equals('Hank Aaron')
    await press('Create player')
    await press('Add to season')
    await settle(520)
    await cancelDialog()
    await settle(520)
    expect(text()).not.includes('Choose the player to add')
    expect(left).equals(0)
    // Another conflict, or an answer it cannot read, is said in the form.
    season.onCreate = () => {
      throw new HttpError('conflict', 'Not now', { matches: [{ name: 1 }] })
    }
    await press('Create player')
    await press('Add to season')
    await settle(400)
    expect(text()).includes('Not now')
    expect(find('Add to season')).not.equals(undefined)
  })

  it('keeps who was added over a first page that failed, with its Retry at the foot', async function () {
    season.fail = new Error('socket hang up')
    await show()
    await press('Create player')
    await fill('Last name', 'Ichiro')
    await press('Add to season')
    await settle(600)
    expect(names()).deep.equals(['Ichiro'])
    season.fail = undefined
    await act(async () => {
      document
        .querySelector<HTMLElement>(
          '[data-testid="paged-list-end-failed"] [role="button"]'
        )!
        .click()
    })
    await settle(400)
    expect(names()).has.length(4)
    // They joined a row on screen, so each was mounted to fade in.
    for (const name of ['Hank Aaron', 'Ken Griffey', 'Mookie Betts'])
      expect(innerProp(switchOf(name)!, 'fresh'), name).equals(true)
  })

  it('floats its search at the bottom on a phone, with + beside it', async function () {
    const was = Platform.OS
    Platform.OS = 'ios'
    try {
      await show()
      const dock = document.querySelector('[data-testid="search-dock"]')
      expect(dock).not.equals(null)
      expect(dock!.contains(find('Create player')!)).equals(true)
    } finally {
      Platform.OS = was
    }
  })

  it('puts Android’s keyboard away before a dialog opens over the search', async function () {
    const was = Platform.OS
    Platform.OS = 'android'
    try {
      await show()
      const field = input('Search players')
      /** The dialogs open as the field lost the cursor. */
      const open: number[] = []
      field.addEventListener('blur', () => {
        open.push(document.querySelectorAll('[role="dialog"]').length)
      })
      await act(async () => {
        field.focus()
      })
      await press('Create player')
      expect(input('First name')).not.equals(null)
      expect(open).deep.equals([0])
      await cancelDialog()
      await settle(520)
      await act(async () => {
        field.focus()
      })
      await flip('Ken Griffey')
      await settle(520)
      await save()
      expect(text()).includes('Remove Ken Griffey from this season?')
      expect(open).deep.equals([0, 0])
    } finally {
      Platform.OS = was
    }
  })
})
