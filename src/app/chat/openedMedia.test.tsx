import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import { Image } from 'react-native'

import type { AttachmentRef } from '../../common/chatContent'
import type { ChatEngineListener } from './engine/store'
import { isPhoto, OpenedMedia, openedMediaOf } from './openedMedia'

const MIB = 1024 * 1024

describe('the opened media of a chat', () => {
  const ref = (id: string, size = 10): AttachmentRef => ({
    id,
    key: 'k',
    digest: 'd' + id,
    size,
    contentType: 'image/jpeg',
    fileName: id + '.jpg'
  })
  let asked: string[]
  let stopped: string[]
  let released: string[]
  let answers: Array<() => void>
  let waits: boolean
  let engine: {
    blockRevision: number
    openAttachment: (
      ref: AttachmentRef,
      signal?: AbortSignal
    ) => Promise<Uint8Array>
  }
  const files = {
    bytesUri: async (_bytes: Uint8Array, _type: string, name: string) =>
      `blob:${name}#${asked.length}`,
    releaseUri: async (uri: string) => {
      released.push(uri)
    }
  }
  const sizes = Image as { getSize: unknown }
  const { getSize } = sizes
  beforeEach(() => {
    asked = []
    stopped = []
    released = []
    answers = []
    waits = false
    engine = {
      blockRevision: 1,
      openAttachment: async (wanted, signal) => {
        asked.push(wanted.id)
        signal?.addEventListener('abort', () => stopped.push(wanted.id))
        if (waits)
          await new Promise<void>(resolve => {
            answers.push(resolve)
          })
        return new Uint8Array([1])
      }
    }
  })
  afterEach(() => {
    sizes.getSize = getSize
  })
  const tick = async (): Promise<void> => {
    await new Promise(resolve => setTimeout(resolve, 2))
  }

  it('opens a file once for all who ask, and keeps it after the last has gone', async () => {
    const store = new OpenedMedia(engine, files)
    expect(store.peek(ref('a'))).equals(undefined)
    waits = true
    const both = Promise.all([store.acquire(ref('a')), store.acquire(ref('a'))])
    await tick()
    answers[0]()
    const [one, other] = await both
    expect(asked).deep.equals(['a'])
    expect(one.file.uri).equals(other.file.uri)
    one.release()
    one.release()
    other.release()
    expect(released).deep.equals([])
    expect(store.peek(ref('a'))?.uri).equals(one.file.uri)
    expect((await store.acquire(ref('a'))).file.uri).equals(one.file.uri)
    expect(asked).deep.equals(['a'])
  })

  it('keeps 120 MiB that nobody holds, the oldest going first, and all that is held', async () => {
    const store = new OpenedMedia(engine, files)
    const holds = new Map<string, () => void>()
    for (const [id, size] of [
      ['old', 50],
      ['held', 100],
      ['next', 60],
      ['last', 30]
    ] as const)
      holds.set(id, (await store.acquire(ref(id, size * MIB))).release)
    holds.get('old')!()
    holds.get('next')!()
    expect(released).deep.equals([])
    // Shown again, it is no longer the oldest.
    ;(await store.acquire(ref('old', 50 * MIB))).release()
    holds.get('last')!()
    expect(released.map(uri => uri.split('#')[0])).deep.equals([
      'blob:next.jpg'
    ])
    expect(store.peek(ref('old'))).not.equals(undefined)
    expect(store.peek(ref('held'))).not.equals(undefined)
  })

  it('stops a download once the last who asked has gone', async () => {
    const store = new OpenedMedia(engine, files)
    waits = true
    const [one, other] = [new AbortController(), new AbortController()]
    const failed: string[] = []
    store.acquire(ref('a'), one.signal).catch(() => failed.push('one'))
    store.acquire(ref('a'), other.signal).catch(() => failed.push('other'))
    await tick()
    one.abort()
    await tick()
    expect([failed, stopped]).deep.equals([['one'], []])
    other.abort()
    await tick()
    expect([failed, stopped]).deep.equals([['one', 'other'], ['a']])
    // What it had made by then is let go.
    answers[0]()
    await tick()
    expect(released).has.length(1)
    expect(store.peek(ref('a'))).equals(undefined)
  })

  it('gives nothing out again under a new block list, or once cleared', async () => {
    const store = new OpenedMedia(engine, files)
    const held = await store.acquire(ref('held'))
    ;(await store.acquire(ref('idle'))).release()
    engine.blockRevision = 2
    store.check()
    expect(released.map(uri => uri.split('#')[0])).deep.equals([
      'blob:idle.jpg'
    ])
    expect(store.peek(ref('held'))).equals(undefined)
    held.release()
    expect(released).has.length(2)
    const again = await store.acquire(ref('held'))
    expect(asked).deep.equals(['held', 'idle', 'held'])
    again.release()
    store.clear()
    expect(released).has.length(3)
    // One on its way as it is cleared is let go as it lands.
    waits = true
    const late = store.acquire(ref('late')).then(
      () => 'came',
      () => 'gone'
    )
    await tick()
    store.clear()
    answers[0]()
    expect(await late).equals('gone')
    expect(released).has.length(4)
  })

  it('deletes what nobody holds as the block list changes, though nothing is asked for', async () => {
    const listeners = new Set<ChatEngineListener>()
    const store = openedMediaOf(
      Object.assign(engine, {
        subscribe: (listener: ChatEngineListener) => {
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        }
      }),
      files
    )
    const tell = (): void => {
      for (const listener of listeners) listener({ type: 'conversations' })
    }
    const held = await store.acquire(ref('held'))
    ;(await store.acquire(ref('idle'))).release()
    waits = true
    const late = store.acquire(ref('late'))
    await tick()
    tell()
    expect(released).deep.equals([])
    engine.blockRevision = 2
    tell()
    expect(released.map(uri => uri.split('#')[0])).deep.equals([
      'blob:idle.jpg'
    ])
    // The blocked person's row goes, and its photo with it.
    held.release()
    expect(released).has.length(2)
    // Who asks now joins no download of before.
    const again = store.acquire(ref('late'))
    await tick()
    expect(asked).deep.equals(['held', 'idle', 'late', 'late'])
    expect(stopped).deep.equals([])
    answers[1]()
    expect((await again).file.uri).contains('blob:late.jpg')
    answers[0]()
    expect(
      await late.then(
        () => 'came',
        () => 'gone'
      )
    ).equals('gone')
  })

  it('measures a photo once, and one that cannot be drawn is there without a size', async () => {
    const store = new OpenedMedia(engine, files)
    let measured = 0
    sizes.getSize = (
      uri: string,
      found: (w: number, h: number) => void,
      failed: () => void
    ) => {
      measured += 1
      if (uri.includes('odd')) failed()
      else found(300, 200)
    }
    expect(await store.measure(ref('a'))).equals(undefined)
    await store.acquire(ref('a'))
    await store.acquire(ref('odd'))
    await store.measure(ref('a'))
    expect(await store.measure(ref('a'))).deep.include({
      width: 300,
      height: 200
    })
    expect(store.peek(ref('a'))).deep.include({ width: 300, height: 200 })
    expect(await store.measure(ref('odd'))).has.keys('uri')
    expect(measured).equals(2)
  })

  it('is one for an engine and its files, and tells of a poster made here', () => {
    const store = openedMediaOf(engine, files)
    expect(openedMediaOf(engine, files)).equals(store)
    expect(openedMediaOf({ ...engine }, files)).not.equals(store)
    let heard = 0
    const stop = store.onPoster(() => {
      heard += 1
    })
    store.posterMade()
    stop()
    store.posterMade()
    expect(heard).equals(1)
    expect(isPhoto(ref('a'))).equals(true)
    expect(isPhoto({ contentType: 'video/mp4' })).equals(false)
  })
})
