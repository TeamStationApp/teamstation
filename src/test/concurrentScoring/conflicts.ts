import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'

import {
  exchangeLine,
  type NetworkExchange
} from '../../../e2e/core/networkLog'
import type { ConcurrentScoringRig } from './concurrentScoring'

/**
 * Both authors start on one version; choose which request reaches the
 * server first. `older` scores first (a Ball), the other second (a Called
 * Strike); `first` is the one whose save reaches the server first. Each
 * author's saves are held by taking that browser off the network
 * (maestro-d's setNetworkConditions) and released by bringing it back.
 * Back online, an author's save goes again only when the scoring session's
 * retry timer fires (it backs off from 1 to 30 seconds), so each release
 * waits for that author's own save to be sent and answered. Every attempt
 * is read from that browser's network log.
 */
export async function conflictingPitches(
  rig: ConcurrentScoringRig,
  older: 0 | 1,
  first: 0 | 1
): Promise<void> {
  await rig.open()
  const newer = 1 - older
  const expected =
    first === older ? { balls: 1, strikes: 0 } : { balls: 0, strikes: 1 }
  const countOf = (
    events: Awaited<ReturnType<typeof rig.api.gameEvents>>
  ): { balls: unknown; strikes: unknown } | undefined => {
    const count = events.currentPlay?.count
    if (count == null) return undefined
    assert(typeof count === 'object' && 'balls' in count && 'strikes' in count)
    return { balls: count.balls, strikes: count.strikes }
  }
  const path = `/games/${rig.fixture.ids.game}/events`
  /** Where each author's log stood before its browser went off the network. */
  const began: number[] = []
  /** Where it stood as the browser was let back on; unset while it is held. */
  const released: Array<number | undefined> = [undefined, undefined]
  const writes = async (
    index: number,
    since: number
  ): Promise<NetworkExchange[]> =>
    await rig.network(index).exchanges(
      {
        url: path,
        method: 'POST',
        where: request => new URL(request.url).pathname.endsWith(path)
      },
      { since }
    )
  /**
   * The bodies of an author's attempts so far. Offline, the browser fails
   * each attempt and the screen sends the same save again: one original
   * pitch per author is held.
   */
  const held = async (index: number): Promise<Set<string | undefined>> =>
    new Set(
      (await writes(index, began[index])).map(({ request }) => request.postData)
    )
  /** An author's saves since it was let go. */
  const sent = async (index: number): Promise<NetworkExchange[]> => {
    const since = released[index]
    return since == null ? [] : await writes(index, since)
  }
  const release = async (index: number): Promise<void> => {
    released[index] = await rig.network(index).mark()
    await rig.clients[index].m.setNetworkConditions({ offline: false })
  }
  const answered = (saves: NetworkExchange[]): number =>
    saves.filter(({ response }) => response != null).length
  /** How many released saves had ended at the last look, and when that changed. */
  let ended = 0
  let lastAnswer = 0
  const evidence: unknown[] = []
  const wait = async (
    check: () => Promise<boolean>,
    label: string,
    ms = 15000
  ): Promise<void> => {
    const until = Date.now() + ms
    while (!(await check())) {
      if (Date.now() > until) throw new Error(`Timed out: ${label}`)
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }
  const cleanup: Array<() => Promise<void>> = []
  try {
    for (const index of [0, 1]) {
      const { m } = rig.clients[index]
      began[index] = await rig.network(index).mark()
      await m.setNetworkConditions({ offline: true })
      cleanup.push(async () => {
        await m.setNetworkConditions({ offline: false })
      })
    }
    await rig.tap(older, '^Ball$')
    await wait(async () => (await held(older)).size > 0, 'older pitch held')
    await rig.tap(newer, '^Called Strike$')
    await wait(async () => (await held(newer)).size > 0, 'newer pitch held')
    for (const index of [0, 1])
      assert.equal(
        (await held(index)).size,
        1,
        'Only one original pitch per author is held'
      )
    evidence.push({ firstAcceptedAuthor: first, releasedAt: Date.now() })
    await release(first)
    // The retry timer's longest wait is 30 seconds.
    const settleMs = 45000
    await wait(
      async () =>
        answered(await sent(first)) > 0 &&
        JSON.stringify(
          countOf(await rig.api.gameEvents(rig.fixture.ids.game))
        ) === JSON.stringify(expected),
      'first request accepted',
      settleMs
    )
    await release(1 - first)
    await wait(
      async () => {
        // One read of each author's log a poll, which every check shares.
        const byAuthor = [await sent(0), await sent(1)]
        const saves = byAuthor.flat()
        const over = saves.filter(
          ({ response, failed }) => response != null || failed != null
        ).length
        if (over !== ended) {
          ended = over
          lastAnswer = Date.now()
        }
        return (
          answered(byAuthor[1 - first]) > 0 &&
          over === saves.length &&
          Date.now() - lastAnswer >= 3000
        )
      },
      'conflicting requests and recovery settle',
      settleMs
    )
    const events = await rig.api.gameEvents(rig.fixture.ids.game)
    evidence.push({ finalAt: Date.now(), count: countOf(events) })
    assert.deepEqual(
      countOf(events),
      expected,
      'First server-accepted pitch must survive either device clock order'
    )
    await rig.converge(first, 'first accepted conflicting pitch')
    await rig.capture('conflict-final')
    await rig.pitch(1 - first, 'Ball')
    assert.deepEqual(
      countOf(await rig.api.gameEvents(rig.fixture.ids.game)),
      { ...expected, balls: expected.balls + 1 },
      'Rejected scorer can continue after canonical adoption'
    )
  } finally {
    for (const [index, since] of began.entries())
      evidence.push(
        await writes(index, since).then(
          saves => {
            const bodies = [
              ...new Set(saves.map(({ request }) => request.postData))
            ]
            return {
              author: index,
              saves: saves.map(save => ({
                line: exchangeLine(save),
                requestAt: save.request.time,
                held: save.seq < (released[index] ?? Infinity),
                // The same number for the same body sent again.
                save: bodies.indexOf(save.request.postData) + 1,
                answeredAt: save.response?.time ?? save.failed?.time
              }))
            }
          },
          // Evidence only: a log that cannot be read hides no failure.
          (error: unknown) => ({ author: index, unread: String(error) })
        )
      )
    for (const close of cleanup.reverse()) await close()
    await writeFile(
      rig.ctx.artifact('conflict-delivery.json'),
      JSON.stringify(evidence, null, 2)
    )
  }
}
