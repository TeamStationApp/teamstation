import Module from 'node:module'

import { expect } from 'chai'
import { after, before, beforeEach, describe, it } from 'mocha'

import type * as Files from './chatFiles.native'
import type { MediaShare, PhotoWork } from './chatPhotos'
import type * as Photos from './chatPhotos.native'

const MIB = 1024 * 1024
const DAY = 24 * 60 * 60 * 1000

/**
 * The phones' twins, loaded as a phone loads them, over a disk that is a map
 * of paths, and a share module that says what it was asked.
 */
describe('photos and videos handed to a phone’s share sheet', function () {
  const disk = new Map<string, { bytes: string; at: number }>()
  let log: string[] = []
  let fails: string | undefined
  const under = (folder: string): string[] =>
    [...disk.keys()].filter(path => path.startsWith(folder + '/'))
  const bridge = {
    share: async (...given: unknown[]) => {
      log.push('share ' + given.join(' '))
      if (fails === 'share') throw new Error('declined')
    },
    shareClosed: async () => {
      log.push('closed')
    },
    allowCopy: (allowed: boolean) => {
      log.push(`allowCopy ${String(allowed)}`)
    },
    requestSave: async () => {
      log.push('asks')
      return fails !== 'refused'
    },
    savePhotos: async (photos: object[]) => {
      log.push('save ' + JSON.stringify(photos))
      if (fails === 'save') throw new Error('no room')
    }
  }
  let present: typeof bridge | null = bridge
  const forbidden = (name: string) => async () => {
    log.push('FORBIDDEN ' + name)
    return ''
  }
  const stand: Record<string, unknown> = {
    'react-native': {
      Platform: { OS: 'ios' },
      PermissionsAndroid: {},
      TurboModuleRegistry: {
        get: (name: string) => (name === 'TSChatPhotos' ? present : null)
      }
    },
    'react-native-image-picker': {},
    '@react-native-documents/picker': {},
    'react-native-quick-base64': {},
    'react-native-blob-util': {
      __esModule: true,
      default: {
        fs: {
          dirs: { CacheDir: '/cache' },
          mkdir: async () => true,
          cp: async (from: string, to: string) => {
            const file = disk.get(from)
            if (file != null) disk.set(to, { ...file, at: Date.now() })
            log.push(`cp ${from} ${to.split('/').at(-1)}`)
            if (fails === 'cp') throw new Error('no room')
            return true
          },
          readFile: forbidden('readFile'),
          writeFile: forbidden('writeFile'),
          ls: async (folder: string) => {
            const names = under(folder).map(
              path => path.slice(folder.length + 1).split('/')[0]
            )
            if (names.length === 0) throw new Error('no folder')
            return [...new Set(names)]
          },
          stat: async (path: string) => ({
            lastModified: disk.get(path)?.at ?? 0
          }),
          unlink: async (path: string) => {
            for (const file of [path, ...under(path)]) disk.delete(file)
          }
        }
      }
    }
  }
  const loader = Module as unknown as {
    _load: (request: string, ...rest: unknown[]) => unknown
  }
  const load = loader._load
  const paths = [
    './chatPhotos.native',
    './chatFiles.native',
    './chatShareCopies',
    './NativeChatPhotos',
    './NativeChatVideoPoster'
  ].map(path => require.resolve(path))
  const held = new Map<string, NodeJS.Module | undefined>()
  const fresh = (): { photos: typeof Photos; files: typeof Files } => {
    for (const path of paths) Reflect.deleteProperty(require.cache, path)
    return {
      photos: require('./chatPhotos.native') as typeof Photos,
      files: require('./chatFiles.native') as typeof Files
    }
  }
  before(function () {
    for (const path of paths) held.set(path, require.cache[path])
    loader._load = (request, ...rest) =>
      stand[request] ?? load(request, ...rest)
  })
  after(function () {
    loader._load = load
    for (const [path, module] of held)
      if (module == null) Reflect.deleteProperty(require.cache, path)
      else require.cache[path] = module
  })
  let photos: typeof Photos
  let files: typeof Files
  beforeEach(function () {
    disk.clear()
    log = []
    fails = undefined
    present = bridge
    ;({ photos, files } = fresh())
  })

  const media = (
    fileName: string,
    contentType: string,
    over: Partial<MediaShare> = {},
    size = 10
  ): MediaShare => {
    disk.set('/cache/chat-open/a b.x', { bytes: fileName, at: Date.now() })
    return {
      attachment: { fileName, contentType, size },
      uri: 'file:///cache/chat-open/a%20b.x',
      anchor: { x: 1, y: 2, width: 48, height: 49 },
      may: () => {
        log.push('may')
        return true
      },
      onOpens: () => {
        log.push('opens')
      },
      ...over
    }
  }
  const copies = (): string[] =>
    under('/cache/chat-share').filter(path => !path.includes('/clip/'))

  for (const [name, type, given] of [
    ['one.jpg', 'image/jpeg', 'one.jpg'],
    ['two.heic', 'image/heic', 'two.heic'],
    ['clip.mp4', 'video/mp4', 'clip.mp4'],
    ['clip.MOV', 'video/quicktime', 'clip.MOV'],
    ['clip.bin', 'video/mp4', 'clip.bin.mp4']
  ])
    it(`hands over the very file, by its name and type (${name})`, async function () {
      // The start's own sweep comes before anything is opened.
      await files.sweepOpened()
      expect(await photos.shareMedia(media(name, type))).equals(true)
      const [copy] = copies()
      expect(copy).matches(/^\/cache\/chat-share\/\d+\//)
      expect(copy.endsWith('/' + given)).equals(true)
      expect(disk.get(copy)!.bytes).equals(name)
      // Asked last of all, with nothing slow after it; and copied on the disk
      // alone, whatever the file's size.
      expect(log).deep.equals([
        `cp /cache/chat-open/a b.x ${given}`,
        'may',
        'opens',
        'allowCopy true',
        `share ${copy} ${type} 1 2 48 49`
      ])
    })

  it('opens nothing for one that may no longer be handed over, and keeps no copy', async function () {
    expect(
      await photos.shareMedia(
        media('a.jpg', 'image/jpeg', { may: () => false })
      )
    ).equals(false)
    expect(log).deep.equals(['cp /cache/chat-open/a b.x a.jpg'])
    expect(copies()).deep.equals([])
  })

  it('keeps no copy of one that failed, and says so', async function () {
    for (const what of ['cp', 'share']) {
      fails = what
      let failed = false
      await photos.shareMedia(media('a.jpg', 'image/jpeg')).catch(() => {
        failed = true
      })
      expect(failed, what).equals(true)
      expect(copies(), what).deep.equals([])
    }
    present = null
    ;({ photos } = fresh())
    let failed = false
    await photos.shareMedia(media('a.jpg', 'image/jpeg')).catch(() => {
      failed = true
    })
    expect(failed, 'a build without the module').equals(true)
    await photos.shareClosed()
    photos.allowCopy(true)
  })

  it('keeps the last three copies, or as many as 120 MiB hold, and always the newest', async function () {
    const names = (): string[] => copies().map(path => path.split('/').at(-1)!)
    for (const name of ['1.jpg', '2.jpg', '3.jpg', '4.jpg'])
      await photos.shareMedia(media(name, 'image/jpeg'))
    expect(names()).deep.equals(['2.jpg', '3.jpg', '4.jpg'])
    disk.set('/cache/chat-share/clip/kept.mp4', { bytes: 'k', at: Date.now() })
    for (const name of ['5.mp4', '6.mp4'])
      await photos.shareMedia(media(name, 'video/mp4', {}, 100 * MIB))
    expect(names()).deep.equals(['6.mp4'])
    expect(disk.has('/cache/chat-share/clip/kept.mp4')).equals(true)
  })

  it('tells of the sheet’s end, and of whether the app’s Copy may copy', async function () {
    await photos.shareClosed()
    photos.allowCopy(false)
    expect(log).deep.equals(['closed', 'allowCopy false'])
    expect(photos.canShareMedia).equals(true)
  })

  it('leaves nothing opened or shared after signing out', async function () {
    await photos.shareMedia(media('a.jpg', 'image/jpeg'))
    disk.set('/cache/chat-share/clip/a.jpg', { bytes: 'a', at: Date.now() })
    disk.set('/cache/chat-share/clip/b.mp4', { bytes: 'b', at: Date.now() })
    disk.set('/cache/other.txt', { bytes: 'o', at: 0 })
    await files.releaseAllUris()
    expect([...disk.keys()]).deep.equals(['/cache/other.txt'])
  })

  it('deletes at a start what a killed app left, but for a copy on the clipboard less than a day old', async function () {
    const now = Date.now()
    const left = {
      '/cache/chat-open/x.jpg': now,
      '/cache/chat-share/17/y.jpg': now,
      '/cache/chat-poster-1A.jpg': now,
      '/cache/chat-share/clip/new.jpg': now - DAY + 60000,
      '/cache/chat-share/clip/old.mp4': now - DAY - 60000,
      '/cache/plan-documents/1/plan.pdf': 0
    }
    for (const [path, at] of Object.entries(left))
      disk.set(path, { bytes: path, at })
    await files.sweepOpened()
    expect([...disk.keys()]).deep.equals([
      '/cache/chat-share/clip/new.jpg',
      '/cache/plan-documents/1/plan.pdf'
    ])
    // Once: what is opened from then on is this session's.
    disk.set('/cache/chat-open/z.jpg', { bytes: 'z', at: now })
    await files.sweepOpened()
    expect(disk.has('/cache/chat-open/z.jpg')).equals(true)
  })

  const work = (over: Partial<PhotoWork> = {}): PhotoWork => ({
    photos: [
      ['IMG 1.jpg', 'image/jpeg'],
      ['IMG_2', 'image/heic']
    ].map(([fileName, contentType]) => ({
      ...{ id: fileName, key: '', digest: '', size: 1 },
      fileName,
      contentType
    })),
    open: async () => {
      log.push('open')
      return ['file:///cache/chat-open/1%20a.jpg', 'file:///cache/chat-open/2']
    },
    may: () => {
      log.push('may')
      return true
    },
    ...over
  })
  const SAVED = JSON.stringify([
    {
      path: '/cache/chat-open/1 a.jpg',
      name: 'IMG 1.jpg',
      contentType: 'image/jpeg'
    },
    {
      path: '/cache/chat-open/2',
      name: 'IMG_2.heic',
      contentType: 'image/heic'
    }
  ])

  it('adds the very files to the library together, once the person allows it', async function () {
    expect(photos.photoActions()).deep.equals(['savePhotos'])
    expect(await photos.savePhotos(work())).equals('done')
    // Asked last of all, with nothing slow between it and the library.
    expect(log).deep.equals(['asks', 'open', 'may', `save ${SAVED}`])
  })

  it('opens and adds nothing where the person refuses', async function () {
    fails = 'refused'
    expect(await photos.savePhotos(work())).equals('refused')
    expect(log).deep.equals(['asks'])
  })

  it('adds nothing that may no longer be handed over, or that failed', async function () {
    expect(await photos.savePhotos(work({ may: () => false }))).equals(
      'stopped'
    )
    expect(log).deep.equals(['asks', 'open'])
    const failing = async (run: () => Promise<unknown>): Promise<void> => {
      let failed = false
      await run().catch(() => {
        failed = true
      })
      expect(failed).equals(true)
    }
    fails = 'save'
    await failing(async () => await photos.savePhotos(work()))
    fails = undefined
    log = []
    await failing(
      async () =>
        await photos.savePhotos(
          work({
            open: async () => {
              throw new Error('gone')
            }
          })
        )
    )
    expect(log).deep.equals(['asks'])
    await failing(async () => await photos.downloadPhotos(work()))
    await failing(async () => await photos.copyPhoto(work()))
    present = null
    ;({ photos } = fresh())
    await failing(async () => await photos.savePhotos(work()))
  })
})
