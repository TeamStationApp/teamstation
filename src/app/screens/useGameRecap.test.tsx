import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { GameRecap, RecapDocument } from '../../common/gameRecap'
import type { GameSocketEvent } from '../../common/gameSocket'
import { REREAD_FIRST_MS } from '../plays/usePlays'
import {
  type OpenClip,
  type RecapRead,
  useGameRecap,
  type UseGameRecapOptions
} from './useGameRecap'

const story = (headline: string): RecapDocument => ({
  headline,
  dateLine: 'Saturday, April 10',
  paragraphs: [[{ text: 'They won.', kind: 'totals', plays: [] }]]
})
const ready = (headline: string): GameRecap => ({
  status: 'ready',
  document: story(headline),
  clips: {}
})
const without = (status: GameRecap['status']): GameRecap => ({
  status,
  document: null,
  clips: {}
})

/** A read the test answers when it is ready to. */
interface Asked {
  gameId: string
  answer: (recap: GameRecap) => Promise<void>
  fail: () => Promise<void>
}

let asked: Asked[] = []
const client: UseGameRecapOptions['client'] = {
  gameRecap: async gameId =>
    await new Promise((resolve, reject) => {
      asked.push({
        gameId,
        answer: async recap => {
          await act(async () => {
            resolve(recap)
          })
        },
        fail: async () => {
          await act(async () => {
            reject(new Error('offline'))
          })
        }
      })
    })
}

/** An event as far as the hook reads it. */
interface SentEvent {
  type: GameSocketEvent['type']
  gameId?: string
  kind?: string
}
let listeners = new Set<(event: GameSocketEvent) => void>()
const socket: NonNullable<UseGameRecapOptions['socket']> = {
  subscribe: (_gameId, listener) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }
}
async function send(event: SentEvent): Promise<void> {
  await act(async () => {
    for (const listener of [...listeners]) listener(event as GameSocketEvent)
  })
}

const VIDEO: UseGameRecapOptions['videos'][number] = {
  id: 'v1',
  status: 'ready',
  startAt: '2027-04-10T18:00:00Z',
  durationSec: 60,
  syncOffsetSec: 0
}

let root: Root | undefined
let seen: RecapRead[] = []
/** How often the screen that holds the recap was drawn on the page. */
let commits = 0
let retry: () => void = () => undefined
let open: OpenClip | null = null
let openClip: (play: number) => void = () => undefined
const now = (): RecapRead => seen[seen.length - 1]
const headline = (): string | undefined => {
  const read = now()
  return read.state === 'ready' ? read.document.headline : undefined
}

const defaults: UseGameRecapOptions = {
  client,
  gameId: 'g1',
  enabled: true,
  videos: [],
  socket
}
function Reader(props: UseGameRecapOptions): null {
  const recap = useGameRecap(props)
  seen.push(recap.read)
  retry = recap.retry
  open = recap.open
  openClip = recap.openClip
  useLayoutEffect(() => {
    commits += 1
  })
  return null
}
async function draw(props: Partial<UseGameRecapOptions> = {}): Promise<void> {
  root ??= createRoot(document.createElement('div'))
  await act(async () => {
    root!.render(<Reader {...defaults} {...props} />)
  })
}

describe('reading a recap', function () {
  // The waits between reads, run by the test rather than the clock.
  let waits: Array<{ run: () => void; ms: number }> = []
  const { setTimeout: realSet, clearTimeout: realClear } = globalThis

  beforeEach(() => {
    asked = []
    seen = []
    waits = []
    listeners = new Set()
    globalThis.setTimeout = ((run: () => void, ms = 0) => {
      if (ms < REREAD_FIRST_MS) return realSet(run, ms)
      const wait = { run, ms }
      waits.push(wait)
      return wait
    }) as unknown as typeof setTimeout
    globalThis.clearTimeout = ((
      wait: ReturnType<typeof setTimeout> | undefined
    ) => {
      const at = waits.indexOf(wait as never)
      if (at === -1) realClear(wait)
      else waits.splice(at, 1)
    }) as typeof clearTimeout
  })
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    globalThis.setTimeout = realSet
    globalThis.clearTimeout = realClear
  })

  it('reads nothing until it is on show, and says each thing the server answers', async () => {
    await draw({ enabled: false })
    expect(asked).length(0)
    expect(now()).deep.equals({ state: 'loading' })
    await draw()
    expect(asked.map(read => read.gameId)).deep.equals(['g1'])
    expect(now()).deep.equals({ state: 'loading' })
    await asked[0].answer(without('pending'))
    expect(now()).deep.equals({ state: 'pending' })
    for (const [answer, state] of [
      [without('failed'), 'failed'],
      [without('absent'), 'absent'],
      // Ready without a text is no text to show.
      [without('ready'), 'failed']
    ] as const) {
      await send({ type: 'resync' })
      await asked.at(-1)!.answer(answer)
      expect(now()).deep.equals({ state })
    }
    await send({ type: 'resync' })
    await asked.at(-1)!.answer(ready('Owls hold on'))
    expect(headline()).equals('Owls hold on')
  })

  it('reads again when the recap changes, once the socket hears the game and after a resync, and on nothing else', async () => {
    await draw()
    await asked[0].answer(ready('One'))
    for (const event of [
      { type: 'change', gameId: 'g1', kind: 'playEdits' },
      { type: 'change', gameId: 'g1', kind: 'game' }
    ] satisfies SentEvent[]) {
      await send(event)
      expect(asked, JSON.stringify(event)).length(1)
    }
    await send({ type: 'change', gameId: 'g1', kind: 'recap' })
    expect(asked).length(2)
    // The old text goes while a new one is written.
    await asked[1].answer(without('pending'))
    expect(now()).deep.equals({ state: 'pending' })
    await send({ type: 'resync' })
    expect(asked).length(3)
    await send({ type: 'error' })
    expect(asked).length(3)
    await send({ type: 'subscribed' })
    expect(asked).length(4)
    await send({ type: 'updateRequired' })
    await send({ type: 'subscribed' })
    expect(asked).length(5)
    // Only the last one asked for counts, whichever answers last.
    await asked[4].answer(ready('Five'))
    await asked[3].answer(ready('Four'))
    await asked[2].fail()
    expect(headline()).equals('Five')
    expect(waits).length(0)
  })

  it('finds a recap written between its first read and the socket hearing the game', async () => {
    await draw()
    await asked[0].answer(without('pending'))
    await send({ type: 'subscribed' })
    expect(now()).deep.equals({ state: 'pending' })
    await asked[1].answer(ready('Written meanwhile'))
    expect(headline()).equals('Written meanwhile')
  })

  it('reads again when a video of the game is added, turns ready, is cut anew, hidden or removed, and on no other change', async () => {
    await draw()
    await asked[0].answer(ready('One'))
    let reads = 1
    const change = async (
      videos: UseGameRecapOptions['videos'],
      read: boolean,
      what: string
    ): Promise<void> => {
      await draw({ videos })
      if (read) reads++
      expect(asked, what).length(reads)
      if (read) await asked.at(-1)!.answer(ready('One'))
    }
    const poster = { ...VIDEO, posterUrl: '/another.jpg' }
    await change([{ ...VIDEO, status: 'live' }], false, 'one still live')
    await change([VIDEO], true, 'turned ready')
    await change([{ ...VIDEO }], false, 'the same said again')
    await change([poster], false, 'a poster’s new address')
    await change([VIDEO, { ...VIDEO, id: 'v2' }], true, 'added')
    await change([{ ...VIDEO, id: 'v2' }, VIDEO], false, 'in another order')
    await change([VIDEO], true, 'hidden')
    await change([{ ...VIDEO, syncOffsetSec: 2 }], true, 'nudged')
    await change([], true, 'removed')
  })

  it('says that a first read failed, and starts over when asked to', async () => {
    await draw()
    await asked[0].fail()
    expect(now()).deep.equals({ state: 'unavailable' })
    expect(waits).length(0)
    await act(async () => {
      retry()
    })
    expect(asked).length(2)
    expect(now()).deep.equals({ state: 'loading' })
    await asked[1].answer(ready('Two'))
    expect(headline()).equals('Two')
  })

  it('keeps the text when a later read fails, and tries again, waiting longer each time', async () => {
    await draw()
    await asked[0].answer(ready('One'))
    await send({ type: 'resync' })
    await asked[1].fail()
    expect(headline()).equals('One')
    expect(waits.map(wait => wait.ms)).deep.equals([REREAD_FIRST_MS])
    await act(async () => {
      waits.shift()!.run()
    })
    expect(asked).length(3)
    await asked[2].fail()
    expect(waits.map(wait => wait.ms)).deep.equals([2 * REREAD_FIRST_MS])
    // News of the recap reads at once instead.
    await send({ type: 'change', gameId: 'g1', kind: 'recap' })
    expect(waits).length(0)
    await asked[3].answer(ready('Two'))
    expect(headline()).equals('Two')
  })

  it('drops an answer for another game, or for a reader who may no longer read it', async () => {
    await draw()
    await draw({ gameId: 'g2' })
    expect(asked.map(read => read.gameId)).deep.equals(['g1', 'g2'])
    await asked[0].answer(ready('Of g1'))
    expect(now()).deep.equals({ state: 'loading' })
    await asked[1].answer(ready('Of g2'))
    expect(headline()).equals('Of g2')
    // Never drawn for another game, not even in the render that changes it.
    const before = seen.length
    await draw({ gameId: 'g3' })
    for (const read of seen.slice(before)) expect(read.state).equals('loading')
    await draw({ gameId: 'g3', enabled: false })
    await asked[2].answer(ready('Of g3'))
    expect(now()).deep.equals({ state: 'loading' })
    await draw({ gameId: 'g3' })
    expect(asked).length(4)
    await asked[3].fail()
    await draw({ gameId: 'g3', enabled: false })
    expect(now()).deep.equals({ state: 'loading' })
  })

  it('lets the last read go in the one draw that leaves it or starts over', async () => {
    await draw({ videos: [VIDEO] })
    await asked[0].answer({
      ...ready('One'),
      clips: { 4: { videoId: VIDEO.id, start: 40, end: 49 } }
    })
    await act(async () => {
      openClip(4)
    })
    expect(open).not.equals(null)
    commits = 0
    await draw({ videos: [VIDEO], enabled: false })
    expect(commits).equals(1)
    expect(now()).deep.equals({ state: 'loading' })
    expect(open).equals(null)
    // Opened again, it is read anew, with nothing of the last read shown.
    await draw({ videos: [VIDEO] })
    expect(commits).equals(2)
    expect(now()).deep.equals({ state: 'loading' })
    await asked[1].fail()
    commits = 0
    await act(async () => {
      retry()
    })
    expect(commits).equals(1)
    expect(now()).deep.equals({ state: 'loading' })
    expect(asked).length(3)
  })

  it('reads anew for another client, and for a game come back to', async () => {
    await draw()
    await asked[0].answer(ready('Of g1'))
    await draw({ gameId: 'g2' })
    await draw()
    expect(now()).deep.equals({ state: 'loading' })
    await asked[2].answer(ready('Of g1 again'))
    expect(headline()).equals('Of g1 again')
    await draw({ client: { gameRecap: client.gameRecap } })
    expect(now()).deep.equals({ state: 'loading' })
    await asked[3].answer(ready('For another'))
    expect(headline()).equals('For another')
  })

  it('does without a socket, and with one that cannot subscribe', async () => {
    await draw({ socket: undefined })
    await asked[0].answer(ready('One'))
    expect(headline()).equals('One')
    await draw({
      socket: {
        subscribe: () => {
          throw new Error('no transport')
        }
      }
    })
    expect(headline()).equals('One')
  })

  describe('the clip a sentence opened', () => {
    const cut = (...plays: number[]): GameRecap => ({
      ...ready('One'),
      clips: Object.fromEntries(
        plays.map(play => [
          String(play),
          {
            videoId: play < 10 ? 'v1' : 'v2',
            start: play * 10,
            end: play * 10 + 9
          }
        ])
      )
    })
    const videos = [VIDEO, { ...VIDEO, id: 'v2' }]
    const tap = async (play: number): Promise<void> => {
      await act(async () => {
        openClip(play)
      })
    }

    it('opens at its start, wanting to play, and anew on each tap, with the sound as it was left', async () => {
      await draw({ videos })
      await tap(4)
      expect(open).equals(null)
      await asked[0].answer(cut(4, 12))
      expect(open).equals(null)
      await tap(4)
      expect(open).deep.equals({
        play: 4,
        clip: { videoId: 'v1', start: 40, end: 49 },
        at: { sec: 40, plays: true, ended: false, muted: false }
      })
      const first = open!
      first.at.sec = 47
      first.at.muted = true
      await tap(4)
      expect(open).not.equals(first)
      expect(open!.at).deep.equals({
        sec: 40,
        plays: true,
        ended: false,
        muted: true
      })
      await tap(12)
      expect(open!.clip.videoId).equals('v2')
      // A play with no clip opens nothing.
      await tap(7)
      expect(open!.play).equals(12)
    })

    it('plays on through later reads and other videos, and closes for good when its own clip, its video or the text goes', async () => {
      await draw({ videos })
      await asked[0].answer(cut(4, 12))
      await tap(4)
      const first = open
      const reads = async (recap: GameRecap): Promise<void> => {
        await send({ type: 'resync' })
        await asked.at(-1)!.answer(recap)
      }
      await reads(cut(4, 5))
      expect(open).equals(first)
      await draw({ videos: [VIDEO] })
      expect(open).equals(first)
      await asked.at(-1)!.answer(cut(4))
      await reads(cut(5))
      expect(open).equals(null)
      await reads(cut(4, 5))
      expect(open).equals(null)
      await tap(4)
      // Its video hidden: at once, before any read says so.
      await draw({ videos: [{ ...VIDEO, id: 'v2' }] })
      expect(open).equals(null)
      await asked.at(-1)!.answer(cut(12))
      await tap(12)
      expect(open).not.equals(null)
      await reads(without('pending'))
      expect(open).equals(null)
    })
  })
})
