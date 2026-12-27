import { expect } from 'chai'
import { describe, it } from 'mocha'

import { flush } from './heldChat.test.helpers'
import { ImageCache, SharedLoads } from './posterCache'

const bytes = (value: number): Uint8Array => new Uint8Array([value])
const failed = async (work: Promise<unknown>): Promise<unknown> =>
  await work.then(
    () => undefined,
    (error: unknown) => error
  )

describe('the pictures a chat keeps', () => {
  it('are the last shown ones, of one block list', () => {
    const cache = new ImageCache(3)
    for (const key of [1, 2, 3]) cache.put(String(key), bytes(key), 7)
    expect(cache.get('1', 7)).deep.equals(bytes(1))
    cache.put('4', bytes(4), 7)
    expect(cache.get('2', 7), 'shown longest ago').equals(undefined)
    expect(cache.get('1', 7)).deep.equals(bytes(1))
    expect(cache.get('1', 8), 'of an older list').equals(undefined)
    cache.put('5', bytes(5), 8)
    expect(cache.get('4', 8)).equals(undefined)
    expect(cache.get('4', 7)).equals(undefined)
    cache.clear()
    expect(cache.get('5', 8)).equals(undefined)
  })
})

describe('shared loads', () => {
  /** Work that ends when told to, and hears its signal. */
  function held(): {
    started: string[]
    aborted: string[]
    end: Map<string, (error?: Error) => void>
    work: (key: string) => (signal: AbortSignal) => Promise<string>
  } {
    const started: string[] = []
    const aborted: string[] = []
    const end = new Map<string, (error?: Error) => void>()
    return {
      started,
      aborted,
      end,
      work: key => async signal => {
        started.push(key)
        signal.addEventListener('abort', () => aborted.push(key))
        return await new Promise<string>((resolve, reject) => {
          end.set(key, error => {
            if (error == null) resolve(key)
            else reject(error)
          })
        })
      }
    }
  }

  it('run at most so many at once, the rest in the order they were asked for', async () => {
    const loads = new SharedLoads<string>(2)
    const f = held()
    const all = ['a', 'b', 'c', 'd'].map(
      async key => await loads.join(key, f.work(key))
    )
    await flush()
    expect(f.started).deep.equals(['a', 'b'])
    f.end.get('b')!()
    await flush()
    expect(f.started).deep.equals(['a', 'b', 'c'])
    f.end.get('a')!(new Error('lost'))
    expect(await failed(all[0])).instanceOf(Error)
    await flush()
    expect(f.started, 'a failed one gives up its turn too').deep.equals([
      'a',
      'b',
      'c',
      'd'
    ])
    f.end.get('c')!()
    f.end.get('d')!()
    expect(await Promise.all(all.slice(1))).deep.equals(['b', 'c', 'd'])
    // Nothing is left of them: the next runs at once, and anew.
    const again = loads.join('a', f.work('a'))
    await flush()
    expect(f.started).has.length(5)
    f.end.get('a')!()
    expect(await again).equals('a')
  })

  it('are joined by who asks for the same, and go on until the last has left', async () => {
    const loads = new SharedLoads<string>(2)
    const f = held()
    const [one, two] = [new AbortController(), new AbortController()]
    const first = failed(loads.join('a', f.work('a'), one.signal))
    const second = loads.join('a', f.work('a'), two.signal)
    await flush()
    expect(f.started).deep.equals(['a'])
    one.abort()
    expect(await first).includes({ code: 'attachment' })
    expect(f.aborted).deep.equals([])
    f.end.get('a')!()
    expect(await second).equals('a')
    two.abort()
    expect(f.aborted, 'it had ended').deep.equals([])

    const three = new AbortController()
    const third = failed(loads.join('a', f.work('a'), three.signal))
    await flush()
    three.abort()
    expect(await third).includes({ code: 'attachment' })
    expect(f.aborted).deep.equals(['a'])
    expect(
      await failed(loads.join('b', f.work('b'), AbortSignal.abort()))
    ).includes({ code: 'attachment' })
    expect(f.started).not.includes('b')
  })

  it('never start once nobody waits for them, and give no turn away', async () => {
    const loads = new SharedLoads<string>(1)
    const f = held()
    const running = loads.join('a', f.work('a'))
    const left = new AbortController()
    const waiting = failed(loads.join('b', f.work('b'), left.signal))
    const last = loads.join('c', f.work('c'))
    await flush()
    left.abort()
    expect(await waiting).includes({ code: 'attachment' })
    f.end.get('a')!()
    expect(await running).equals('a')
    await flush()
    expect(f.started).deep.equals(['a', 'c'])
    const after = failed(loads.join('d', f.work('d')))
    loads.clear()
    expect(f.aborted).deep.equals(['c'])
    expect(await after).includes({ code: 'attachment' })
    f.end.get('c')!()
    expect(await last).equals('c')
  })
})
