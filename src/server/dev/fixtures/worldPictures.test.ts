import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'
import { PNG } from 'pngjs'

import type { SpaceSettings } from '../../media/spacesHls'
import { type SpaceKeeper, stackSpace, stackSpaceKeeper } from './stackSpace'
import {
  initialsPng,
  stackPictureKeeper,
  storeWorldPictures,
  type WorldPicture
} from './worldPictures'

/** The pixel at `x`, `y` of a PNG, as `[r, g, b]`. */
function pixel(png: PNG, x: number, y: number): number[] {
  const at = (y * png.width + x) * 4
  return [png.data[at], png.data[at + 1], png.data[at + 2]]
}

/** How many of the PNG's pixels are white. */
function whites(png: PNG): number {
  let count = 0
  for (let y = 0; y < png.height; y++)
    for (let x = 0; x < png.width; x++)
      if (pixel(png, x, y).every(value => value === 255)) count++
  return count
}

/** A keeper that records each key and the bytes put under it. */
function recorder(): { keep: SpaceKeeper; kept: Map<string, Buffer> } {
  const kept = new Map<string, Buffer>()
  return {
    kept,
    keep: async (key, body) => {
      kept.set(key, body)
    }
  }
}

const marker = ['#e628c8', '#1ed246'] as const

describe('initialsPng', function () {
  it('is a 192 px PNG of the colour with the initials in white', function () {
    const png = PNG.sync.read(initialsPng('kp', '#294c78'))
    expect([png.width, png.height]).deep.equals([192, 192])
    expect(pixel(png, 0, 0)).deep.equals([0x29, 0x4c, 0x78])
    expect(pixel(png, 191, 191)).deep.equals([0x29, 0x4c, 0x78])
    // Both letters are drawn, in the middle band and nowhere else.
    expect(whites(png)).greaterThan(500)
    expect(pixel(png, 96, 10)).deep.equals([0x29, 0x4c, 0x78])
  })

  it('splits two colours left and right, at the size asked', function () {
    const png = PNG.sync.read(initialsPng('', marker, 96))
    expect([png.width, png.height]).deep.equals([96, 96])
    expect(pixel(png, 2, 48)).deep.equals([0xe6, 0x28, 0xc8])
    expect(pixel(png, 93, 48)).deep.equals([0x1e, 0xd2, 0x46])
    expect(whites(png)).equals(0)
  })

  it('draws only the first two letters it has glyphs for', function () {
    const two = whites(PNG.sync.read(initialsPng('OW', '#000000', 96)))
    expect(whites(PNG.sync.read(initialsPng('é?OW!Z', '#000000', 96)))).equals(
      two
    )
    const one = whites(PNG.sync.read(initialsPng('I', '#000000', 96)))
    expect(one).greaterThan(0)
    expect(one).lessThan(two)
    expect(whites(PNG.sync.read(initialsPng('09', '#000000', 96)))).greaterThan(
      0
    )
  })

  it('refuses a colour that is not #rrggbb', function () {
    expect(() => initialsPng('A', 'red')).throws('not a #rrggbb colour: red')
    expect(() => initialsPng('A', ['#000000', '#12345'])).throws(
      'not a #rrggbb colour: #12345'
    )
  })
})

describe('storeWorldPictures', function () {
  const pictures: Record<string, WorldPicture> = {
    photo: { state: 'valid', initials: 'KP', colour: marker },
    broken: { state: 'broken', initials: 'TG', colour: '#2f6f9f' },
    none: { state: 'none', initials: 'OS', colour: '#2f6f9f' }
  }

  it('stores each valid picture at both sizes, names a broken one, and leaves none out', async function () {
    const { keep, kept } = recorder()
    const stored = await storeWorldPictures({
      keep,
      people: pictures,
      teams: { away: { state: 'valid', initials: 'OW', colour: '#294c78' } }
    })
    expect(stored.pictures).equals('stored')
    const photo = stored.people.photo!
    const broken = stored.people.broken!
    expect(photo).match(/^images\/user\/[0-9a-f]{32}$/)
    expect(broken).match(/^images\/user\/[0-9a-f]{32}$/)
    expect(broken).not.equals(photo)
    expect(stored.people.none).equals(null)
    expect(stored.teams.away).match(/^images\/team\/[0-9a-f]{32}$/)
    expect([...kept.keys()]).deep.equals([
      `${photo}-96.png`,
      `${photo}-192.png`,
      `${stored.teams.away}-96.png`,
      `${stored.teams.away}-192.png`
    ])
    // Nothing is under the broken picture's prefix.
    expect([...kept.keys()].some(key => key.startsWith(broken))).equals(false)
    const small = PNG.sync.read(kept.get(`${photo}-96.png`)!)
    expect([small.width, small.height]).deep.equals([96, 96])
    expect(pixel(small, 2, 2)).deep.equals([0xe6, 0x28, 0xc8])
    expect(pixel(small, 93, 2)).deep.equals([0x1e, 0xd2, 0x46])
  })

  it('stores nothing and names no path without a keeper', async function () {
    const stored = await storeWorldPictures({ keep: null, people: pictures })
    expect(stored).deep.equals({
      pictures: 'none',
      people: { photo: null, broken: null, none: null },
      teams: {}
    })
    expect(await storeWorldPictures({ keep: null })).deep.equals({
      pictures: 'none',
      people: {},
      teams: {}
    })
  })

  it('stores none and names no path when the Space refuses a put, with its reason', async function () {
    const refusing = async (): Promise<void> => {
      throw new Error('the Space answered 503')
    }
    const stored = await storeWorldPictures({
      keep: refusing,
      people: pictures,
      teams: { away: { state: 'valid', initials: 'OW', colour: '#294c78' } }
    })
    expect(stored).deep.equals({
      pictures: 'none',
      people: { photo: null, broken: null, none: null },
      teams: { away: null },
      failure: 'the Space answered 503'
    })
  })
})

describe("the stack's Space", function () {
  const keys = { accessKeyId: 'key', secretAccessKey: 'secret' }
  const none: SpaceSettings = {
    endpoint: 'https://sfo3.digitaloceanspaces.com',
    region: 'sfo3',
    bucket: 'media-bucket',
    accessKeyId: '',
    secretAccessKey: ''
  }
  let dir = ''
  const config = (name: string, text: string): string => {
    const file = join(dir, name)
    writeFileSync(file, text)
    return file
  }

  before(function () {
    dir = mkdtempSync(join(tmpdir(), 'world-pictures-'))
  })

  after(function () {
    rmSync(dir, { recursive: true, force: true })
  })

  it("is this process's own Space, else the checkout's, else none", async function () {
    const own = { ...none, bucket: 'own', ...keys }
    expect(await stackSpace(own, join(dir, 'missing.json'))).deep.equals(own)
    const file = config(
      'stack.json',
      JSON.stringify({ space: { bucket: 'stack-bucket', ...keys } })
    )
    expect((await stackSpace(none, file))?.bucket).equals('stack-bucket')
    expect(await stackSpace(none, join(dir, 'missing.json'))).equals(null)
    expect(await stackSpace(none, config('broken.json', '{'))).equals(null)
    expect(
      await stackSpace(
        none,
        config('keyless.json', JSON.stringify({ space: { bucket: 'b' } }))
      )
    ).equals(null)
  })

  it('keeps public PNGs in the Space it finds, and none without one', async function () {
    const puts: unknown[] = []
    const put = async (options: unknown): Promise<void> => {
      puts.push(options)
    }
    const own = { ...none, bucket: 'own', ...keys }
    const keep = await stackPictureKeeper({
      configured: own,
      checkoutConfig: join(dir, 'missing.json'),
      put
    })
    await keep!('images/user/a-96.png', Buffer.from('png'))
    expect(puts).deep.equals([
      {
        space: own,
        key: 'images/user/a-96.png',
        body: Buffer.from('png'),
        contentType: 'image/png',
        acl: 'public-read'
      }
    ])
    expect(
      await stackSpaceKeeper(
        'image/jpeg',
        {},
        { configured: none, checkoutConfig: join(dir, 'missing.json'), put }
      )
    ).equals(null)
  })
})
