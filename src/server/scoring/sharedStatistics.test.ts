import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  type Look,
  makeSharedBuilds,
  type SharedBuild,
  type SharedBuilds
} from './sharedStatistics'

interface Build extends SharedBuild {
  /** The state of the game it was built from. */
  state: string
}
interface Named {
  digest: string
}

/** One build under way, which the test ends. */
interface Started {
  gameId: string
  state: string
  finish: () => void
  fail: (message: string) => void
}

/** A game that moves when told, and builds that end when told. */
class World {
  state = 'one'
  names = 'names'
  size = 1
  open = 0
  readonly started: Started[] = []
  private readonly running = new Set<string>()
  readonly builds: SharedBuilds<Build, Named>

  constructor(bound = 100) {
    this.builds = makeSharedBuilds<Build, Named>(bound)
  }

  /** One request's look at the database: each sees the state it began at. */
  look(gameId: string): Look<Build, Named> {
    return async read => {
      const { state, names, size } = this
      this.open++
      try {
        return await read({
          basis: async () => state,
          names: async () => await Promise.resolve({ digest: names }),
          read: async () => {
            const key = `${gameId} ${state}`
            // Never two of one basis at a time.
            expect(this.running.has(key), key).equals(false)
            this.running.add(key)
            const ended = new Promise<void>((resolve, reject) => {
              this.started.push({
                gameId,
                state,
                finish: resolve,
                fail: message => {
                  reject(new Error(message))
                }
              })
            }).finally(() => this.running.delete(key))
            ended.catch(() => undefined)
            return async () => {
              await ended
              return {
                build: { state, digest: names, size },
                named: { digest: names }
              }
            }
          }
        })
      } finally {
        this.open--
      }
    }
  }

  async ask(gameId = 'game'): Promise<string> {
    return (await this.builds.get(gameId, this.look(gameId))).build.state
  }

  /** `count` asks, each with its answer's state or its error. */
  async asks(count: number): Promise<string[]> {
    return await Promise.all(
      Array.from(
        { length: count },
        async () =>
          await this.ask().catch(
            (error: unknown) => `failed: ${(error as Error).message}`
          )
      )
    )
  }

  /** Builds and keeps a game at once. */
  async keep(gameId: string, size: number): Promise<void> {
    this.size = size
    const asked = this.ask(gameId)
    await settled()
    this.started.at(-1)!.finish()
    await asked
  }

  kept(...gameIds: string[]): string[] {
    return gameIds.filter(id => this.builds.kept(id) != null)
  }
}

/** Everything that waits for nothing but a promise has run. */
const settled = async (): Promise<void> => {
  await new Promise(resolve => setImmediate(resolve))
}
const count = (list: string[]): Record<string, number> => {
  const counts: Record<string, number> = {}
  for (const item of list) counts[item] = (counts[item] ?? 0) + 1
  return counts
}

describe('builds that everybody who asks shares', () => {
  it('keeps what fits, and lets the game asked for least recently go first', async () => {
    const world = new World(10)
    await world.keep('a', 4)
    await world.keep('b', 4)
    // One use of the older game moves it behind the other.
    expect(await world.ask('a')).equals('one')
    expect(world.started).length(2)
    await world.keep('c', 4)
    expect(world.kept('a', 'b', 'c')).deep.equals(['a', 'c'])
    // A build in a game's place frees what the old one weighed.
    world.state = 'two'
    await world.keep('a', 6)
    expect(world.kept('a', 'c')).deep.equals(['a', 'c'])
    await world.keep('c', 5)
    expect(world.kept('a', 'c')).deep.equals(['c'])
  })

  it('keeps one larger than the bound alone, until another game is asked for', async () => {
    const world = new World(10)
    await world.keep('a', 4)
    await world.keep('large', 50)
    expect(world.kept('a', 'large')).deep.equals(['large'])
    await world.ask('large')
    expect(world.started).length(2)
    await world.keep('b', 4)
    expect(world.kept('large', 'b')).deep.equals(['b'])
  })

  it('makes one build of one state, with nothing held open by those who wait', async () => {
    const world = new World()
    const asked = world.asks(20)
    await settled()
    expect(world.started).length(1)
    // Its own look has ended too: a build is made after its reads.
    expect(world.open).equals(0)
    world.started[0].finish()
    expect(count(await asked)).deep.equals({ one: 20 })
    // And one more after them finds it kept.
    expect(await world.ask()).equals('one')
    expect(world.started).length(1)
  })

  it('makes one for each state of the game, and one for each game', async () => {
    const world = new World()
    const first = world.asks(20)
    await settled()
    world.state = 'two'
    const second = world.asks(20)
    await settled()
    world.state = 'three'
    const third = world.asks(20)
    const other = world.ask('other')
    await settled()
    expect(
      world.started.map(build => `${build.gameId} ${build.state}`)
    ).deep.equals(['game one', 'game two', 'game three', 'other three'])
    // In whatever order they end, each answers the state it was asked at.
    for (const index of [2, 0, 3, 1]) world.started[index].finish()
    expect(count(await first)).deep.equals({ one: 20 })
    expect(count(await second)).deep.equals({ two: 20 })
    expect(count(await third)).deep.equals({ three: 20 })
    expect(await other).equals('three')
    expect(world.started).length(4)
  })

  it('gives a failed build’s error to its own request, and one more build to the rest', async () => {
    const world = new World()
    const asked = world.asks(20)
    await settled()
    for (const index of [0, 1]) {
      expect(world.started).length(index + 1)
      world.started[index].fail('no')
      await settled()
    }
    expect(world.started).length(3)
    expect(world.kept('game')).deep.equals([])
    world.started[2].finish()
    expect(count(await asked)).deep.equals({ 'failed: no': 2, one: 18 })
    expect(world.started).length(3)
  })

  it('stops after three when every build fails', async () => {
    const world = new World()
    const asked = world.asks(20)
    await settled()
    for (const index of [0, 1, 2]) {
      world.started[index].fail('no')
      await settled()
    }
    expect(count(await asked)).deep.equals({ 'failed: no': 20 })
    expect(world.started).length(3)
    // Nothing of them is left in the next one's way.
    const next = world.ask()
    await settled()
    world.started[3].finish()
    expect(await next).equals('one')
  })

  it('drops a build whose reads fail', async () => {
    const world = new World()
    const look = world.look('game')
    const refused = world.builds.get(
      'game',
      async read =>
        await look(
          async moment =>
            await read({
              ...moment,
              read: async () => await Promise.reject(new Error('lost'))
            })
        )
    )
    expect(
      await refused.catch((error: unknown) => (error as Error).message)
    ).equals('lost')
    const next = world.ask()
    await settled()
    world.started[0].finish()
    expect(await next).equals('one')
  })

  it('starts those who waited over when the names moved meanwhile', async () => {
    const world = new World()
    const asked = world.asks(20)
    await settled()
    world.names = 'renamed'
    world.started[0].finish()
    await settled()
    // The one who built it is answered; the others share one more.
    expect(world.started).length(2)
    world.started[1].finish()
    expect(count(await asked)).deep.equals({ one: 20 })
    expect(world.builds.kept('game')?.digest).equals('renamed')
    // A kept build with other names is not answered either.
    world.names = 'again'
    const next = world.ask()
    await settled()
    expect(world.started).length(3)
    world.started[2].finish()
    await next
    expect(world.builds.kept('game')?.digest).equals('again')
  })

  it('answers those who waited from a build that was put out meanwhile', async () => {
    const world = new World(10)
    world.size = 8
    const asked = world.asks(5)
    await settled()
    const other = world.ask('other')
    await settled()
    world.started[0].finish()
    world.started[1].finish()
    expect(count(await asked)).deep.equals({ one: 5 })
    await other
    expect(world.kept('game', 'other')).deep.equals(['other'])
    expect(world.started).length(2)
  })

  it('answers a build another request put in place while the names were read', async () => {
    const world = new World()
    await world.keep('game', 1)
    world.names = 'renamed'
    // Both find the old names; the second reads them until the first's build
    // is kept.
    const first = world.ask()
    let release: () => void = () => undefined
    const held = new Promise<void>(resolve => (release = resolve))
    const look = world.look('game')
    const second = world.builds.get(
      'game',
      async read =>
        await look(
          async moment =>
            await read({
              ...moment,
              names: async build => {
                await held
                return await moment.names(build)
              }
            })
        )
    )
    await settled()
    world.started[1].finish()
    await first
    release()
    expect((await second).build.digest).equals('renamed')
    expect(world.started).length(2)
  })
})
