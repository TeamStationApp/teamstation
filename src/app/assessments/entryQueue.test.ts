import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  entryDefinition,
  type RatingDefinition
} from '../../common/assessmentRubric'
import { badRequest, conflict } from '../../common/errors'
import { type EntryCell, entryQueue } from './entryQueue'

describe('assessor edits across station changes', () => {
  it('keeps the original station definition through a failed save and adopts the reviewed scale only on reapply', async () => {
    const updated: RatingDefinition = {
      id: 'throw',
      letter: 'A',
      name: 'Throw',
      description: 'New scale',
      type: 'integer',
      minimum: 1,
      maximum: 7
    }
    const before = entryDefinition({ ...updated, maximum: 5 })
    const writes: Array<string | undefined> = []
    const q = entryQueue(
      async cell => {
        writes.push(cell.reviewedDefinition)
        if (cell.reviewedDefinition !== entryDefinition(updated))
          throw conflict('Review the new scale', {
            reason: 'entryDefinition',
            rating: updated,
            version: 0,
            value: null
          })
        return { version: 1 }
      },
      { owner: {}, assessmentId: 'day', userId: 'assessor' },
      5000
    )
    q.change('player', 'throw', 3, 0, before)
    await q.flushAll()
    expect(writes).deep.eq([before])
    expect(q.get('player', 'throw')?.changedRating).deep.eq(updated)
    await q.flushAll()
    expect(writes).length(1)
    q.retry('player', 'throw')
    await q.flushAll()
    expect(writes).deep.eq([before, entryDefinition(updated)])
    expect(q.get('player', 'throw')).includes({
      value: 3,
      phase: 'saved',
      version: 1
    })
  })
  it('awaits an existing request on flush and can accept the newer saved value without writing again', async () => {
    const scope = { owner: {}, assessmentId: 'day', userId: 'coach' }
    let reply: (reason: Error) => void = () => {}
    let writes = 0
    const q = entryQueue(
      async () => {
        writes++
        return await new Promise((_resolve, reject) => {
          reply = reject
        })
      },
      scope,
      10000
    )
    const leave = q.subscribe(() => {})
    q.change('p', 'arm', 0, 0)
    const first = q.flushAll()
    leave()
    let finished = false
    const second = q.flushAll().then(() => {
      finished = true
    })
    await Promise.resolve()
    expect(finished).eq(false)
    reply(
      conflict('Changed', { reason: 'entryVersion', version: 2, value: null })
    )
    await Promise.all([first, second])
    const again = entryQueue(async () => ({ version: 9 }), scope)
    expect(again).eq(q)
    const detach = again.subscribe(() => {})
    expect(again.get('p', 'arm')).includes({
      value: 0,
      serverValue: null,
      version: 2,
      phase: 'error'
    })
    again.acceptSaved('p', 'arm')
    expect(again.get('p', 'arm')).includes({ value: null, phase: 'saved' })
    expect(writes).eq(1)
    detach()
    expect(entryQueue(async () => ({ version: 1 }), scope)).not.eq(q)
  })
  for (const correctDuringWrite of [true, false]) {
    it(
      'saves a corrected note after definitive validation failure, edited ' +
        (correctDuringWrite ? 'during' : 'after') +
        ' the request',
      async () => {
        const written: EntryCell[] = []
        let rejectFirst!: (error: Error) => void
        const queue = entryQueue(
          async cell => {
            written.push({ ...cell })
            if (written.length === 1)
              return await new Promise((_resolve, reject) => {
                rejectFirst = reject
              })
            return { version: cell.version + 1 }
          },
          { owner: {}, assessmentId: 'tryouts', userId: 'assessor' },
          5000
        )
        queue.change('p', 'notes', 'x'.repeat(5000), 4)
        const saving = queue.flushAll()
        if (correctDuringWrite) queue.change('p', 'notes', 'Corrected', 4)
        rejectFirst(badRequest('Note too long'))
        await saving
        if (!correctDuringWrite) {
          expect(queue.get('p', 'notes')?.phase).eq('error')
          queue.change('p', 'notes', 'Corrected', 4)
        }
        await queue.flushAll()
        expect(written.map(w => [w.version, String(w.value).length])).deep.eq([
          [4, 5000],
          [4, 9]
        ])
        expect(queue.get('p', 'notes')).includes({
          version: 5,
          value: 'Corrected',
          phase: 'saved'
        })
      }
    )
  }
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
      { owner: {}, assessmentId: 'day', userId: 'assessor' },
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
