import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { DraftRatings } from '../../common/draftRatings'
import {
  RATINGS_HELD,
  sentToken,
  sharedRatings,
  stands,
  WHOLE_AFTER_MS
} from './boardToken'

const ratings = (name: string): DraftRatings => ({
  metrics: [],
  players: [],
  editableSources: [{ id: name, name }]
})

describe('a board’s token', () => {
  it('stands for a minute while it is the same, and for nothing else', () => {
    const sent = sentToken('held', 1000)
    expect(stands(sent, 'held', 1000)).equals(true)
    expect(stands(sent, 'held', 999 + WHOLE_AFTER_MS)).equals(true)
    expect(stands(sent, 'held', 1000 + WHOLE_AFTER_MS)).equals(false)
    expect(stands(sent, 'other', 1000)).equals(false)
    // A clock behind the one that sent it, or a token nobody sent.
    expect(stands(sent, 'held', 999)).equals(false)
    for (const odd of ['held', 'held.', 'held.!', '.', 'nothing'])
      expect(stands(odd, 'held', 1000), odd).equals(false)
  })
})

describe('the ratings a draft’s boards share', () => {
  it('are worked out once for a key, and again for another or after a minute', async () => {
    let worked = 0
    const read = async (key: string, now: number): Promise<DraftRatings> =>
      await sharedRatings(
        'shared',
        key,
        async () => {
          worked++
          await new Promise(resolve => setTimeout(resolve, 5))
          return ratings(`${key} ${worked}`)
        },
        now
      )
    const together = await Promise.all([
      read('a', 0),
      read('a', 1),
      read('a', 2)
    ])
    expect(worked).equals(1)
    expect(new Set(together).size).equals(1)
    expect((await read('b', 3)).editableSources[0].name).equals('b 2')
    expect(await read('b', 2 + WHOLE_AFTER_MS)).equals(await read('b', 4))
    expect(worked).equals(2)
    await read('b', 3 + WHOLE_AFTER_MS)
    expect(worked).equals(3)
  })

  it('leave a reader to their own read when the one they waited for failed, and keep no failure', async () => {
    const failing = sharedRatings('failed', 'a', async () => {
      await new Promise(resolve => setTimeout(resolve, 5))
      throw new Error('The connection was lost')
    })
    const waiting = sharedRatings('failed', 'a', async () => ratings('own'))
    let message = ''
    try {
      await failing
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).equals('The connection was lost')
    expect((await waiting).editableSources[0].name).equals('own')
    const again = await sharedRatings('failed', 'a', async () =>
      ratings('again')
    )
    expect(again.editableSources[0].name).equals('again')
  })

  it('are held for the drafts read last', async () => {
    let worked = 0
    const read = async (draft: string): Promise<void> => {
      await sharedRatings(draft, 'k', async () => {
        worked++
        return ratings(draft)
      })
    }
    await read('oldest')
    for (let i = 0; i < RATINGS_HELD; i++) await read(`draft ${i}`)
    await read(`draft ${RATINGS_HELD - 1}`)
    expect(worked).equals(RATINGS_HELD + 1)
    await read('oldest')
    expect(worked).equals(RATINGS_HELD + 2)
  })

  it('are let go once too old to give, whichever draft is read next', async () => {
    let freed = 0
    const read = async (draft: string, now: number): Promise<void> => {
      await sharedRatings(
        draft,
        'k',
        async () => {
          freed++
          return ratings(draft)
        },
        now
      )
    }
    const start = Date.now() + 10 * WHOLE_AFTER_MS
    await read('closed', start)
    await read('open', start + WHOLE_AFTER_MS)
    // At a time it could still be given, it is worked out again: it is gone.
    await read('closed', start + 1)
    expect(freed).equals(3)
  })
})
