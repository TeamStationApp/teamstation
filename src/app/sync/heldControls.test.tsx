import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { TeamStationClient } from '../../common/api'
import { userIdOfGumbo } from '../../common/userId'
import { mount, settle, unmount } from '../../test/gameFormDom'
import { NO_PLAYERS_MADE, type PlayersMade } from './cacheStore'
import { CachingClient } from './cachingClient'
import { EDITS_PLACE } from './editsPlace'
import type { OutboxListener, OutboxSummary } from './outbox'
import {
  type HeldControl,
  type HeldEdit,
  heldEdits,
  useGameSent,
  useHeldNames,
  useHeldTeamControl,
  usePlayersMade
} from './useOffline'

/** A phone's client with a queue the test sets, and no file or network. */
function phone(summary: OutboxSummary): {
  client: CachingClient
  calls: string[]
  set: (next: OutboxSummary) => void
} {
  const calls: string[] = []
  const listeners = new Set<OutboxListener>()
  let current = summary
  const client = Object.create(CachingClient.prototype) as CachingClient
  Object.assign(client, {
    subscribeOutbox: (listener: OutboxListener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    outboxSummary: async () => current,
    discardTeam: async (id: string) => {
      calls.push(`discard ${id}`)
      return true
    },
    retryTeam: async (id: string) => {
      calls.push(`retry ${id}`)
    },
    heldNames: async (edits: Array<{ kind: string; id: string }>) => {
      calls.push(`names ${edits.map(e => `${e.kind}:${e.id}`).join(',')}`)
      return Object.fromEntries(
        edits.map(e => [`${e.kind}:${e.id}`, `Name of ${e.id}`])
      )
    }
  })
  return {
    client,
    calls,
    set: next => {
      current = next
      for (const listener of listeners) listener(next)
    }
  }
}

const summary = (teams: OutboxSummary['teams'] = {}): OutboxSummary => ({
  count: Object.keys(teams).length,
  chains: {},
  games: {},
  teams
})

describe("a held team's control and the holds' names", () => {
  afterEach(async () => {
    await unmount()
  })

  it("gives a held team's text, and its discard and retry, on the phone only", async () => {
    const { client, calls, set } = phone(
      summary({ t1: { state: 'dead', message: 'Only staff' } })
    )
    let seen: HeldControl | undefined
    let web: HeldControl | undefined
    const webClient = new TeamStationClient({ baseUrl: 'http://x/api/v1' })
    const Probe = (): null => {
      seen = useHeldTeamControl(client, 't1')
      web = useHeldTeamControl(webClient, 't1')
      return null
    }
    await mount(<Probe />)
    expect(web).equals(undefined)
    expect(seen?.state).equals('dead')
    expect(seen?.text).equals(
      `A player added ${EDITS_PLACE.on} was not saved: Only staff`
    )
    expect(await seen!.discard()).equals(true)
    await seen!.retry!()
    expect(calls).deep.equals(['discard t1', 'retry t1'])
    await act(async () => {
      set(summary())
    })
    expect(seen).equals(undefined)
  })

  describe('a wait for a game to be sent', () => {
    const out: OutboxSummary = { ...summary(), chains: { 'game:g1': 1 } }
    const waiter = async (
      client: TeamStationClient
    ): Promise<() => Promise<boolean>> => {
      let wait: () => Promise<boolean> = async () => false
      const Probe = (): null => {
        wait = useGameSent(client, 'g1')
        return null
      }
      await mount(<Probe />)
      return wait
    }

    it('hears the queue empty while it is still being looked at', async () => {
      const { client, set } = phone(out)
      const wait = await waiter(client)
      const look = client.outboxSummary.bind(client)
      let answer: () => void = () => undefined
      // Looked at with the save in it, and answered once it has gone.
      client.outboxSummary = async () => {
        client.outboxSummary = look
        await new Promise<void>(resolve => {
          answer = resolve
        })
        return out
      }
      let sent: boolean | undefined
      wait()
        .then(value => {
          sent = value
        })
        .catch(() => undefined)
      set(summary())
      answer()
      await settle(0)
      expect(sent).equals(true)
    })

    it('goes on through another game’s news, and ends when the queue is held or the screen goes', async () => {
      const { client, set } = phone(out)
      const wait = await waiter(client)
      const ended: boolean[] = []
      const begin = (): void => {
        wait()
          .then(value => {
            ended.push(value)
          })
          .catch(() => undefined)
      }
      begin()
      await settle(0)
      set({ ...out, chains: { ...out.chains, 'game:g2': 1 } })
      await settle(0)
      expect(ended).deep.equals([])
      set({ ...out, games: { g1: { state: 'dead', message: null } } })
      await settle(0)
      expect(ended).deep.equals([true])
      set(out)
      begin()
      await settle(0)
      await unmount()
      await settle(0)
      expect(ended).deep.equals([true, false])
    })

    it('looks at the queue as it begins and as it ends, and not at each change between', async () => {
      const { client, set } = phone(out)
      let looks = 0
      const look = client.outboxSummary.bind(client)
      client.outboxSummary = async () => {
        looks++
        return await look()
      }
      const wait = await waiter(client)
      let sent: boolean | undefined
      wait()
        .then(value => {
          sent = value
        })
        .catch(() => undefined)
      await settle(0)
      for (const count of [5, 4, 3, 2])
        set({ ...out, chains: { ...out.chains, 'game:g2': count } })
      await settle(0)
      expect(looks).equals(1)
      expect(sent).equals(undefined)
      set(summary())
      await settle(0)
      expect(sent).equals(true)
      expect(looks).equals(2)
    })

    it('is over at once for a client that queues nothing', async () => {
      const wait = await waiter(
        new TeamStationClient({ baseUrl: 'http://x/api/v1' })
      )
      expect(await wait()).equals(true)
    })
  })

  it('offers a parked team no Try Again, as the team sheet never did', async () => {
    const { client } = phone(
      summary({ t1: { state: 'parked', message: null, cause: 'player' } })
    )
    let seen: HeldControl | undefined
    const Probe = (): null => {
      seen = useHeldTeamControl(client, 't1')
      return null
    }
    await mount(<Probe />)
    expect(seen?.state).equals('parked')
    expect(seen?.retry).equals(undefined)
  })

  it('reads the names again only when the set of holds changes, and none on the web', async () => {
    const { client, calls } = phone(summary())
    let names: Record<string, string> = {}
    let webNames: Record<string, string> = { stale: 'x' }
    let setEdits: (edits: HeldEdit[]) => void = () => undefined
    let setShown: (shown: boolean) => void = () => undefined
    const webClient = new TeamStationClient({ baseUrl: 'http://x/api/v1' })
    const one = heldEdits({
      count: 1,
      chains: {},
      games: { g1: { state: 'dead', message: null } },
      teams: {}
    })
    const Probe = (): null => {
      const [edits, set] = React.useState<HeldEdit[]>(one)
      const [shown, show] = React.useState(true)
      setEdits = set
      setShown = show
      names = useHeldNames(client, edits, shown)
      webNames = useHeldNames(webClient, edits)
      return null
    }
    await mount(<Probe />)
    expect(names).deep.equals({ 'game:g1': 'Name of g1' })
    expect(webNames).deep.equals({})
    // The same holds in a new array: nothing is read again.
    await act(async () => {
      setEdits([...one])
    })
    await settle(0)
    expect(calls).deep.equals(['names game:g1'])
    // Another hold: read again.
    await act(async () => {
      setEdits([
        ...one,
        { kind: 'team', id: 't1', held: { state: 'dead', message: null } }
      ])
    })
    await settle(0)
    expect(calls).deep.equals(['names game:g1', 'names game:g1,team:t1'])
    expect(names).deep.equals({
      'game:g1': 'Name of g1',
      'team:t1': 'Name of t1'
    })
    // Hidden, nothing is read; shown again, it reads afresh.
    await act(async () => {
      setShown(false)
    })
    await act(async () => {
      setEdits([...one])
    })
    expect(calls).has.length(2)
    await act(async () => {
      setShown(true)
    })
    await settle(0)
    expect(calls).deep.equals([
      'names game:g1',
      'names game:g1,team:t1',
      'names game:g1'
    ])
    // Nothing held: no names, and nothing read.
    await act(async () => {
      setEdits([])
    })
    expect(names).deep.equals({})
    expect(calls).has.length(3)
  })
})

describe('the players this phone made, as a screen follows them', () => {
  const cardId = userIdOfGumbo(5001)
  const WAITING: PlayersMade = new Map([
    [5001, { serverId: null, userId: null, cardId }]
  ])
  const LANDED: PlayersMade = new Map([
    [5001, { serverId: 901, userId: userIdOfGumbo(901), cardId }]
  ])
  afterEach(unmount)

  it('draws again as he lands, and gives a client that makes nobody the one empty map', async () => {
    const client = new CachingClient({
      baseUrl: 'http://x/api/v1',
      openCache: async () => {
        throw new Error('no file')
      }
    })
    let made = NO_PLAYERS_MADE
    client.playersMade = () => made
    const listeners = new Set<() => void>()
    client.subscribeOutbox = listener => {
      const heard = listener as () => void
      listeners.add(heard)
      return () => {
        listeners.delete(heard)
      }
    }
    const seen: PlayersMade[] = []
    const Reader = (props: {
      client?: TeamStationClient
    }): React.ReactElement | null => {
      seen.push(usePlayersMade(props.client))
      return null
    }
    const tell = async (next: PlayersMade): Promise<void> => {
      made = next
      await act(async () => {
        for (const listener of listeners) listener()
      })
    }
    await mount(<Reader client={client} />)
    expect(seen).deep.equals([NO_PLAYERS_MADE])
    await tell(WAITING)
    await tell(LANDED)
    // The queue changed, and nobody in the map with it.
    await tell(LANDED)
    expect(seen).deep.equals([NO_PLAYERS_MADE, WAITING, LANDED])
    await unmount()
    expect(listeners.size).equals(0)
    seen.length = 0
    for (const plain of [
      undefined,
      new TeamStationClient({ baseUrl: 'http://x/api/v1' })
    ]) {
      await mount(<Reader client={plain} />)
      await unmount()
    }
    expect(new Set(seen)).deep.equals(new Set([NO_PLAYERS_MADE]))
  })
})
