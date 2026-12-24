import { expect } from 'chai'

import type { HarnessContext } from '../../core/spec'
import { flatten, label } from '../people/pinnedHeadLogic'
import type { seedAgeRoom } from './leagueAgeDraft'

type AgeRoom = Awaited<ReturnType<typeof seedAgeRoom>>
type Phone = Awaited<ReturnType<HarnessContext['attach']>>

/** Read the order displayed on the phone, including any rows below the fold. */
async function expectOrder(
  m: Phone,
  room: AgeRoom,
  indices: number[],
  showAges: boolean
): Promise<number[]> {
  const rowIds = room.players.map(p => 'draft-pool-row-' + p.id)
  const order = new Set<number>()
  let lastFrame: number[] = []
  for (let page = 0; page < 10 && order.size < rowIds.length; page++) {
    const nodes = flatten(await m.hierarchy())
    const screenHeight = Math.max(
      ...nodes.map(n => (n.bounds?.y ?? 0) + (n.bounds?.height ?? 0))
    )
    const dock = nodes.find(
      n => n.id?.endsWith('search-field-input') === true
    )?.bounds
    const bottom = dock?.y ?? screenHeight * 0.92
    const visible = nodes
      .filter(
        n =>
          n.bounds != null &&
          n.bounds.height > 0 &&
          n.bounds.y > screenHeight * 0.08 &&
          n.bounds.y + n.bounds.height <= bottom
      )
      .sort((a, b) => a.bounds!.y - b.bounds!.y)
    lastFrame = []
    for (const node of visible) {
      const i = rowIds.findIndex(id => node.id?.endsWith(id) === true)
      if (i < 0) continue
      const age = room.players[i].age
      if (showAges) {
        expect(label(node), room.players[i].name).to.match(
          new RegExp(', League age ' + (age ?? 'unavailable') + '$')
        )
      } else {
        expect(label(node)).not.to.contain('League age')
      }
      const cell = nodes.find(
        n => n.id?.endsWith('draft-age-' + room.players[i].id) === true
      )
      if (!showAges) expect(cell).to.equal(undefined)
      if (showAges && cell != null && age == null) {
        expect(
          flatten(cell)
            .map(n => n.text ?? '')
            .join('')
            .trim()
        ).to.equal('')
      }
      order.add(i)
      lastFrame.push(i)
    }
    if (order.size < rowIds.length) {
      await m.swipe({ start: '40%, 58%', end: '40%, 42%', duration: 420 })
    }
  }
  expect([...order], 'Draft pool, top to bottom').to.deep.equal(indices)
  return lastFrame
}

export async function checkNativeAgeOrder(
  ctx: HarnessContext,
  m: Phone,
  room: AgeRoom
): Promise<void> {
  const options = async (): Promise<void> => {
    await m.scrollUntilVisible({
      element: { id: 'draft-sort-options' },
      direction: 'UP'
    })
    await m.tapOn({ id: 'draft-sort-options' })
  }
  const done = async (): Promise<void> => m.tapOn({ id: 'draft-sort-done' })
  const select = async (slot: number, name: string): Promise<void> => {
    await m.tapOn({ id: 'draft-sort-field-' + slot })
    await m.tapOn({ text: '^Choose ' + name + '$' })
  }
  await m.assertVisible({ text: '.*Your turn.*', timeout: 20000 })
  await m.assertNotVisible({ id: 'league-age-cutoff-row' })
  await m.assertNotVisible({
    text: '.*Birth date.*|.*' + (room.year - 12) + '-08-(14|15|16).*'
  })
  await expectOrder(m, room, [0, 1, 2, 5, 3, 4], true)
  await options()
  await m.tapOn({ id: 'draft-age-column' })
  await done()
  await expectOrder(m, room, [0, 1, 2, 5, 3, 4], false)
  await options()
  await m.tapOn({ id: 'draft-age-column' })
  await select(2, 'Throwing')
  await select(3, 'Player')
  await done()
  await expectOrder(m, room, [1, 0, 2, 5, 3, 4], true)
  await options()
  await m.tapOn({ id: 'draft-sort-direction-2' })
  await done()
  await expectOrder(m, room, [2, 1, 0, 5, 3, 4], true)
  await options()
  await m.tapOn({ id: 'draft-sort-direction-1' })
  await done()
  const shown = await expectOrder(m, room, [3, 2, 1, 0, 5, 4], true)
  expect(shown, 'Screenshot includes the missing age').to.contain(4)
  expect(
    shown.filter(i => room.players[i].age === 12).length,
    'Visible tied ages'
  ).to.be.at.least(2)
  await m.takeScreenshot({ path: ctx.artifact('league-age-android.png') })
  await ctx.checkpoint(
    'sorted-coach-board',
    {
      expect: [{ id: 'draft-pool-row-' + room.players[4].id }]
    },
    m
  )
}
