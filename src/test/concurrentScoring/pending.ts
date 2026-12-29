/* eslint-disable @typescript-eslint/prefer-nullish-coalescing -- Browser probes cannot reference transpiler helpers. */
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'

import type { NetworkExchange } from '../../../e2e/core/networkLog'
import type { ConcurrentScoringRig } from './concurrentScoring'

/**
 * A remote pitch accepted while this device's saves are still in flight:
 * scorer B's post is held (B's browser off the network) while B records a ball and A records a
 * called strike. Released, B's post is superseded and B's session rebases
 * on the server's history. Each panel credits only the other scorer, by
 * name, with what the server accepted from them.
 */
export async function pendingStretch(rig: ConcurrentScoringRig): Promise<void> {
  await rig.open()
  const card = '[data-testid="remote-scoring-updates"]'
  const panelText = async (index: number): Promise<string> =>
    await rig.clients[index].page!.evaluate(selector => {
      const element = document.querySelector(selector)
      if (element == null) return ''
      const text = element.textContent
      return text == null ? '' : text
    }, card)
  const path = `/games/${rig.fixture.ids.game}/events`
  // B's saves are held by taking B's browser off the network (maestro-d's
  // setNetworkConditions), so none reaches the server; the attempts are read
  // from its network log.
  const scorerB = rig.clients[1].m
  const network = rig.network(1)
  const saves = async (since: number): Promise<NetworkExchange[]> =>
    await network.exchanges(
      {
        url: path,
        method: 'POST',
        where: request => new URL(request.url).pathname.endsWith(path)
      },
      { since }
    )
  const wait = async (
    check: () => Promise<boolean>,
    label: string,
    ms = 20000
  ): Promise<void> => {
    const until = Date.now() + ms
    while (!(await check())) {
      if (Date.now() > until) throw new Error(`Timed out: ${label}`)
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }
  const evidence: unknown[] = []
  const held = await network.mark()
  await scorerB.setNetworkConditions({ offline: true })
  try {
    // The screen takes no further pitch while its save is unanswered, so B's
    // stretch holds one Ball.
    await rig.tap(1, '^Ball$')
    await wait(async () => (await saves(held)).length > 0, 'B save held')
    // A's strike is accepted while B's save is held: the screens differ until
    // B's save is answered, so this is no converging pitch.
    await rig.tap(0, '^Called Strike$')
    await wait(
      async () =>
        Object.values(
          (await rig.api.gameEvents(rig.fixture.ids.game)).scoringAuthorship
            ?.plays ?? {}
        ).flat().length === 1,
      "A's strike accepted"
    )
    const accepted = await rig.api.gameEvents(rig.fixture.ids.game)
    evidence.push({ whileHeld: accepted.scoringAuthorship })
    const released = await network.mark()
    await scorerB.setNetworkConditions({ offline: false })
    // Back online, B's save goes again only when its retry timer fires (it
    // backs off to 30 seconds); the three-second allowance starts at the
    // server's answer.
    await wait(
      async () =>
        (await saves(released)).some(({ response }) => response != null),
      'B save answered',
      45000
    )
    await rig.converge(0, 'superseded pending saves rebased')
    await rig.capture('pending-stretch-after')
    const remote = await panelText(1)
    const a = rig.fixture.accounts['scorer-a'].userId
    const b = rig.fixture.accounts['scorer-b'].userId
    // Each panel names a scorer as its own reader may read them, so check
    // the row and the server's credit rather than one spelling of a name.
    assert(remote.includes(': Called strike'), remote)
    assert(!remote.includes('Ball'), 'B never sees its own pitches')
    // B's competing pitches from the stale version do not survive; B then
    // scores on the accepted history and A sees exactly that, credited.
    await rig.pitch(1, 'Ball')
    await wait(
      async () => (await panelText(0)).includes(': Ball'),
      'A sees B credited'
    )
    const final = await rig.api.gameEvents(rig.fixture.ids.game)
    const authors = Object.values(final.scoringAuthorship!.plays).flat()
    assert.deepEqual(authors, [a, b])
    evidence.push({ final: final.scoringAuthorship })
  } finally {
    await scorerB.setNetworkConditions({ offline: false })
    await writeFile(
      rig.ctx.artifact('pending-stretch.json'),
      JSON.stringify(evidence, null, 2)
    )
  }
}
