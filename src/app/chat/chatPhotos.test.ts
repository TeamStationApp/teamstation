import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { AttachmentRef } from '../../common/chatContent'
import {
  bytesUri,
  openedFile,
  releaseAllUris,
  releaseUri,
  saveFile
} from './chatFiles'
import {
  copyPhoto,
  DOWNLOAD_GAP_MS,
  downloadPhotos,
  photoActions,
  type PhotoWork,
  savePhotos
} from './chatPhotos'

const photo = (
  fileName: string,
  contentType = 'image/jpeg'
): AttachmentRef => ({
  id: fileName,
  key: '',
  digest: '',
  size: 3,
  contentType,
  fileName
})

/** The page's own, put back after each case. */
let restores: Array<() => void> = []
function put(target: object, key: string, value: unknown): void {
  const before = Object.getOwnPropertyDescriptor(target, key)
  Object.defineProperty(target, key, {
    configurable: true,
    writable: true,
    value
  })
  restores.push(() => {
    if (before == null) Reflect.deleteProperty(target, key)
    else Object.defineProperty(target, key, before)
  })
}

describe('photos handed to a browser', () => {
  /** What each address opens, for as long as it does. */
  const opens = new Map<string, Blob>()
  const clicks: Array<{ at: number; name: string; url: string }> = []
  let timers: Array<{ at: number; run: () => void }> = []
  let now = 0
  let made = 0
  /** Lets `ms` go by, running what was to run in it, in its order. */
  const pass = async (ms: number): Promise<void> => {
    const until = now + ms
    for (;;) {
      for (let i = 0; i < 20; i++) await Promise.resolve()
      timers.sort((a, b) => a.at - b.at)
      if (timers.length === 0 || timers[0].at > until) break
      const next = timers.shift()!
      now = next.at
      next.run()
    }
    now = until
  }
  beforeEach(() => {
    opens.clear()
    clicks.length = 0
    timers = []
    now = 0
    put(URL, 'createObjectURL', (file: Blob) => {
      const url = `blob:${++made}`
      opens.set(url, file)
      return url
    })
    put(URL, 'revokeObjectURL', (url: string) => opens.delete(url))
    put(globalThis, 'setTimeout', (run: () => void, ms = 0) => {
      timers.push({ at: now + ms, run })
      return timers.length
    })
    put(
      window.HTMLAnchorElement.prototype,
      'click',
      function (this: HTMLAnchorElement) {
        clicks.push({ at: now, name: this.download, url: this.href })
      }
    )
  })
  afterEach(() => {
    for (const restore of restores.reverse()) restore()
    restores = []
  })

  const work = async (
    files: Array<[AttachmentRef, Uint8Array]>,
    may: () => boolean = () => true
  ): Promise<{ work: PhotoWork; uris: string[] }> => {
    const uris = await Promise.all(
      files.map(
        async ([{ contentType, fileName }, bytes]) =>
          await bytesUri(bytes, contentType, fileName)
      )
    )
    return {
      uris,
      work: { photos: files.map(([ref]) => ref), open: async () => uris, may }
    }
  }

  it('downloads or copies beside a mouse, and downloads under a finger', async () => {
    put(globalThis, 'matchMedia', () => ({ matches: true }))
    expect(photoActions()).deep.equals(['copyPhoto', 'downloadPhotos'])
    put(globalThis, 'matchMedia', () => ({ matches: false }))
    expect(photoActions()).deep.equals(['downloadPhotos'])
    let failed = false
    await savePhotos((await work([])).work).catch(() => {
      failed = true
    })
    expect(failed, 'a browser has no library').equals(true)
  })

  it('downloads each by its name with its bytes, one after another', async () => {
    const given = await work([
      [photo('one.jpg'), new Uint8Array([1, 2])],
      [photo('IMG_2', 'image/png'), new Uint8Array([3])],
      [photo('three.gif', 'image/gif'), new Uint8Array([4, 5, 6])]
    ])
    const done = downloadPhotos(given.work)
    await pass(3 * DOWNLOAD_GAP_MS)
    expect(await done).equals('done')
    expect(clicks.map(({ at, name }) => [at, name])).deep.equals([
      [0, 'one.jpg'],
      [DOWNLOAD_GAP_MS, 'IMG_2.png'],
      [2 * DOWNLOAD_GAP_MS, 'three.gif']
    ])
    const bytes = await Promise.all(
      clicks.map(async ({ url }) => [
        ...new Uint8Array(await opens.get(url)!.arrayBuffer())
      ])
    )
    expect(bytes).deep.equals([[1, 2], [3], [4, 5, 6]])
    // None is the address of the opened file, which the store may let go.
    for (const { url } of clicks) expect(given.uris).not.includes(url)
  })

  it('leaves each address open for a minute, whatever is let go meanwhile', async () => {
    const given = await work(
      Array.from({ length: 10 }, (_, at) => [
        photo(`${at}.jpg`),
        new Uint8Array([at])
      ])
    )
    const done = downloadPhotos(given.work)
    await pass(9 * DOWNLOAD_GAP_MS)
    await done
    for (const uri of given.uris) await releaseUri(uri)
    await releaseAllUris()
    expect(clicks).has.length(10)
    const [first] = clicks
    await pass(first.at + 59000 - now)
    expect(clicks.every(({ url }) => opens.has(url))).equals(true)
    await pass(1000)
    expect(opens.has(first.url), 'the first, after its minute').equals(false)
    expect(opens.has(clicks[1].url)).equals(true)
    await pass(9 * DOWNLOAD_GAP_MS)
    expect(opens.size).equals(0)
  })

  it('stops between two of them, once they may not be handed over', async () => {
    let may = true
    const given = await work(
      [
        [photo('one.jpg'), new Uint8Array([1])],
        [photo('two.jpg'), new Uint8Array([2])],
        [photo('three.jpg'), new Uint8Array([3])]
      ],
      () => may
    )
    const done = downloadPhotos(given.work)
    await pass(DOWNLOAD_GAP_MS - 1)
    may = false
    await pass(5000)
    expect(await done).equals('stopped')
    expect(clicks.map(({ name }) => name)).deep.equals(['one.jpg'])
  })

  it('downloads none that has been let go', async () => {
    const given = await work([[photo('one.jpg'), new Uint8Array([1])]])
    await releaseAllUris()
    expect(() => openedFile(given.uris[0])).throws('No longer open')
    let failed = false
    await downloadPhotos(given.work).catch(() => {
      failed = true
    })
    expect(failed).equals(true)
    await saveFile(new Uint8Array([1]), 'application/pdf', 'plan.pdf')
    expect(clicks.map(({ name }) => name)).deep.equals(['plan.pdf'])
  })

  describe('one on the clipboard', () => {
    /** What was written: each promise the clipboard was given. */
    let written: Array<Record<string, Promise<Blob>>> = []
    let writes: () => Promise<void>
    let drawn: Array<[number, number]> = []
    let decodes: () => Promise<void>
    let encodes: () => Blob | null
    beforeEach(() => {
      written = []
      drawn = []
      decodes = async () => undefined
      encodes = () => new Blob(['png'], { type: 'image/png' })
      // As a browser does, it waits for what it was promised.
      writes = async () => {
        await written.at(-1)!['image/png']
      }
      put(
        globalThis,
        'ClipboardItem',
        class {
          constructor(readonly items: Record<string, Promise<Blob>>) {}
        }
      )
      put(navigator, 'clipboard', {
        write: async ([item]: Array<{
          items: Record<string, Promise<Blob>>
        }>) => {
          written.push(item.items)
          await writes()
        }
      })
      const image = window.HTMLImageElement.prototype
      put(image, 'decode', async () => {
        await decodes()
      })
      put(image, 'naturalWidth', 4000)
      put(image, 'naturalHeight', 3000)
      const canvas = window.HTMLCanvasElement.prototype
      put(canvas, 'getContext', () => ({ drawImage: () => undefined }))
      put(
        canvas,
        'toBlob',
        function (this: HTMLCanvasElement, tell: (blob: Blob | null) => void) {
          drawn.push([this.width, this.height])
          tell(encodes())
        }
      )
    })
    const failsWith = async (given: PhotoWork): Promise<void> => {
      let failed = false
      await copyPhoto(given).catch(() => {
        failed = true
      })
      expect(failed).equals(true)
    }

    it('asks for the clipboard inside the press, with a PNG promised', async () => {
      let open!: (uris: string[]) => void
      const given = await work([[photo('one.jpg'), new Uint8Array([1])]])
      const copied = copyPhoto({
        ...given.work,
        open: async () =>
          await new Promise(resolve => {
            open = resolve
          })
      })
      expect(written, 'before anything is there').has.length(1)
      expect(Object.keys(written[0])).deep.equals(['image/png'])
      open(given.uris)
      expect(await copied).equals('done')
      expect((await written[0]['image/png']).type).equals('image/png')
      expect(drawn, 'its full size').deep.equals([[4000, 3000]])
    })

    it('gives a PNG as it is', async () => {
      const given = await work([
        [photo('one.png', 'image/png'), new Uint8Array([7, 8])]
      ])
      await copyPhoto(given.work)
      const png = await written[0]['image/png']
      expect([...new Uint8Array(await png.arrayBuffer())]).deep.equals([7, 8])
      expect(drawn).deep.equals([])
    })

    it('fails where it cannot be drawn, copied or handed over', async () => {
      const jpeg = async (may?: () => boolean): Promise<PhotoWork> =>
        (await work([[photo('one.jpg'), new Uint8Array([1])]], may)).work
      decodes = async () => {
        throw new Error('no such picture')
      }
      await failsWith(await jpeg())
      decodes = async () => undefined
      encodes = () => null
      await failsWith(await jpeg())
      encodes = () => new Blob(['png'], { type: 'image/png' })
      await failsWith(await jpeg(() => false))
      writes = async () => {
        throw new Error('denied')
      }
      await failsWith(await jpeg())
      written = []
      put(globalThis, 'ClipboardItem', undefined)
      await failsWith(await jpeg())
      put(navigator, 'clipboard', undefined)
      await failsWith(await jpeg())
      expect(written).deep.equals([])
    })
  })
})
