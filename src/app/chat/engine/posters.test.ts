import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { ChatMessageEnvelope } from '../../../common/api'
import {
  type AttachmentRef,
  MAX_POSTER_BYTES,
  type PosterRef
} from '../../../common/chatContent'
import {
  blobLength,
  openAttachment as openBlob
} from '../../../common/chatCrypto/stream'
import { HttpError } from '../../../common/errors'
import { unb64 } from '../keyRecord'
import { POSTER_GRACE_MS } from './engine'
import { CASEY, flush, type HeldChat, heldChat } from './heldChat.test.helpers'
import { STANDS_MS } from './posterCache'
import type { OutgoingFile } from './send'

/** What a device takes for a JPEG of a size: its head, and filling. */
function jpeg(width: number, height: number, size = 400): Uint8Array {
  const bytes = new Uint8Array(size).fill(1)
  bytes.set([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8])
  new DataView(bytes.buffer).setUint16(7, height)
  new DataView(bytes.buffer).setUint16(9, width)
  return bytes
}
const clip = (at: number, poster?: Uint8Array): OutgoingFile => ({
  bytes: new Uint8Array(5000).fill(at + 1),
  contentType: 'video/mp4',
  fileName: `clip-${at}.mp4`,
  ...(poster == null
    ? {}
    : {
        poster: {
          bytes: poster,
          contentType: 'image/jpeg',
          width: 480,
          height: 270
        }
      })
})
const failed = async (work: Promise<unknown>): Promise<unknown> =>
  await work.then(
    () => undefined,
    (error: unknown) => error
  )

interface Upload {
  id: string
  size: number
  digest: string
  blob?: Uint8Array
}

/** A chat whose server keeps what is sent up to it. */
async function room(): Promise<{
  f: HeldChat
  uploads: Map<string, Upload>
  posts: ChatMessageEnvelope[]
  /** Holds or fails the part of an upload, by its number. */
  onPart: (act: (upload: Upload) => Promise<void>) => void
  most: () => number
}> {
  const f = heldChat()
  await f.engine.refresh()
  await f.engine.open('cnv_1')
  const uploads = new Map<string, Upload>()
  const posts: ChatMessageEnvelope[] = []
  let act = async (_: Upload): Promise<void> => {}
  let running = 0
  let most = 0
  const answer = (
    upload: Upload
  ): Awaited<ReturnType<typeof f.client.chatAttachment>> => ({
    id: upload.id,
    conversationId: 'cnv_1',
    size: upload.size,
    digest: upload.digest,
    completed: true,
    url: `https://files.example.test/${upload.id}`,
    expiresAt: undefined
  })
  f.client.createChatAttachment = async ({ size, digest }) => {
    const upload = { id: `cat_${uploads.size + 1}`, size, digest }
    uploads.set(upload.id, upload)
    return {
      id: upload.id,
      conversationId: 'cnv_1',
      size,
      completed: false,
      partSize: size,
      parts: 1,
      missing: [0]
    }
  }
  f.client.putChatAttachmentPart = async (id, _index, bytes) => {
    const upload = uploads.get(id)!
    most = Math.max(most, ++running)
    try {
      await act(upload)
      await flush(1)
      upload.blob = bytes
    } finally {
      running -= 1
    }
    return { received: 1, parts: 1, missing: [] }
  }
  f.client.completeChatAttachment = async id => answer(uploads.get(id)!)
  const post = f.client.postChatMessage.bind(f.client)
  f.client.postChatMessage = async (id, envelope) => {
    posts.push(envelope)
    return await post(id, envelope)
  }
  f.client.chatAttachment = async id => {
    const upload = uploads.get(id)
    if (upload?.blob == null) throw new HttpError('notFound', 'No such file')
    return answer(upload)
  }
  return {
    f,
    uploads,
    posts,
    onPart: next => {
      act = next
    },
    most: () => most
  }
}

describe('videos’ posters', () => {
  const real = globalThis.fetch
  let asked: string[]
  let blobs: Map<string, Uint8Array>
  beforeEach(() => {
    asked = []
    blobs = new Map()
    globalThis.fetch = async (url, init) => {
      const id = (url as string).split('/').at(-1)!
      asked.push(id)
      if (init?.signal?.aborted === true) throw new Error('aborted')
      const blob = blobs.get(id)!
      return new Response(blob.slice().buffer, {
        headers: { 'content-length': String(blob.length) }
      })
    }
  })
  afterEach(() => {
    globalThis.fetch = real
  })
  const postersOf = (
    sent: { attachments: AttachmentRef[] } | undefined
  ): Array<PosterRef | undefined> => sent!.attachments.map(file => file.poster)

  describe('sent', () => {
    it('go up beside their videos, three at once at most, and are named apart from them', async () => {
      const r = await room()
      const frames = Array.from({ length: 10 }, (_, at) =>
        jpeg(480, 270, 500 + at)
      )
      const sent = await r.f.engine.attach(
        'cnv_1',
        frames.map((frame, at) => clip(at, frame)),
        'Ten'
      )
      const files = sent!.attachments
      const posters = postersOf(sent)
      expect(files).has.length(10)
      expect(new Set(posters.map(poster => poster?.id)).size).equals(10)
      expect(r.most(), 'three posters and a file').at.most(4)
      expect(r.posts).has.length(1)
      expect(r.posts[0].attachmentIds).deep.equals(files.map(({ id }) => id))
      expect(r.posts[0].posterAttachmentIds).deep.equals(
        posters.map(poster => poster!.id)
      )
      // The server has them sealed, each under a key of its own.
      for (const [at, poster] of posters.entries()) {
        const { blob } = r.uploads.get(poster!.id)!
        expect(poster!.key).not.equals(files[at].key)
        expect(Buffer.from(blob!).includes(Buffer.from(frames[at]))).equals(
          false
        )
        expect(
          openBlob(unb64(poster!.key), blob!, unb64(poster!.digest))
        ).deep.equals(frames[at])
        expect(Object.keys(poster!).sort()).deep.equals(
          'contentType digest height id key size width'.split(' ')
        )
      }
      // The sender's own tile asks for none of them.
      expect(await r.f.engine.openPoster(posters[3]!)).deep.equals(frames[3])
      expect(asked).deep.equals([])
      r.f.engine.stop()
    })

    it('are left off when they fail, and never hold up what is sent', async () => {
      const r = await room()
      const size = blobLength(400)
      r.onPart(async upload => {
        if (upload.size === size && upload.id !== 'cat_2')
          throw new HttpError('offline', 'Lost')
      })
      const sent = await r.f.engine.attach('cnv_1', [
        clip(0, jpeg(480, 270)),
        clip(1, jpeg(480, 270)),
        { ...clip(2), contentType: 'application/pdf' }
      ])
      expect(sent!.attachments).has.length(3)
      const named = postersOf(sent).filter(poster => poster != null)
      expect(r.posts[0].posterAttachmentIds ?? []).deep.equals(
        named.map(({ id }) => id)
      )
      expect(named.length).at.most(1)
      r.f.engine.stop()
    })

    it('are waited for no longer than the grace after the last file', async function () {
      this.timeout(POSTER_GRACE_MS * 3)
      const r = await room()
      let release = (): void => {}
      const stuck = new Promise<void>(resolve => {
        release = resolve
      })
      const small = blobLength(400)
      r.onPart(async upload => {
        if (upload.size === small) await stuck
      })
      const began = Date.now()
      const sent = await r.f.engine.attach('cnv_1', [
        clip(0, jpeg(480, 270)),
        clip(1)
      ])
      expect(Date.now() - began).within(
        POSTER_GRACE_MS - 50,
        POSTER_GRACE_MS + 1500
      )
      expect(postersOf(sent)).deep.equals([undefined, undefined])
      expect(r.posts[0]).not.has.property('posterAttachmentIds')
      release()
      r.f.engine.stop()
    })

    it('are none of a photo, nor what no device would draw', async () => {
      const r = await room()
      const poster = {
        bytes: jpeg(480, 270),
        contentType: 'image/jpeg',
        width: 480,
        height: 270
      }
      const sent = await r.f.engine.attach('cnv_1', [
        { ...clip(0), contentType: 'image/png', poster },
        { ...clip(1), poster: { ...poster, width: 479 } },
        {
          ...clip(2),
          poster: { ...poster, bytes: jpeg(480, 270, MAX_POSTER_BYTES + 1) }
        }
      ])
      expect(postersOf(sent)).deep.equals([undefined, undefined, undefined])
      expect(r.uploads.size).equals(3)
      r.f.engine.stop()
    })

    it('stop with a file that fails', async () => {
      const r = await room()
      r.onPart(async upload => {
        if (upload.size === blobLength(5000)) throw new HttpError('offline', '')
        await flush(3)
      })
      expect(
        await failed(
          r.f.engine.attach(
            'cnv_1',
            [0, 1, 2, 3, 4].map(at => clip(at, jpeg(480, 270)))
          )
        )
      ).instanceOf(HttpError)
      expect(r.uploads.size, 'the first file and its poster').equals(2)
      expect(r.posts).deep.equals([])
      r.f.engine.stop()
    })
  })

  describe('opened', () => {
    async function opened(): Promise<{
      f: HeldChat
      poster: (bytes?: Uint8Array, more?: Partial<PosterRef>) => PosterRef
      looks: string[]
    }> {
      const f = heldChat()
      await f.engine.refresh()
      await f.engine.open('cnv_1')
      const looks: string[] = []
      const look = f.client.chatAttachment.bind(f.client)
      f.client.chatAttachment = async id => {
        looks.push(id)
        return await look(id)
      }
      return {
        f,
        looks,
        poster: (bytes = jpeg(480, 270), more = {}) => {
          const file = f.file(bytes, 'image/jpeg', { width: 480, height: 270 })
          blobs.set(file.id, f.bytesOf(file))
          const { fileName: _, ...ref } = file
          return { ...ref, width: 480, height: 270, ...more }
        }
      }
    }

    it('are what they are said to be, or not opened at all', async () => {
      const r = await opened()
      const good = r.poster()
      const wrong: PosterRef[] = [
        { ...good, digest: good.key },
        { ...good, size: good.size + 1 },
        { ...good, width: 479 },
        r.poster(new Uint8Array(400).fill(7))
      ]
      for (const ref of wrong)
        expect(await failed(r.f.engine.openPoster(ref))).includes({
          code: 'attachment'
        })
      r.looks.length = 0
      for (const ref of [
        { ...good, contentType: 'image/png' },
        { ...good, size: MAX_POSTER_BYTES + 1 },
        { ...good, height: 481 }
      ])
        expect(await failed(r.f.engine.openPoster(ref))).includes({
          code: 'attachment'
        })
      expect(r.looks, 'one no device may load is not asked for').deep.equals([])
      expect(await r.f.engine.openPoster(good)).deep.equals(jpeg(480, 270))
      r.f.engine.stop()
    })

    it('are asked for once each, with the previews beside them, however often they are shown', async () => {
      const r = await opened()
      const posters = Array.from({ length: 40 }, () => r.poster())
      const previews = Array.from({ length: 10 }, () => {
        const ref = r.f.file(jpeg(320, 180), 'image/jpeg', {
          width: 320,
          height: 180
        })
        blobs.set(ref.id, r.f.bytesOf(ref))
        return ref
      })
      let running = 0
      let most = 0
      const serve = globalThis.fetch
      globalThis.fetch = async (url, init) => {
        const poster = posters.some(({ id }) => (url as string).endsWith(id))
        if (poster) most = Math.max(most, ++running)
        await flush(2)
        if (poster) running -= 1
        return await serve(url, init)
      }
      for (let pass = 0; pass < 2; pass += 1)
        await Promise.all([
          ...posters.map(async ref => await r.f.engine.openPoster(ref)),
          // Another tile of the same video.
          r.f.engine.openPoster(posters[0]),
          ...previews.map(
            async ref => await r.f.engine.openPreviewThumbnail(ref)
          )
        ])
      expect(r.looks).has.length(50)
      expect(asked).has.length(50)
      expect(most).equals(4)
      r.f.engine.stop()
    })

    it('keep the last 128', async () => {
      const r = await opened()
      const posters = Array.from({ length: 129 }, () => r.poster())
      for (const ref of posters) await r.f.engine.openPoster(ref)
      expect(r.looks).has.length(129)
      await r.f.engine.openPoster(posters[128])
      expect(r.looks).has.length(129)
      await r.f.engine.openPoster(posters[0])
      expect(r.looks).has.length(130)
      r.f.engine.stop()
    })

    it('are not asked for any more once their tile has gone', async () => {
      const r = await opened()
      const posters = Array.from({ length: 5 }, () => r.poster())
      const gone = new AbortController()
      let release = (): void => {}
      const stuck = new Promise<void>(resolve => {
        release = resolve
      })
      const serve = globalThis.fetch
      const signals: Array<AbortSignal | null | undefined> = []
      globalThis.fetch = async (url, init) => {
        signals.push(init?.signal)
        await stuck
        return await serve(url, init)
      }
      const loads = posters.map(
        async ref => await failed(r.f.engine.openPoster(ref, gone.signal))
      )
      await new Promise(resolve => setTimeout(resolve, STANDS_MS + 50))
      await flush(6)
      expect(signals).has.length(4)
      gone.abort()
      for (const load of loads)
        expect(await load).includes({ code: 'attachment' })
      expect(signals.every(signal => signal?.aborted === true)).equals(true)
      release()
      await flush(6)
      expect(r.looks, 'the fifth never started').has.length(4)
      r.f.engine.stop()
    })

    it('are not asked for at all by a tile that leaves at once', async () => {
      const r = await opened()
      const gone = new AbortController()
      const preview = r.f.file(jpeg(320, 180), 'image/jpeg', {
        width: 320,
        height: 180
      })
      const loads = [
        failed(r.f.engine.openPoster(r.poster(), gone.signal)),
        failed(r.f.engine.openPreviewThumbnail(preview, gone.signal))
      ]
      await new Promise(resolve => setTimeout(resolve, STANDS_MS / 3))
      gone.abort()
      for (const load of loads)
        expect(await load).includes({ code: 'attachment' })
      await new Promise(resolve => setTimeout(resolve, STANDS_MS))
      expect(r.looks).deep.equals([])
      expect(
        await failed(r.f.engine.openPoster(r.poster(), AbortSignal.abort()))
      ).includes({ code: 'attachment' })
      // One that stays is asked for, and then kept.
      const ref = r.poster()
      const { signal } = new AbortController()
      expect(await r.f.engine.openPoster(ref, signal)).deep.equals(
        jpeg(480, 270)
      )
      await r.f.engine.openPoster(ref, signal)
      expect(r.looks).deep.equals([ref.id])
      r.f.engine.stop()
    })

    for (const how of ['unchanged', 'changed', 'stopped'] as const)
      it(`are handed over only once the block list has settled: ${how}`, async () => {
        const r = await opened()
        const kept = r.poster()
        await r.f.engine.openPoster(kept)
        const list = r.f.hold('blocks')
        if (how === 'changed') r.f.blockElsewhere(CASEY)
        r.f.blocksHint()
        await list.asked
        let answered = 0
        const loads = [kept, r.poster()].map(async ref => {
          const load = r.f.engine.openPoster(ref).finally(() => {
            answered += 1
          })
          return await (how === 'unchanged' ? load : failed(load))
        })
        await flush(20)
        expect(answered).equals(0)
        if (how === 'stopped') r.f.engine.stop()
        list.release()
        for (const load of loads) {
          const got = await load
          if (how === 'unchanged') expect(got).deep.equals(jpeg(480, 270))
          else expect(got).instanceOf(Error)
        }
        await r.f.engine.idle()
        if (how === 'changed') {
          r.looks.length = 0
          await r.f.engine.openPoster(kept)
          expect(r.looks, 'nothing of the older list is kept').has.length(1)
        }
        r.f.engine.stop()
      })
  })
})
