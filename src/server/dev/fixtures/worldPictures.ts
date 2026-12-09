/**
 * Profile pictures and team logos for worlds that show them, kept in the
 * stack's Space as the app's own uploads are (`storeImage`): one public PNG
 * per size under a random `images/<kind>/…` prefix, which the row names.
 *
 * Every picture is invented: a flat colour, or two side by side, with
 * initials drawn on it, never a photo. A broken picture is a prefix the row
 * names with no object under it, so the app's image fails to load and falls
 * back as it does for a deleted upload.
 */
import { crc32, deflateSync } from 'node:zlib'

import { IMAGE_SIZES, imageKey, imagePathPrefix } from '../../media/images'
import {
  type KeeperSources,
  type SpaceKeeper,
  stackSpaceKeeper
} from './stackSpace'

/**
 * `#rrggbb`, or two of them: the left half and the right half (the chat
 * scenarios' photo marker is magenta on the left and green on the right).
 */
export type PictureColour = string | readonly [string, string]

/** Stored and readable, named with nothing under it, or no picture at all. */
export type PictureState = 'valid' | 'broken' | 'none'

export interface WorldPicture {
  state: PictureState
  /** The letters drawn on it, for a `valid` picture. */
  initials: string
  colour: PictureColour
}

export interface StoredPictures {
  /**
   * `none` when there is no Space to keep pictures in, or the Space refused a
   * put: no row takes a picture, and only the picture rows block.
   */
  pictures: 'stored' | 'none'
  /** Why the Space refused, when it did. */
  failure?: string
  /** Each person's `avatar_path`, by the name the world gave them. */
  people: Record<string, string | null>
  /** Each team's `logo_path`, by the name the world gave it. */
  teams: Record<string, string | null>
}

/**
 * A 5×7 font, A to Z and 0 to 9: seven rows of five bits each, as two hex
 * digits a row, the leftmost pixel the highest bit.
 */
const FONT: Record<string, string> = {
  A: '0e11111f111111',
  B: '1e11111e11111e',
  C: '0e11101010110e',
  D: '1e11111111111e',
  E: '1f10101e10101f',
  F: '1f10101e101010',
  G: '0e11101711110f',
  H: '1111111f111111',
  I: '0e04040404040e',
  J: '0702020202120c',
  K: '11121418141211',
  L: '1010101010101f',
  M: '111b1515111111',
  N: '11111915131111',
  O: '0e11111111110e',
  P: '1e11111e101010',
  Q: '0e11111115120d',
  R: '1e11111e141211',
  S: '0f10100e01011e',
  T: '1f040404040404',
  U: '1111111111110e',
  V: '11111111110a04',
  W: '1111111515150a',
  X: '11110a040a1111',
  Y: '1111110a040404',
  Z: '1f01020408101f',
  '0': '0e11131519110e',
  '1': '040c040404040e',
  '2': '0e11010204081f',
  '3': '1f02040201110e',
  '4': '02060a121f0202',
  '5': '1f101e0101110e',
  '6': '0608101e11110e',
  '7': '1f010204080808',
  '8': '0e11110e11110e',
  '9': '0e11110f01020c'
}

function rgbOf(colour: string): [number, number, number] {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(colour)
  if (match == null) throw new Error(`not a #rrggbb colour: ${colour}`)
  return [
    parseInt(match[1], 16),
    parseInt(match[2], 16),
    parseInt(match[3], 16)
  ]
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}

/**
 * A `size`-pixel square PNG of `colour` with `text`'s first two letters or
 * digits drawn in white across its middle. Anything the font has no glyph
 * for is left out.
 */
export function initialsPng(
  text: string,
  colour: PictureColour,
  size: number = IMAGE_SIZES[IMAGE_SIZES.length - 1]
): Buffer {
  const [left, right] =
    typeof colour === 'string'
      ? [rgbOf(colour), rgbOf(colour)]
      : [rgbOf(colour[0]), rgbOf(colour[1])]
  const glyphs = Array.from(text.toUpperCase())
    .filter(letter => Object.hasOwn(FONT, letter))
    .slice(0, 2)
    .map(letter => FONT[letter])
  // Each glyph is five cells and a cell of space, the text half the width.
  const cell = Math.max(1, Math.floor(size / 2 / 11))
  const textWidth = (glyphs.length * 6 - 1) * cell
  const x0 = Math.floor((size - textWidth) / 2)
  const y0 = Math.floor((size - 7 * cell) / 2)
  const inked = (x: number, y: number): boolean => {
    if (glyphs.length === 0 || x < x0 || y < y0) return false
    const column = Math.floor((x - x0) / cell)
    const row = Math.floor((y - y0) / cell)
    const glyph = glyphs[Math.floor(column / 6)]
    const bit = column % 6
    if (glyph == null || bit === 5 || row >= 7) return false
    const bits = parseInt(glyph.slice(row * 2, row * 2 + 2), 16)
    return ((bits >> (4 - bit)) & 1) === 1
  }
  // One filter byte (none) and the row's RGB pixels, row by row.
  const raw = Buffer.alloc(size * (1 + size * 3))
  for (let y = 0; y < size; y++) {
    const start = y * (1 + size * 3)
    for (let x = 0; x < size; x++) {
      const at = start + 1 + x * 3
      const pixel = inked(x, y) ? [255, 255, 255] : x < size / 2 ? left : right
      raw[at] = pixel[0]
      raw[at + 1] = pixel[1]
      raw[at + 2] = pixel[2]
    }
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8 // bits per channel
  header[9] = 2 // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

async function storeOne(
  keep: SpaceKeeper,
  kind: 'user' | 'team',
  picture: WorldPicture
): Promise<string | null> {
  if (picture.state === 'none') return null
  const prefix = imagePathPrefix(kind)
  if (picture.state === 'valid')
    for (const size of IMAGE_SIZES)
      await keep(
        imageKey(prefix, size),
        initialsPng(picture.initials, picture.colour, size)
      )
  return prefix
}

/** Every row of `rows` with no path. */
const noPaths = (
  rows: Record<string, WorldPicture>
): Record<string, string | null> =>
  Object.fromEntries(Object.keys(rows).map(name => [name, null]))

/**
 * Puts each `valid` picture in the Space at every size a person's or team's
 * picture is stored at, names a prefix with nothing under it for each
 * `broken` one, and nothing for `none`; answers the path each row takes.
 * With no keeper (no Space), nothing is stored and every path is null. A
 * put the Space refuses is the same as no Space, its reason in `failure`:
 * the world is seeded all the same, and only its picture rows block.
 */
export async function storeWorldPictures(options: {
  keep: SpaceKeeper | null
  people?: Record<string, WorldPicture>
  teams?: Record<string, WorldPicture>
}): Promise<StoredPictures> {
  const { keep, people = {}, teams = {} } = options
  const none = (): StoredPictures => ({
    pictures: 'none',
    people: noPaths(people),
    teams: noPaths(teams)
  })
  if (keep == null) return none()
  const stored: StoredPictures = { pictures: 'stored', people: {}, teams: {} }
  try {
    for (const [name, picture] of Object.entries(people))
      stored.people[name] = await storeOne(keep, 'user', picture)
    for (const [name, picture] of Object.entries(teams))
      stored.teams[name] = await storeOne(keep, 'team', picture)
  } catch (error) {
    return {
      ...none(),
      failure: error instanceof Error ? error.message : String(error)
    }
  }
  return stored
}

/** The stack's Space as a keeper of public PNGs, or null without one. */
export async function stackPictureKeeper(
  from: KeeperSources = {}
): Promise<SpaceKeeper | null> {
  return await stackSpaceKeeper('image/png', { acl: 'public-read' }, from)
}
