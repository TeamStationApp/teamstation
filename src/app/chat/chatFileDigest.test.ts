import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { CoreCall } from '../../common/chatCrypto/coreCall'
import { sha256 } from '../../common/chatCrypto/hash'
import { ChatFileDigest, chatFileDigest } from './chatFileDigest'

const core = require('../../common/chatCrypto/core') as { call: CoreCall }

/** Runs `work` with the core's calls counted, or refused. */
async function withCore(
  work: (calls: () => number) => void | Promise<void>,
  refuses = false
): Promise<void> {
  const { call } = core
  let calls = 0
  core.call = (op, args) => {
    calls++
    if (refuses) throw new Error('No core')
    return call(op, args)
  }
  try {
    await work(() => calls)
  } finally {
    core.call = call
  }
}

/** Two and a half slices. */
function video(last: number): Uint8Array {
  const bytes = new Uint8Array(2.5 * 1024 * 1024)
  bytes[bytes.length - 1] = last
  return bytes
}

describe('the digest of a picked file', () => {
  it('tells bytes apart, and is made once for the same ones', async () => {
    const bytes = new Uint8Array([1, 2, 3])
    await withCore(calls => {
      const digest = chatFileDigest(bytes)
      const made = calls()
      expect(chatFileDigest(bytes)).equals(digest)
      expect(digest.value()).equals(sha256(bytes).join())
      // The last call is that of the line above.
      expect(calls()).equals(made + 1)
    })
    const value = chatFileDigest(bytes).value()
    expect(new ChatFileDigest(bytes.slice()).value()).equals(value)
    expect(new ChatFileDigest(new Uint8Array([1, 2, 4])).value()).not.equals(
      value
    )
    expect(new ChatFileDigest(new Uint8Array(0)).value()).equals(
      sha256(new Uint8Array(0)).join()
    )
  })

  it('hashes a large file a slice at a time, and the rest when asked', async () => {
    const bytes = video(1)
    await withCore(async calls => {
      const digest = new ChatFileDigest(bytes)
      // One slice in the turn that began it.
      expect(calls()).equals(1)
      // The others, and the end of it, by themselves.
      for (let turn = 0; turn < 50 && calls() < 4; turn++)
        await new Promise(resolve => setTimeout(resolve, 1))
      expect(calls()).equals(4)
      expect(digest.value()).equals(sha256(bytes).join())
    })
    expect(new ChatFileDigest(bytes).value()).equals(sha256(bytes).join())
    expect(new ChatFileDigest(video(2)).value()).not.equals(
      sha256(bytes).join()
    )
  })

  it('has no answer without the crypto core', async () => {
    await withCore(() => {
      expect(new ChatFileDigest(new Uint8Array([1])).value()).equals(undefined)
    }, true)
  })
})
