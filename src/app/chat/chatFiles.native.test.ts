import assert from 'node:assert/strict'
import Module from 'node:module'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import type * as NativeFiles from './chatFiles.native'

/**
 * U13: the phones' attachment twin, on stand-ins for the native modules it
 * uses (`react-native-image-picker`, `@react-native-documents/picker`,
 * `react-native-blob-util`, `react-native-quick-base64` and React Native's
 * `Platform`), put where Node would load each package from. The bytes come
 * back through the blob-util stand-in's files, as base64.
 */

const files = new Map<string, string>()
const sizes = new Map<string, number>()
const log: string[] = []
let library: Record<string, unknown> = {}
let documents: unknown = []
let camera: Record<string, unknown> = {}
let permission = 'granted'
let os = 'ios'
/** What the phone answers when it is asked for a video's poster. */
let make: (uri: string) => Promise<unknown> = async () => {
  throw new Error('No frame')
}

const standIns: Record<string, unknown> = {
  'react-native': {
    TurboModuleRegistry: {
      get: () => ({
        make: async (uri: string) => {
          log.push(`poster ${uri}`)
          return await make(uri)
        }
      })
    },
    PermissionsAndroid: {
      PERMISSIONS: { CAMERA: 'camera' },
      RESULTS: { GRANTED: 'granted' },
      request: async (name: string) => {
        log.push('permission ' + name)
        return permission
      }
    },
    Platform: {
      get OS() {
        return os
      }
    }
  },
  'react-native-image-picker': {
    launchCamera: async (options: Record<string, unknown>) => {
      log.push('camera ' + JSON.stringify(options))
      return camera
    },
    launchImageLibrary: async (options: Record<string, unknown>) => {
      log.push(`library ${JSON.stringify(options)}`)
      return library
    }
  },
  '@react-native-documents/picker': {
    pick: async (options: Record<string, unknown>) => {
      log.push(`pick ${JSON.stringify(options)}`)
      if (documents instanceof Error) throw documents
      return documents
    },
    keepLocalCopy: async (options: {
      files: Array<{ uri: string; fileName: string }>
    }) => {
      const [file] = options.files
      log.push(`copy ${file.uri} ${file.fileName}`)
      if (file.uri.includes('unreadable')) {
        return [{ status: 'error', sourceUri: file.uri, copyError: 'denied' }]
      }
      const local = `file:///cache/${file.fileName}`
      files.set(`/cache/${file.fileName}`, files.get(file.uri) ?? '')
      return [{ status: 'success', sourceUri: file.uri, localUri: local }]
    }
  },
  'react-native-blob-util': {
    __esModule: true,
    default: {
      fs: {
        dirs: { CacheDir: '/cache' },
        ls: async () => [],
        stat: async (path: string) => ({
          size:
            sizes.get(path) ??
            Buffer.from(files.get(path) ?? '', 'base64').length
        }),
        readFile: async (path: string, encoding: string) => {
          log.push(`read ${path} ${encoding}`)
          const found = files.get(path)
          if (found == null) throw new Error(`no ${path}`)
          return found
        },
        writeFile: async (path: string, data: string, encoding: string) => {
          log.push(
            `write ${path.replace(/chat-\d+-\d+-/, 'chat-N-')} ${encoding}`
          )
          files.set(path, data)
        },
        unlink: async (path: string) => {
          log.push(`unlink ${path.replace(/chat-\d+-\d+-/, 'chat-N-')}`)
          if (!files.delete(path)) throw new Error('missing')
        }
      },
      ios: {
        presentOptionsMenu: (path: string) => {
          log.push(`share ${path.replace(/chat-\d+-\d+-/, 'chat-N-')}`)
        }
      },
      android: {
        actionViewIntent: async (path: string, type: string) => {
          log.push(`view ${path.replace(/chat-\d+-\d+-/, 'chat-N-')} ${type}`)
          return true
        }
      }
    }
  },
  'react-native-quick-base64': {
    toByteArray: (text: string) => new Uint8Array(Buffer.from(text, 'base64')),
    fromByteArray: (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
  }
}

const b64 = (bytes: number[]): string => Buffer.from(bytes).toString('base64')

describe('attachments on a phone', function () {
  let twin: typeof NativeFiles
  const held = new Map<string, NodeJS.Module | undefined>()

  before(async function () {
    for (const [name, exports] of Object.entries(standIns)) {
      const path = require.resolve(name)
      held.set(path, require.cache[path])
      const stand = new Module(path)
      stand.filename = path
      stand.loaded = true
      stand.exports = exports
      require.cache[path] = stand
    }
    twin = await import('./chatFiles.native')
  })

  after(function () {
    for (const [path, module] of held) {
      if (module == null) Reflect.deleteProperty(require.cache, path)
      else require.cache[path] = module
    }
  })

  it('offers Photos, Camera and File', function () {
    expect(twin.PICK_SOURCES).deep.equals(['photos', 'camera', 'files'])
  })

  it('reads a private still from the camera on iOS and asks Android for camera access', async function () {
    const previous = os
    try {
      files.set('/tmp/snapshot.jpg', b64([3, 6, 9]))
      camera = {
        assets: [
          {
            uri: 'file:///tmp/snapshot.jpg',
            fileName: 'snapshot.jpg',
            type: 'image/jpeg',
            width: 8,
            height: 6
          }
        ]
      }
      for (const platform of ['ios', 'android']) {
        os = platform
        log.length = 0
        const [photo] = await twin.pickFiles('camera')
        expect(photo).deep.equals({
          bytes: new Uint8Array([3, 6, 9]),
          contentType: 'image/jpeg',
          fileName: 'snapshot.jpg',
          width: 8,
          height: 6
        })
        expect(log.includes('permission camera')).equals(platform === 'android')
        expect(log).includes(
          'camera {"mediaType":"photo","saveToPhotos":false}'
        )
      }
      os = 'android'
      for (const denied of ['denied', 'never_ask_again']) {
        permission = denied
        log.length = 0
        let failure: unknown
        try {
          await twin.pickFiles('camera')
        } catch (error) {
          failure = error
        }
        expect(String(failure)).contains('Allow camera access')
        expect(log).deep.equals(['permission camera'])
      }
      permission = 'granted'
      for (const [errorCode, reason] of [
        ['permission', 'Allow camera access'],
        ['camera_unavailable', 'camera is unavailable']
      ]) {
        camera = { errorCode }
        let failure: unknown
        try {
          await twin.pickFiles('camera')
        } catch (error) {
          failure = error
        }
        expect(String(failure)).contains(reason)
      }
      camera = { didCancel: true }
      expect(await twin.pickFiles('camera')).deep.equals([])
      files.set('/tmp/empty-capture.jpg', '')
      for (const result of [
        {},
        { assets: [] },
        { assets: [{}] },
        { assets: [{ uri: '' }] },
        { assets: [{ uri: 'file:///tmp/empty-capture.jpg' }] }
      ]) {
        camera = result
        await assert.rejects(
          twin.pickFiles('camera'),
          /attachment could not be opened/
        )
      }
    } finally {
      os = previous
      permission = 'granted'
      camera = {}
    }
  })

  it('takes a picked video’s poster from the phone, and deletes its file', async () => {
    files.set('/tmp/clip.mov', b64([4]))
    files.set('/cache/chat-poster.jpg', b64([7, 7]))
    const video = {
      uri: 'file:///tmp/clip.mov',
      type: 'video/quicktime',
      fileName: 'IMG_1.mov',
      width: 1080,
      height: 1920
    }
    library = { assets: [video] }
    make = async () => ({
      uri: 'file:///cache/chat-poster.jpg',
      width: 270,
      height: 480
    })
    try {
      log.length = 0
      const [picked] = await twin.pickFiles('photos')
      expect(picked).deep.includes({ width: 1080, height: 1920 })
      expect(picked.poster).deep.equals({
        bytes: new Uint8Array([7, 7]),
        contentType: 'image/jpeg',
        width: 270,
        height: 480
      })
      expect(log).includes('poster file:///tmp/clip.mov')
      expect(log).includes('unlink /cache/chat-poster.jpg')

      // A video picked as a file has one too, and a photo asks for none.
      documents = [
        {
          uri: 'file:///tmp/clip.mov',
          name: 'game.mov',
          type: 'video/quicktime'
        }
      ]
      files.set('file:///tmp/clip.mov', b64([4]))
      files.set('/cache/chat-poster.jpg', b64([7, 7]))
      const [file] = await twin.pickFiles('files')
      expect(file.poster).includes({ width: 270 })
      log.length = 0
      library = { assets: [{ ...video, type: 'image/jpeg' }] }
      expect((await twin.pickFiles('photos'))[0]).not.has.property('poster')
      expect(log.some(line => line.startsWith('poster'))).equals(false)

      library = { assets: [video] }
      make = async () => {
        throw new Error('No frame')
      }
      const [without] = await twin.pickFiles('photos')
      expect(without).not.has.property('poster')
      expect(without.bytes).deep.equals(new Uint8Array([4]))
    } finally {
      documents = []
      library = {}
    }
  })

  it('waits for a poster no longer than its time or the person, and deletes one that comes late', async function () {
    this.timeout(twin.POSTER_WAIT_MS * 3)
    files.set('/tmp/clip.mov', b64([4]))
    library = {
      assets: [
        {
          uri: 'file:///tmp/clip.mov',
          type: 'video/quicktime',
          fileName: 'IMG_1.mov'
        }
      ]
    }
    try {
      for (const cancels of [true, false]) {
        let answer = (_: unknown): void => {}
        make = async () =>
          await new Promise(resolve => {
            answer = resolve
          })
        const stop = new AbortController()
        const picking = twin.pickFiles('photos', 10, stop.signal)
        await new Promise(resolve => setTimeout(resolve, 20))
        if (cancels) stop.abort()
        const began = Date.now()
        expect((await picking)[0]).not.has.property('poster')
        if (cancels) expect(Date.now() - began).lessThan(500)
        files.set('/cache/late.jpg', b64([7]))
        log.length = 0
        answer({ uri: 'file:///cache/late.jpg', width: 1, height: 1 })
        await new Promise(resolve => setTimeout(resolve, 20))
        expect(log).deep.equals(['unlink /cache/late.jpg'])
      }
    } finally {
      library = {}
    }
  })

  it('names what the picker made a name up for by what it is', async () => {
    const id = '0B8F3E52-97C1-4A53-8E0D-2C1F9A7B6D4E'
    for (const [fileName, type, name] of [
      [`${id}.jpg`, 'image/jpg', 'Photo.jpg'],
      [`${id.toLowerCase()}.heic`, 'image/heic', 'Photo.heic'],
      [`${id}.mov`, 'video/quicktime', 'Video.mov'],
      [id, 'image/jpg', 'Photo'],
      // Android's: the number of its row in the library.
      ['334.mp4', 'video/mp4', 'Video.mp4'],
      ['1000000334.jpg', 'image/jpeg', 'Photo.jpg'],
      ['334', 'image/png', 'Photo'],
      ['20261224_101500.jpg', 'image/jpeg', '20261224_101500.jpg'],
      ['IMG_1234.mov', 'video/quicktime', 'IMG_1234.mov'],
      [`Team ${id}.jpg`, 'image/jpg', `Team ${id}.jpg`]
    ]) {
      files.set('/tmp/picked', b64([1]))
      library = { assets: [{ uri: 'file:///tmp/picked', type, fileName }] }
      const [picked] = await twin.pickFiles('photos')
      expect(picked.fileName).equals(name)
      expect(picked.contentType).equals(type)
    }
  })

  it('reads photos and videos from the library as bytes', async function () {
    log.length = 0
    files.set('/tmp/IMG 1.jpg', b64([1, 2, 3]))
    files.set('/tmp/clip.mov', b64([4]))
    library = {
      assets: [
        {
          uri: 'file:///tmp/IMG%201.jpg',
          type: 'image/jpeg',
          fileName: 'IMG 1.jpg',
          width: 4032,
          height: 3024
        },
        { uri: 'file:///tmp/clip.mov', duration: 12.5 },
        { fileName: 'no uri' }
      ]
    }
    const picked = await twin.pickFiles('photos')
    expect(picked).deep.equals([
      {
        bytes: new Uint8Array([1, 2, 3]),
        contentType: 'image/jpeg',
        fileName: 'IMG 1.jpg',
        width: 4032,
        height: 3024
      },
      {
        bytes: new Uint8Array([4]),
        contentType: 'application/octet-stream',
        fileName: 'Video',
        durationMs: 12500
      }
    ])
    expect(log[0]).equals('library {"mediaType":"mixed","selectionLimit":1}')
    expect(log).includes('read /tmp/IMG 1.jpg base64')

    log.length = 0
    expect(
      await twin.pickFiles('photos', 10, AbortSignal.abort()),
      'stopped, it reads nothing more'
    ).deep.equals([])
    expect(log.some(line => line.startsWith('read'))).equals(false)

    library = { didCancel: true }
    expect(await twin.pickFiles('photos')).deep.equals([])
    library = { assets: [], errorCode: 'permission' }
    let refused: unknown
    await twin.pickFiles('photos').catch((error: unknown) => {
      refused = error
    })
    expect(String(refused)).contains('permission')
    library = { assets: [], errorCode: 'others', errorMessage: 'broken' }
    refused = undefined
    await twin.pickFiles('photos').catch((error: unknown) => {
      refused = error
    })
    expect(String(refused)).contains('broken')
  })

  it('reads any file through a local copy, and lets the copy go', async function () {
    log.length = 0
    files.set('content://doc/1', b64([7, 8]))
    documents = [
      {
        uri: 'content://doc/1',
        name: 'Roster (1).pdf',
        type: 'application/pdf'
      }
    ]
    const picked = await twin.pickFiles('files')
    expect(picked).deep.equals([
      {
        bytes: new Uint8Array([7, 8]),
        contentType: 'application/pdf',
        fileName: 'Roster (1).pdf'
      }
    ])
    expect(log).deep.equals([
      'pick {"allowMultiSelection":false}',
      'copy content://doc/1 Roster_1_.pdf',
      'read /cache/Roster_1_.pdf base64',
      'unlink /cache/Roster_1_.pdf'
    ])
    // A document's name is its own, a number or not.
    files.set('content://doc/2', b64([9]))
    documents = [{ uri: 'content://doc/2', name: '334.mp4', type: 'video/mp4' }]
    expect((await twin.pickFiles('files'))[0].fileName).equals('334.mp4')
    documents = [{ uri: 'content://doc/unreadable', name: null, type: null }]
    let refused: unknown
    await twin.pickFiles('files').catch((error: unknown) => {
      refused = error
    })
    expect(String(refused)).contains('denied')
    documents = Object.assign(new Error('cancelled'), {
      code: 'OPERATION_CANCELED'
    })
    expect(await twin.pickFiles('files')).deep.equals([])
    documents = new Error('broken picker')
    refused = undefined
    await twin.pickFiles('files').catch((error: unknown) => {
      refused = error
    })
    expect(String(refused)).contains('broken picker')
  })

  it('rejects excess native selections and known large files before copies or byte reads', async function () {
    const refused = async (
      source: 'photos' | 'files',
      remaining = 10
    ): Promise<void> => {
      log.length = 0
      let error: unknown
      await twin.pickFiles(source, remaining).catch((caught: unknown) => {
        error = caught
      })
      expect(error).instanceOf(Error)
      expect(
        log.some(line => line.startsWith('read ') || line.startsWith('copy '))
      ).equals(false)
    }
    library = {
      assets: [
        {
          uri: 'file:///tmp/large.png',
          fileName: 'large.png',
          fileSize: 104857601
        }
      ]
    }
    await refused('photos')
    documents = [{ uri: 'content://large', name: 'large.pdf', size: 104857601 }]
    await refused('files')
    documents = Array.from({ length: 11 }, (_value, index) => ({
      uri: `content://file/${index}`,
      name: 'notes.txt',
      size: 1
    }))
    await refused('files')
    library = {
      assets: [
        { uri: 'file:///tmp/notes.txt', fileName: 'notes.txt', fileSize: 1 }
      ]
    }
    await refused('photos', 0)
  })

  it('checks native filesystem metadata before reading unknown-size content and cleans rejected local copies', async function () {
    for (const size of [Number.NaN, -1, 104857601]) {
      log.length = 0
      sizes.set('/tmp/unknown.txt', size)
      library = {
        assets: [{ uri: 'file:///tmp/unknown.txt', fileName: 'unknown.txt' }]
      }
      let error: unknown
      await twin.pickFiles('photos').catch((caught: unknown) => {
        error = caught
      })
      expect(error).instanceOf(Error)
      expect(log.some(line => line.startsWith('read '))).equals(false)
    }
    sizes.clear()
    sizes.set('/cache/unknown.txt', 104857601)
    documents = [{ uri: 'content://unknown', name: 'unknown.txt', size: null }]
    log.length = 0
    let error: unknown
    await twin.pickFiles('files').catch((caught: unknown) => {
      error = caught
    })
    expect(String(error)).contains('too large')
    expect(log).includes('unlink /cache/unknown.txt')
    expect(log.some(line => line.startsWith('read '))).equals(false)
    sizes.clear()
  })

  it('writes opened bytes to the cache, and deletes them when let go', async function () {
    // What an app that was killed left there goes first, once.
    await twin.sweepOpened()
    log.length = 0
    const uri = await twin.bytesUri(
      new Uint8Array([5, 6]),
      'video/mp4',
      'clip.mp4'
    )
    expect(uri).matches(/^file:\/\/\/cache\/chat-open\/chat-\d+-\d+-clip\.mp4$/)
    expect(files.get(uri.replace('file://', ''))).equals(b64([5, 6]))
    await twin.releaseUri(uri)
    expect(files.has(uri.replace('file://', ''))).equals(false)
    await twin.releaseUri(uri)
    await twin.releaseUri('blob:not-a-file')
    expect(log).deep.equals([
      'write /cache/chat-open/chat-N-clip.mp4 base64',
      'unlink /cache/chat-open/chat-N-clip.mp4',
      'unlink /cache/chat-open/chat-N-clip.mp4'
    ])
  })

  it('shares a saved file on iOS, and opens it on Android', async function () {
    log.length = 0
    os = 'ios'
    await twin.saveFile(new Uint8Array([1]), 'application/pdf', 'roster.pdf')
    os = 'android'
    await twin.saveFile(new Uint8Array([1]), 'application/pdf', 'roster.pdf')
    expect(log).deep.equals([
      'write /cache/chat-open/chat-N-roster.pdf base64',
      'share /cache/chat-open/chat-N-roster.pdf',
      'write /cache/chat-open/chat-N-roster.pdf base64',
      'view /cache/chat-open/chat-N-roster.pdf application/pdf'
    ])
  })

  it('offers no file that may not be handed over once it is written', async function () {
    for (const system of ['ios', 'android'] as const) {
      log.length = 0
      os = system
      const asked: string[] = []
      await twin.saveFile(
        new Uint8Array([1]),
        'application/pdf',
        'roster.pdf',
        () => {
          asked.push(...log)
          return false
        }
      )
      expect(asked, 'after the write').deep.equals([
        'write /cache/chat-open/chat-N-roster.pdf base64'
      ])
      expect(log).deep.equals([
        'write /cache/chat-open/chat-N-roster.pdf base64',
        'unlink /cache/chat-open/chat-N-roster.pdf'
      ])
    }
  })
})
