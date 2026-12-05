import { expect } from 'chai'
import { describe, it } from 'mocha'

import { type EntryCell, entryQueue } from './entryQueue'

describe('assessor edits across station changes', () => {
  it('coalesces unsettled values, keeps cells separate, and replays the identical lost acknowledgement before a newer value', async () => {
    const calls: EntryCell[] = []
    let fail = true
    const q = entryQueue(
      async c => {
        calls.push({ ...c })
        if (c.playerId === 'a' && fail) {
          fail = false
          throw Error('Offline')
        }
        return { version: c.version + 1 }
      },
      () => {},
      5000
    )
    q.change('a', 'A', 3, 0)
    q.change('a', 'A', 0, 0)
    q.change('b', 'B', 'Two\nlines', 2)
    await q.flushAll()
    expect(q.get('a', 'A')?.phase).eq('error')
    expect(q.get('b', 'B')?.version).eq(3)
    q.change('a', 'A', null, 0)
    await q.flushAll()
    expect(
      calls.map(c => [c.playerId, c.ratingId, c.version, c.value])
    ).deep.eq([
      ['a', 'A', 0, 0],
      ['b', 'B', 2, 'Two\nlines'],
      ['a', 'A', 0, 0],
      ['a', 'A', 1, null]
    ])
    expect(q.get('a', 'A')?.phase).eq('saved')
  })
})
