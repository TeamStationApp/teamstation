import { expect } from 'chai'
import { IDBFactory } from 'fake-indexeddb'
import { describe, it } from 'mocha'

import { newDeviceKeys } from '../../../common/chatCrypto/keys'
import { userIdOfGumbo } from '../../../common/userId'
import {
  b64,
  type ChatKeyRecord,
  type ChatKeyStore,
  newRecord
} from '../keyRecord'
import { webKeyStore } from '../keyStore'
import { KeyHolder } from './context'

describe('KeyHolder', () => {
  it('saves on the update after a rejected save', async () => {
    const record = newRecord(userIdOfGumbo(1), 'cdv_1', newDeviceKeys())
    const saved: ChatKeyRecord[] = []
    const store = {
      async save(next: ChatKeyRecord) {
        saved.push(next)
        if (saved.length === 1) throw new Error('Chat keys could not be opened')
      }
    }
    const holder = new KeyHolder(store as unknown as ChatKeyStore, record)
    await holder
      .update(current => ({ ...current, pendingLinkId: 'clk_first' }))
      .catch(() => undefined)
    const second = await holder.update(current => ({
      ...current,
      pendingLinkId: 'clk_second'
    }))
    expect(saved.map(item => item.pendingLinkId)).deep.equals([
      'clk_first',
      'clk_second'
    ])
    expect(second.pendingLinkId).equals('clk_second')
  })
  it('keeps an earned, subsequently deleted mention and independent keys across stale browser tabs', async () => {
    const factory = new IDBFactory()
    const tabA = webKeyStore({ indexedDB: factory })
    const tabB = webKeyStore({ indexedDB: factory })
    const record = newRecord(userIdOfGumbo(1), 'cdv_web', newDeviceKeys())
    await tabA.save(record)
    const writerA = new KeyHolder(tabA, record)
    const writerB = new KeyHolder(tabB, (await tabB.load(record.userId))!)
    const scope = 'practice'
    const sender = userIdOfGumbo(2)
    const post = { id: 'msg_earned', sentAt: '2027-01-01T00:00:00Z' }
    await Promise.all([
      writerA.updateMentions(latest => ({
        ...latest,
        mentionRanks: { [scope]: { [sender]: post } }
      })),
      writerB.updateMentions(latest => ({
        ...latest,
        mentionScans: {
          [scope]: { through: 2, visibility: 'visible', locked: {} }
        }
      }))
    ])
    // With the original gone, ordinary stale key saves and later scans
    // are the only writes. Neither can reconstruct the earned mention.
    const epochKeys = { cnv_practice: { 1: b64(new Uint8Array(32).fill(7)) } }
    await tabA.save({ ...record, epochKeys })
    await writerB.updateMentions(latest => ({
      ...latest,
      mentionScans: {
        [scope]: { through: 4, visibility: 'visible', locked: {} }
      }
    }))
    await writerA.updateMentions(latest => latest)
    const reload = await webKeyStore({ indexedDB: factory }).load(record.userId)
    expect(reload?.mentionRanks?.[scope][sender]).deep.equals(post)
    expect(reload?.mentionScans?.[scope].through).equals(4)
    expect(reload?.epochKeys).deep.equals(epochKeys)

    await tabA.save({ ...record, deviceId: 'cdv_next' })
    expect((await tabB.load(record.userId))?.mentionRanks).equals(undefined)
    for (const wipe of [false, true]) {
      if (wipe) await tabA.wipe(record.userId)
      try {
        await writerB.updateMentions(latest => latest)
        expect.fail('Expected the retired device to be refused')
      } catch (error) {
        expect(String(error)).contains('no longer enrolled')
      }
    }
  })
})
