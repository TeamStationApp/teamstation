import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import {
  asRosterEntry,
  type Guardian,
  type RelativeKind,
  type TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import { userIdOfGumbo } from '../../common/userId'
import { revealOf } from '../../test/easedIn'
import { layOutAll, preferMotion } from '../../test/gameFormDom'
import { endModalAnimations } from '../../test/heldSheets'
import { steadily } from '../../test/steadyClock'
import { HeldSheet } from '../scoring/useHeldSheet'
import type { MadePlayer, PlayersMade } from '../sync/cacheStore'
import { CachingClient } from '../sync/cachingClient'
import type { OutboxSummary } from '../sync/outbox'
import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { GuardiansModal } from './GuardiansModal'
import { createModalPresence, ModalPresenceProvider } from './modalPresence'

/**
 * The modal a coach changes a player's guardians and family in: it lists
 * them with their kind, adds by address or by somebody picked from the
 * team, as a guardian or an adult family member, and removes.
 */
let root: Root | undefined

const delay = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

async function render(element: React.ReactElement): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
    await delay(10)
  })
}

function labelled(label: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  expect(found, label).not.equals(null)
  return found!
}

async function press(label: string): Promise<void> {
  await act(async () => {
    labelled(label).click()
    await delay(10)
  })
}

async function type(label: string, value: string): Promise<void> {
  await act(async () => {
    const input = labelled(label) as HTMLInputElement
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
    await delay(10)
  })
}

const text = (): string => document.body.textContent ?? ''
const settle = async (ms: number): Promise<void> => {
  await act(async () => {
    await delay(ms)
  })
}
const disabled = (label: string): boolean =>
  labelled(label).getAttribute('aria-disabled') === 'true'

const roster = [
  asRosterEntry({
    userId: userIdOfGumbo(7),
    shortName: 'Pat P',
    jersey: null,
    positions: [],
    isPlayer: true,
    role: 'member',
    section: 'player',
    staffRoles: [],
    inheritedFrom: null
  }),
  asRosterEntry({
    userId: userIdOfGumbo(20),
    shortName: 'Blair B',
    jersey: null,
    positions: [],
    isPlayer: false,
    role: 'member',
    section: 'follower',
    staffRoles: [],
    inheritedFrom: null
  }),
  asRosterEntry({
    userId: userIdOfGumbo(21),
    shortName: 'Blake C',
    jersey: null,
    positions: [],
    isPlayer: false,
    role: 'member',
    section: 'follower',
    staffRoles: [],
    inheritedFrom: null
  })
]

interface Added {
  who: { userId: string } | { email: string }
  kind: RelativeKind
}

function fakeClient(
  start: Guardian[] | Error,
  added: Added[],
  removed: string[]
): TeamStationClient {
  let list = start instanceof Error ? [] : [...start]
  return {
    guardians: async () => {
      if (start instanceof Error) throw start
      return list
    },
    roster: async () => roster,
    addGuardian: async (
      _teamId: string,
      _userId: number,
      who: { userId: string } | { email: string },
      kind: RelativeKind
    ) => {
      added.push({ who, kind })
      if ('email' in who) {
        if (who.email === 'quinn@x') {
          throw new HttpError('badRequest', 'No account', {
            reason: 'guardianNeedsAccount'
          })
        }
        if (who.email === 'broken@x') throw new Error('')
        return {
          guardians: list,
          invited: {
            inviteId: 'inv_1',
            email: who.email,
            code: 'abc',
            invitedAt: '2027-04-01T00:00:00.000Z'
          }
        }
      }
      const entry = roster.find(row => row.userId === who.userId)
      list = [
        ...list,
        {
          userId: who.userId,
          name: entry?.shortName ?? '',
          email: null,
          kind
        }
      ]
      return { guardians: list }
    },
    removeGuardian: async (_teamId: string, _userId: string, id: string) => {
      removed.push(id)
      list = list.filter(guardian => guardian.userId !== id)
      return true
    }
  } as unknown as TeamStationClient
}

const g1: Guardian = {
  userId: userIdOfGumbo(11),
  name: 'Gale Guardian',
  email: 'g1@x',
  kind: 'guardian'
}

/** The queue with nothing in it held. */
const FREE: OutboxSummary = { count: 0, chains: {}, games: {}, teams: {} }
type Listener = (summary: OutboxSummary) => void

describe('GuardiansModal', function () {
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  })

  it(
    'reads the guardians of a player this phone made once they have landed, with what is typed kept, and never offers them as their own',
    steadily(async () => {
      const temporary = userIdOfGumbo(5001)
      const own = userIdOfGumbo(7)
      let made: PlayersMade = new Map([
        [5001, { serverId: null, userId: null, cardId: temporary }]
      ])
      const listeners = new Set<Listener>()
      const phone = new CachingClient({
        baseUrl: 'http://x/api/v1',
        openCache: async () => {
          throw new Error('no file')
        }
      })
      const client = Object.assign(phone, fakeClient([g1], [], []), {
        playersMade: () => made,
        subscribeOutbox: (listener: Listener) => {
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        },
        guardians: async (_teamId: string, id: string) => {
          if (id === temporary) throw new HttpError('unavailable', 'Not yet')
          return [g1]
        },
        roster: async () =>
          roster.map(entry =>
            entry.userId === own && made.get(5001)?.userId == null
              ? { ...entry, userId: temporary }
              : entry
          )
      }) as unknown as TeamStationClient
      await render(
        <GuardiansModal
          client={client}
          teamId="t1"
          playerId={temporary}
          playerName="Pat P"
          onClose={() => undefined}
        />
      )
      expect(text()).includes('Nobody is linked yet.')
      expect(text()).not.includes('Cannot load the guardians.')
      const field = document.querySelector('input')!.getAttribute('aria-label')!
      await type(field, 'Pat')
      made = new Map([[5001, { serverId: 7, userId: own, cardId: temporary }]])
      await act(async () => {
        for (const listener of [...listeners]) listener(FREE)
        await delay(20)
      })
      await settle(400)
      expect(text()).includes('Gale Guardian')
      expect(text()).not.includes('Nobody is linked yet.')
      expect(text()).not.includes('Cannot load the guardians.')
      expect(document.querySelector('input')!.value).equals('Pat')
      expect(text().split('Pat P'), 'in the title alone').has.length(2)
    })
  )

  it(
    'adds somebody else this phone made by the server’s id, where they landed after the team was read',
    steadily(async () => {
      const added: Added[] = []
      const phone = new CachingClient({
        baseUrl: 'http://x/api/v1',
        openCache: async () => {
          throw new Error('no file')
        }
      })
      // Blair B is on the team as read under the phone's id, 20.
      const made: PlayersMade = new Map([
        [
          20,
          {
            serverId: 902,
            userId: userIdOfGumbo(902),
            cardId: userIdOfGumbo(20)
          }
        ]
      ])
      const client = Object.assign(phone, fakeClient([], added, []), {
        playersMade: () => made
      }) as unknown as TeamStationClient
      await render(
        <GuardiansModal
          client={client}
          teamId="t1"
          playerId={userIdOfGumbo(7)}
          playerName="Pat P"
          onClose={() => undefined}
        />
      )
      await type('E-mail address or name', 'bla')
      await press('Add Blair B')
      expect(added).deep.equals([
        { who: { userId: userIdOfGumbo(902) }, kind: 'guardian' }
      ])
    })
  )

  it(
    'offers neither the player nor a guardian they have under the phone’s ids, while the team is not read again after both landed',
    steadily(async () => {
      const own = userIdOfGumbo(7)
      // Pat P and Blair B are on the team as read under the phone's ids.
      const waiting = { serverId: null, userId: null }
      let made: PlayersMade = new Map([
        [5001, { ...waiting, cardId: userIdOfGumbo(5001) }],
        [20, { ...waiting, cardId: userIdOfGumbo(20) }]
      ])
      const listeners = new Set<Listener>()
      const phone = new CachingClient({
        baseUrl: 'http://x/api/v1',
        openCache: async () => {
          throw new Error('no file')
        }
      })
      let reads = 0
      const blair: Guardian = {
        userId: userIdOfGumbo(902),
        name: 'Blair B',
        email: null,
        kind: 'guardian'
      }
      const client = Object.assign(phone, fakeClient([blair], [], []), {
        playersMade: () => made,
        subscribeOutbox: (listener: Listener) => {
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        },
        roster: async () => {
          if (++reads > 1) throw new HttpError('unavailable', 'No signal')
          return roster.map(entry =>
            entry.userId === own
              ? { ...entry, userId: userIdOfGumbo(5001) }
              : entry
          )
        }
      }) as unknown as TeamStationClient
      await render(
        <GuardiansModal
          client={client}
          teamId="t1"
          playerId={userIdOfGumbo(5001)}
          playerName="Pat P"
          onClose={() => undefined}
        />
      )
      made = new Map([
        [5001, { serverId: 7, userId: own, cardId: userIdOfGumbo(5001) }],
        [20, { serverId: 902, userId: blair.userId, cardId: userIdOfGumbo(20) }]
      ])
      await act(async () => {
        for (const listener of [...listeners]) listener(FREE)
        await delay(20)
      })
      expect(reads, 'the team is asked for again').equals(2)
      const offered: string[] = []
      for (const typed of ['pat', 'bl']) {
        await type('E-mail address or name', typed)
        await settle(400)
        for (const { shortName } of roster)
          if (document.querySelector(`[aria-label="Add ${shortName}"]`) != null)
            offered.push(shortName)
      }
      expect(offered).deep.equals(['Blake C'])
    })
  )

  /**
   * Pat P's sheet on the phone that made them (5001) and Blair B (20), both
   * still waiting, who lands as `blairLands`. `answers` gives the team for
   * each read, in order, and `linked` Pat P's guardians once they landed.
   */
  async function besideAnother(
    answers: (read: number) => Promise<typeof roster>,
    added: Added[] = [],
    blairLands = 20,
    linked: () => Promise<Guardian[]> = async () => []
  ): Promise<{
    reads: () => number
    land: (...ids: Array<5001 | 20>) => Promise<void>
    hear: () => Promise<void>
    /** The team's queue is held, or goes on. */
    hold: (held: boolean) => Promise<void>
    /** The phone gives Pat P up. */
    giveUp: () => Promise<void>
  }> {
    const waiting = { serverId: null, userId: null }
    const server = { 5001: 7, 20: blairLands }
    let made: PlayersMade = new Map<number, MadePlayer>([
      [5001, { ...waiting, cardId: userIdOfGumbo(5001) }],
      [20, { ...waiting, cardId: userIdOfGumbo(20) }]
    ])
    const listeners = new Set<Listener>()
    let summary = FREE
    let reads = 0
    const phone = new CachingClient({
      baseUrl: 'http://x/api/v1',
      openCache: async () => {
        throw new Error('no file')
      }
    })
    const client = Object.assign(phone, fakeClient([], added, []), {
      playersMade: () => made,
      outboxSummary: async () => summary,
      subscribeOutbox: (listener: Listener) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
      guardians: async (_teamId: string, id: string) => {
        if (id !== userIdOfGumbo(server[5001]))
          throw new HttpError('unavailable', 'Not yet')
        return await linked()
      },
      roster: async () => await answers(++reads)
    }) as unknown as TeamStationClient
    const hear = async (): Promise<void> => {
      await act(async () => {
        for (const listener of [...listeners]) listener(summary)
        await delay(20)
      })
    }
    await render(
      <GuardiansModal
        client={client}
        teamId="t1"
        playerId={userIdOfGumbo(5001)}
        playerName="Pat P"
        onClose={() => undefined}
      />
    )
    return {
      reads: () => reads,
      hear,
      hold: async held => {
        const chain = { state: 'dead' as const, message: 'Refused' }
        summary = held ? { ...FREE, teams: { t1: chain } } : FREE
        await hear()
      },
      giveUp: async () => {
        const next = new Map(made)
        next.delete(5001)
        made = next
        await hear()
      },
      land: async (...ids) => {
        const next = new Map(made)
        for (const id of ids)
          next.set(id, {
            serverId: server[id],
            userId: userIdOfGumbo(server[id]),
            cardId: userIdOfGumbo(id)
          })
        made = next
        await hear()
      }
    }
  }
  const withoutBlair = roster.filter(entry => entry.shortName !== 'Blair B')
  const offered = (name: string): boolean =>
    document.querySelector(`[aria-label="Add ${name}"]`) != null

  it(
    'offers somebody made beside the player, who lands after them, reading the team once a landing and leaving what is typed and chosen',
    steadily(async () => {
      const added: Added[] = []
      const sheet = await besideAnother(
        async read => (read < 3 ? withoutBlair : roster),
        added
      )
      await press('Adult family member')
      await type('E-mail address or name', 'bla')
      await sheet.land(5001)
      await settle(200)
      expect([offered('Blair B'), offered('Blake C')]).deep.equals([
        false,
        true
      ])
      await sheet.land(20)
      await settle(200)
      expect(document.querySelector('input')!.value).equals('bla')
      await type('E-mail address or name', 'bl')
      expect([offered('Blair B'), offered('Blake C')]).deep.equals([true, true])
      // The queue tells of much else: that reads nothing.
      for (let i = 0; i < 3; i++) await sheet.hear()
      expect(sheet.reads()).equals(3)
      await press('Add Blair B')
      expect(added).deep.equals([
        { who: { userId: userIdOfGumbo(20) }, kind: 'family' }
      ])
    })
  )

  it(
    'keeps the newer team when an older read answers after it',
    steadily(async () => {
      let answerOlder!: (team: typeof roster) => void
      const older = new Promise<typeof roster>(resolve => {
        answerOlder = resolve
      })
      const sheet = await besideAnother(async read =>
        read === 2 ? await older : roster
      )
      await sheet.land(5001)
      await sheet.land(20)
      expect(sheet.reads()).equals(3)
      await act(async () => {
        answerOlder(withoutBlair)
        await delay(20)
      })
      await type('E-mail address or name', 'bla')
      await settle(200)
      expect([offered('Blair B'), offered('Blake C')]).deep.equals([true, true])
    })
  )

  const person = (gumboId: number, shortName: string): (typeof roster)[0] => ({
    ...roster[1],
    userId: userIdOfGumbo(gumboId),
    gumboId,
    shortName
  })
  /** Who is offered, in the order drawn. */
  const listed = (): string[] =>
    [...document.querySelectorAll('[aria-label^="Add "]')]
      .map(row => row.getAttribute('aria-label')!.slice(4))
      .filter(name => name !== 'by e-mail' && name !== 'somebody')
  /** Blair B's landing puts them last on the team, with a longer name. */
  const before = [person(20, 'Blair B'), person(21, 'Blake C')]
  const after = [person(21, 'Blake C'), person(902, 'Blair Banks')]

  it(
    'moves nothing in the sheet as its own player lands and another landing brings another match, a new order and somebody gone, and offers them as the text changes',
    steadily(async () => {
      const sheet = await besideAnother(
        async read =>
          read === 1
            ? [...before, person(22, 'Blaze D')]
            : [person(23, 'Blanche E'), person(21, 'Robin Yount'), after[1]],
        [],
        902
      )
      await type('E-mail address or name', 'bla')
      await settle(400)
      expect(listed()).deep.equals(['Blair B', 'Blake C', 'Blaze D'])
      const drawn = [...document.body.querySelectorAll('*')]
      await sheet.land(20)
      await sheet.land(5001)
      await settle(400)
      expect(listed()).deep.equals(['Blair Banks', 'Robin Yount', 'Blaze D'])
      const now = [...document.body.querySelectorAll('*')]
      expect(now).has.length(drawn.length)
      expect(
        now.every((element, i) => element === drawn[i]),
        'every row is the one it was, where it was'
      ).equals(true)
      await type('E-mail address or name', 'bl')
      await settle(400)
      expect(listed()).deep.equals(['Blanche E', 'Blair Banks'])
    })
  )

  it(
    'fills a search that found nobody by itself, once',
    steadily(async () => {
      const sheet = await besideAnother(
        async read =>
          read === 1
            ? [person(21, 'Blake C')]
            : read === 2
              ? [person(902, 'Blair Banks')]
              : [person(24, 'Blair D'), person(902, 'Blair Banks')],
        [],
        902
      )
      await type('E-mail address or name', 'blair')
      expect(listed()).deep.equals([])
      await sheet.land(20)
      expect(listed()).deep.equals(['Blair Banks'])
      await sheet.land(5001)
      expect(sheet.reads()).equals(3)
      expect(listed()).deep.equals(['Blair Banks'])
    })
  )

  it(
    'adds the person a press began on, though they land before it ends',
    steadily(async () => {
      const added: Added[] = []
      const sheet = await besideAnother(
        async read => (read === 1 ? before : after),
        added,
        902
      )
      await type('E-mail address or name', 'bla')
      const row = labelled('Add Blair B')
      const mouse = (name: string): void => {
        row.dispatchEvent(
          new window.MouseEvent(name, { bubbles: true, button: 0 })
        )
      }
      await act(async () => {
        mouse('mousedown')
      })
      await sheet.land(20)
      await act(async () => {
        mouse('mouseup')
        mouse('click')
        await delay(10)
      })
      expect(added).deep.equals([
        { who: { userId: userIdOfGumbo(902) }, kind: 'guardian' }
      ])
    })
  )

  const NONE = 'Nobody is linked yet.'
  const CANNOT = 'Cannot load the guardians.'
  const says = (): boolean[] =>
    [NONE, CANNOT].map(line => text().includes(line))

  it(
    'says nobody is linked while the player is on their way, and that it cannot load once they were refused or given up',
    steadily(async () => {
      const sheet = await besideAnother(async () => roster)
      await settle(400)
      expect(says()).deep.equals([true, false])
      await sheet.hold(true)
      await settle(400)
      expect(says(), 'refused').deep.equals([false, true])
      await sheet.hold(false)
      await settle(400)
      expect(says(), 'sent again').deep.equals([true, false])
      await sheet.giveUp()
      await settle(400)
      expect(says(), 'given up').deep.equals([false, true])
    })
  )

  it(
    'says that it cannot load where the read of a player who has landed fails',
    steadily(async () => {
      const sheet = await besideAnother(
        async () => roster,
        [],
        20,
        async () => {
          throw new HttpError('unavailable', 'Busy')
        }
      )
      await sheet.land(5001)
      await settle(400)
      expect(says()).deep.equals([false, true])
    })
  )

  it(
    'keeps somebody linked here when the read of the landing answers after it',
    steadily(async () => {
      let answer!: (list: Guardian[]) => void
      const sheet = await besideAnother(
        async () => roster,
        [],
        20,
        async () =>
          await new Promise<Guardian[]>(resolve => {
            answer = resolve
          })
      )
      await type('E-mail address or name', 'blake')
      await sheet.land(5001)
      expect(says()).deep.equals([true, false])
      await press('Add Blake C')
      await settle(400)
      expect(says()).deep.equals([false, false])
      await act(async () => {
        answer([])
        await delay(20)
      })
      await settle(400)
      labelled('Remove Blake C')
      expect(says()).deep.equals([false, false])
    })
  )

  it('lists guardians and family with their kind, and removes one', async function () {
    const removed: string[] = []
    const changes: Guardian[][] = []
    await render(
      <GuardiansModal
        client={fakeClient(
          [
            g1,
            {
              userId: userIdOfGumbo(12),
              name: 'Fay Family',
              email: null,
              kind: 'family'
            }
          ],
          [],
          removed
        )}
        teamId="t1"
        playerId={userIdOfGumbo(7)}
        playerName="Pat P"
        onChanged={list => {
          changes.push(list)
        }}
        onClose={() => undefined}
      />
    )
    expect(text()).includes('Guardians and family of Pat P')
    expect(text()).includes('Guardian · g1@x')
    expect(text()).includes('Fay Family')
    expect(text()).includes('Family')
    await press('Remove Gale Guardian')
    expect(removed).deep.equals([userIdOfGumbo(11)])
    await settle(200)
    expect(text()).not.includes('Gale Guardian')
    expect(changes.at(-1)?.map(guardian => guardian.userId)).deep.equals([
      userIdOfGumbo(12)
    ])
  })

  it('removes and adds nobody once it is leaving, still drawn', async function () {
    const calls: string[] = []
    const client = fakeClient([g1], [], calls)
    client.addGuardian = async () => {
      calls.push('added')
      throw new Error('never asked')
    }
    const view = (open: boolean): React.ReactElement => (
      <ModalPresenceProvider presence={createModalPresence(1000)}>
        <HeldSheet>
          {open && (
            <GuardiansModal
              client={client}
              teamId="t1"
              playerId={userIdOfGumbo(7)}
              playerName="Pat P"
              onClose={() => undefined}
            />
          )}
        </HeldSheet>
      </ModalPresenceProvider>
    )
    await render(view(true))
    await type('E-mail address or name', 'new@example.test')
    await act(async () => {
      root!.render(<ThemeProvider>{view(false)}</ThemeProvider>)
    })
    await press('Remove Gale Guardian')
    await press('Add by e-mail')
    expect(calls).deep.equals([])
  })

  it('adds by address, as the kind chosen, and says an invitation went', async function () {
    const added: Added[] = []
    await render(
      <GuardiansModal
        client={fakeClient([], added, [])}
        teamId="t1"
        playerId={userIdOfGumbo(7)}
        playerName="Pat P"
        onClose={() => undefined}
      />
    )
    expect(text()).includes('Nobody is linked yet.')
    expect(disabled('Add by e-mail')).equals(true)
    await press('Adult family member')
    await type('E-mail address or name', 'aunt@x')
    expect(disabled('Add by e-mail')).equals(false)
    await press('Add by e-mail')
    expect(added).deep.equals([{ who: { email: 'aunt@x' }, kind: 'family' }])
    expect(text()).includes(
      'An invitation is on its way to aunt@x. Only that address can accept it.'
    )
  })

  it('offers people on the team by name, never the player or one already linked', async function () {
    const added: Added[] = []
    await render(
      <GuardiansModal
        client={fakeClient([g1], added, [])}
        teamId="t1"
        playerId={userIdOfGumbo(7)}
        playerName="Pat P"
        onClose={() => undefined}
      />
    )
    await type('E-mail address or name', 'b')
    expect(document.querySelector('[aria-label="Add Blair B"]')).equals(null)
    await type('E-mail address or name', 'Bl')
    await settle(200)
    expect(document.querySelector('[aria-label="Add Pat P"]')).equals(null)
    await type('E-mail address or name', 'Pa')
    expect(document.querySelector('[aria-label="Add Pat P"]')).equals(null)
    await type('E-mail address or name', 'bla')
    await press('Add Blair B')
    expect(added).deep.equals([
      { who: { userId: userIdOfGumbo(20) }, kind: 'guardian' }
    ])
    expect(text()).includes('Blair B is linked.')
    await type('E-mail address or name', 'bla')
    await settle(200)
    expect(document.querySelector('[aria-label="Add Blair B"]')).equals(null)
    expect(document.querySelector('[aria-label="Add Blake C"]')).not.equals(
      null
    )
  })

  it('says why a person with no way to sign in cannot be a guardian', async function () {
    await render(
      <GuardiansModal
        client={fakeClient([], [], [])}
        teamId="t1"
        playerId={userIdOfGumbo(7)}
        playerName="Pat P"
        onClose={() => undefined}
      />
    )
    await type('E-mail address or name', 'quinn@x')
    await press('Add by e-mail')
    expect(text()).includes('That person has no way to sign in.')
    await type('E-mail address or name', 'broken@x')
    await press('Add by e-mail')
    expect(text()).includes('Something went wrong')
  })

  it('says when the list cannot be read, and closes', async function () {
    let closed = 0
    await render(
      <GuardiansModal
        client={fakeClient(new Error('offline'), [], [])}
        teamId="t1"
        playerId={userIdOfGumbo(7)}
        playerName="Pat P"
        onClose={() => {
          closed += 1
        }}
      />
    )
    expect(text()).includes('Cannot load the guardians.')
    await press('Done')
    expect(closed).equals(1)
  })

  it(
    'eases rows, the line for none, the note and the error in and out',
    steadily(async () => {
      const restore = preferMotion(false)
      try {
        const view = (
          <GuardiansModal
            client={fakeClient([g1], [], [])}
            teamId="t1"
            playerId={userIdOfGumbo(7)}
            playerName="Pat P"
            onClose={() => undefined}
          />
        )
        // The first drawing hears the setting, the second moves by it.
        await render(view)
        await act(async () => root?.unmount())
        await render(view)
        /** The view that eases, around what holds these words. */
        const easing = (words: string): HTMLElement | undefined => {
          let node = [...document.querySelectorAll<HTMLElement>('*')].find(
            one => one.children.length === 0 && one.textContent === words
          )
          while (node != null && !/px|auto/.test(node.style.height))
            node = node.parentElement ?? undefined
          return node
        }
        const height = (words: string): number =>
          parseFloat(easing(words)!.style.height)
        await layOutAll(40)
        await settle(300)
        expect(easing('Gale Guardian')!.style.height).equals('auto')

        await press('Remove Gale Guardian')
        expect(text(), 'drawn as it goes').includes('Gale Guardian')
        const row = labelled('Remove Gale Guardian').closest(
          '[aria-hidden="true"]'
        )!
        expect(window.getComputedStyle(row).pointerEvents).equals('none')
        expect(height('Nobody is linked yet.')).equals(0)
        await settle(300)
        expect(text()).not.includes('Gale Guardian')
        await layOutAll(20)
        await settle(60)
        expect(height('Nobody is linked yet.')).greaterThan(0).and.lessThan(20)

        await type('E-mail address or name', 'bla')
        expect(height('Blair B')).equals(0)
        await layOutAll(40)
        await settle(300)
        expect(easing('Blair B')!.style.height).equals('auto')
        await type('E-mail address or name', '')
        expect(text()).includes('Blair B')
        await settle(300)
        expect(text()).not.includes('Blair B')

        await type('E-mail address or name', 'aunt@x')
        await press('Add by e-mail')
        const note = [...document.querySelectorAll('*')].find(
          node =>
            node.children.length === 0 &&
            node.textContent?.startsWith('An invitation') === true
        )!
        const { rem, spaceSmRem } = tsBallpark
        expect(
          revealOf(note, 'marginTop', rem(spaceSmRem)).style.height
        ).equals('0px')
        await type('E-mail address or name', 'quinn@x')
        await press('Add by e-mail')
        expect(text()).includes('That person has no way to sign in.')
        await settle(300)
        expect(text(), 'the note has gone').not.includes('An invitation')
      } finally {
        restore()
      }
    })
  )

  it(
    'grows to its size about its centre as it opens',
    steadily(async () => {
      const restore = preferMotion(false)
      try {
        await render(
          <GuardiansModal
            client={fakeClient([], [], [])}
            teamId="t1"
            playerId={userIdOfGumbo(7)}
            playerName="Pat P"
            onClose={() => undefined}
          />
        )
        const scale = (): number => {
          let at: HTMLElement | null = labelled('E-mail address or name')
          while (at != null && !at.style.transform.includes('scale('))
            at = at.parentElement
          return Number(/scale\(([\d.]+)\)/.exec(at!.style.transform)![1])
        }
        expect(scale()).greaterThan(0.95).and.lessThan(1)
        await settle(300)
        expect(scale()).equals(1)
      } finally {
        restore()
      }
    })
  )

  it(
    'fades out as it is closed, shrinking a little',
    steadily(async () => {
      const restore = preferMotion(false)
      try {
        const presence = createModalPresence(1000)
        const view = (open: boolean): React.ReactElement => (
          <ThemeProvider>
            <ModalPresenceProvider presence={presence}>
              <HeldSheet>
                {open && (
                  <GuardiansModal
                    client={fakeClient([g1], [], [])}
                    teamId="t1"
                    playerId={userIdOfGumbo(7)}
                    playerName="Pat P"
                    onClose={() => undefined}
                  />
                )}
              </HeldSheet>
            </ModalPresenceProvider>
          </ThemeProvider>
        )
        await render(view(true))
        await settle(300)
        /** The look of each view around the dialog's words. */
        const looks = (): CSSStyleDeclaration[] => {
          const found: CSSStyleDeclaration[] = []
          let at: HTMLElement | null = labelled('E-mail address or name')
          for (; at != null; at = at.parentElement)
            found.push(getComputedStyle(at))
          return found
        }
        const small = (): boolean =>
          looks().some(look => look.transform.includes('scale(0'))
        expect(small()).equals(false)
        await act(async () => {
          root!.render(<ThemeProvider>{view(false)}</ThemeProvider>)
        })
        await settle(60)
        expect(
          looks().some(look => look.opacity === '0'),
          'the modal fades'
        ).equals(true)
        expect(small()).equals(true)
        expect(
          looks()
            .map(look => look.transform)
            .filter(transform => transform.includes('translateY'))
        ).deep.equals([])
        await act(async () => {
          endModalAnimations()
        })
        expect(text()).not.includes('Gale Guardian')
      } finally {
        restore()
      }
    })
  )
})
