import { PNG } from 'pngjs'

/**
 * An Android switch's colours, read from a screenshot of the phone. Nothing
 * here touches a device.
 */

export type Rgb = [number, number, number]

/** A switch's bounds in the hierarchy, in the units of the screen's own. */
export interface SwitchBox {
  x: number
  y: number
  width: number
  height: number
}

export interface SwitchColours {
  /** What the switch stands on. */
  card: Rgb
  knob: Rgb
  /** Beside the knob, on the side it travels to: the card's own when no track shows there. */
  track: Rgb
  /** The knob's middle, as a share of the switch's width from its left. */
  knobAt: number
}

/** The widest a channel of `a` is from the same of `b`. */
export const apart = (a: Rgb, b: Rgb): number =>
  Math.max(...a.map((channel, at) => Math.abs(channel - b[at])))

export const hexOf = (colour: Rgb): string =>
  '#' +
  colour
    .map(channel => channel.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()

/** `#RRGGBB` as its channels. */
export function rgbOf(hex: string): Rgb {
  const found = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex)
  if (found == null) throw new Error(`Not a #RRGGBB colour: ${hex}`)
  return [1, 2, 3].map(at => parseInt(found[at], 16)) as Rgb
}

/** An Android `#AARRGGBB` colour, as it looks drawn over `card`. */
export function drawnOver(argb: string, card: Rgb): Rgb {
  const found = /^#([\da-f]{2})([\da-f]{6})$/i.exec(argb)
  if (found == null) throw new Error(`Not a #AARRGGBB colour: ${argb}`)
  const alpha = parseInt(found[1], 16) / 255
  return rgbOf('#' + found[2]).map((channel, at) =>
    Math.round(channel * alpha + card[at] * (1 - alpha))
  ) as Rgb
}

const luminance = (colour: Rgb): number => {
  const [red, green, blue] = colour.map(channel => {
    const share = channel / 255
    return share <= 0.03928 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

/** The WCAG contrast of two colours, from 1 to 21. */
export function contrast(a: Rgb, b: Rgb): number {
  const [dark, light] = [luminance(a), luminance(b)].sort((m, n) => m - n)
  return (light + 0.05) / (dark + 0.05)
}

/** The knob is at least this share of the switch's width. */
const KNOB_SHARE = 0.25
/** How far from the knob's middle its track is read, in widths of its flat colour. */
const TRACK_REACH = 0.8

/**
 * The colours along the middle row of a switch in `shot`, a PNG of a screen
 * `screenWidth` units wide. The knob is the longest stretch of one colour
 * that is not the card's; `on` says which side of it the track is.
 */
export function switchColours(
  shot: Uint8Array,
  screenWidth: number,
  box: SwitchBox,
  on: boolean
): SwitchColours {
  const image = PNG.sync.read(Buffer.from(shot))
  const scale = image.width / screenWidth
  const left = Math.round(box.x * scale)
  const width = Math.round(box.width * scale)
  const middle = Math.round((box.y + box.height / 2) * scale)
  if (left < 0 || left + width > image.width || middle >= image.height)
    throw new Error(`The switch is off the picture: ${JSON.stringify(box)}`)
  const row = Array.from({ length: width }, (_pixel, across): Rgb => {
    const at = (middle * image.width + left + across) * 4
    return [image.data[at], image.data[at + 1], image.data[at + 2]]
  })
  // The switch's own padding is clear, so its first pixel is the card's.
  const card = row[0]
  let knob = { from: 0, length: 0 }
  for (let from = 0; from < width;) {
    let to = from + 1
    while (to < width && apart(row[to], row[from]) <= 1) to++
    if (apart(row[from], card) > 1 && to - from > knob.length)
      knob = { from, length: to - from }
    from = to
  }
  if (knob.length < width * KNOB_SHARE)
    throw new Error(`No knob in the switch at ${JSON.stringify(box)}`)
  const centre = knob.from + (knob.length - 1) / 2
  const beside = Math.round(centre + (on ? -1 : 1) * knob.length * TRACK_REACH)
  if (beside < 0 || beside >= width)
    throw new Error(
      `The knob is at the wrong end for a switch that is ${on ? 'on' : 'off'}`
    )
  return {
    card,
    knob: row[Math.round(centre)],
    track: row[beside],
    knobAt: centre / width
  }
}
