import { expect } from 'chai'
import { IDBFactory } from 'fake-indexeddb'
import { describe, it } from 'mocha'

import { newDeviceKeys } from '../../../common/chatCrypto/keys'
import { userIdOfGumbo } from '../../../common/userId'
import {
  b64,
  type ChatKeyRecord,
  type ChatKeyStore,
  type MentionMetadata,
  newRecord
} from '../keyRecord'
import { webKeyStore } from '../keyStore'
import { KeyHolder } from './context'
import { StaleChatSetupError } from './links'

describe('KeyHolder', () => {
  it('drops an old device’s queued epoch-key write after its replacement is installed', async () => {
    const original = newRecord(userIdOfGumbo(1), 'cdv_old', newDeviceKeys())
    const replacement = newRecord(original.userId, 'cdv_new', newDeviceKeys())
    const store = {
      load: async () => replacement,
      save: async () =>
        expect.fail('The new record must keep its empty keyring'),
      wipe: async () => {},
      exists: async () => true
    }
    const holder = new KeyHolder(store, original)
    const swap = holder.replace(store.load)
    const late = holder
      .update(record => ({
        ...record,
        epochKeys: { cnv_practice: { 1: b64(new Uint8Array(32)) } }
      }))
      .catch((error: unknown) => error)
    await swap
    expect(await late).instanceOf(StaleChatSetupError)
    expect(holder.record).equals(replacement)
  })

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
  it('keeps the key queue usable during a stalled optional rank seal and discards its late result', async () => {
    const factory = new IDBFactory()
    const record = newRecord(userIdOfGumbo(1), 'cdv_web', newDeviceKeys())
    let entered!: () => void
    let release!: () => void
    const sealing = new Promise<void>(resolve => {
      entered = resolve
    })
    const resume = new Promise<void>(resolve => {
      release = resolve
    })
    const subtle = globalThis.crypto.subtle
    let stall = true
    const slow = {
      generateKey: subtle.generateKey.bind(subtle),
      decrypt: subtle.decrypt.bind(subtle),
      encrypt: async (...args: Parameters<SubtleCrypto['encrypt']>) => {
        if (
          stall &&
          new TextDecoder()
            .decode((args[0] as AesGcmParams).additionalData)
            .endsWith('/mention-ranks')
        ) {
          stall = false
          entered()
          await resume
        }
        return await subtle.encrypt(...args)
      }
    }
    const store = webKeyStore({
      indexedDB: factory,
      subtle: slow as SubtleCrypto,
      stepTimeoutMs: 150
    })
    await store.save(record)
    const holder = new KeyHolder(store, record)
    const scans = (through: number): MentionMetadata => ({
      mentionScans: { room: { through, locked: {}, visibility: '' } }
    })
    const pending = holder
      .updateMentions(() => scans(1))
      .catch((error: unknown) => error)
    await sealing
    await holder.update(current => ({ ...current, pendingLinkId: 'clk_new' }))
    expect(holder.record.pendingLinkId).equals('clk_new')
    expect(String(await pending)).contains('could not be opened')
    await holder.updateMentions(() => scans(2))
    release()
    await new Promise<void>(resolve => setImmediate(resolve))
    expect((await store.load(record.userId))?.mentionScans).deep.equals(
      scans(2).mentionScans
    )
    expect(holder.record.pendingLinkId).equals('clk_new')
  })

  it('retains a newer device rank when a concurrent account key save finishes', async () => {
    const account = newRecord(userIdOfGumbo(1), 'cdv_web', newDeviceKeys())
    const store = webKeyStore({ indexedDB: new IDBFactory() })
    await store.save(account)
    const save = store.save
    let started!: () => void
    let release!: () => void
    const writing = new Promise<void>(resolve => {
      started = resolve
    })
    const resume = new Promise<void>(resolve => {
      release = resolve
    })
    store.save = async next => {
      started()
      await resume
      await save(next)
    }
    const holder = new KeyHolder(store, account)
    const keyWrite = holder.update(latest => ({
      ...latest,
      pendingLinkId: 'clk_pending'
    }))
    await writing
    const metadata: MentionMetadata = {
      mentionRanks: {
        practice: {
          [userIdOfGumbo(2)]: {
            id: 'msg_earned',
            sentAt: '2027-01-01T00:00:00Z'
          }
        }
      },
      mentionScans: { practice: { through: 8, visibility: '', locked: {} } }
    }
    try {
      await holder.updateMentions(() => metadata)
    } finally {
      release()
    }
    const updated = await keyWrite
    expect(updated.pendingLinkId).equals('clk_pending')
    for (const record of [
      updated,
      holder.record,
      await store.load(account.userId)
    ]) {
      expect(record?.mentionRanks).deep.equals(metadata.mentionRanks)
      expect(record?.mentionScans).deep.equals(metadata.mentionScans)
    }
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
