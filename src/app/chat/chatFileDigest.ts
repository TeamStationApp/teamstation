import { call } from '../../common/chatCrypto/core'

/** Hashed in one go: about a millisecond on a phone. */
const SLICE = 1024 * 1024

/**
 * What tells a file's bytes from others, without keeping them. A file of more
 * than one slice is hashed a slice at a time, with the taps and the typing in
 * between, so that the answer is there when it is asked for; asked sooner, it
 * does what is left at once.
 */
export class ChatFileDigest {
  private at = 0
  private state = new Uint8Array(0)
  private digest: string | undefined

  /** `rest` is let go as soon as it has been hashed. */
  constructor(private rest: Uint8Array | undefined) {
    this.goOn()
  }

  private step(): void {
    const { rest, at } = this
    if (rest == null) return
    try {
      const slice = rest.subarray(at, at + SLICE)
      this.state = new Uint8Array(call('sha256Update', [this.state, slice])[0])
      this.at = at + slice.length
      if (this.at < rest.length) return
      this.digest = call('sha256Finish', [this.state])[0].join()
    } catch {
      // Without the crypto core no file is taken for another one.
    }
    this.rest = undefined
  }

  private goOn(): void {
    this.step()
    if (this.rest != null)
      setTimeout(() => {
        this.goOn()
      }, 0)
  }

  /** The hash, or nothing where it could not be made. */
  value(): string | undefined {
    while (this.rest != null) this.step()
    return this.digest
  }
}

const digests = new WeakMap<Uint8Array, ChatFileDigest>()

/** The digest of these bytes, begun the first time it is asked for. */
export function chatFileDigest(bytes: Uint8Array): ChatFileDigest {
  let digest = digests.get(bytes)
  if (digest == null) {
    digest = new ChatFileDigest(bytes)
    digests.set(bytes, digest)
  }
  return digest
}
