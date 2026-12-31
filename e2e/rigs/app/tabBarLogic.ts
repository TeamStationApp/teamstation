import { PNG } from 'pngjs'

/**
 * The tab-bar rigs' pixel, geometry and frame logic, as values in and
 * values out: screenshots, boxes and decoded frames are handed in, and
 * nothing here reaches a device, a page or maestro-d. The drivers that
 * gather those values stay in `tabBar.ts` and `tabBarLayout.ts`.
 */

/** A frame in window points, as a hierarchy reports it. */
export interface Box {
  x: number
  y: number
  width: number
  height: number
}

type Rgb = [number, number, number]

export function rgb(hex: string): Rgb {
  return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)) as Rgb
}

/**
 * The painted badge and background within Chat's accessible tab frame, from
 * a PNG screenshot of the window `frame`: `red` in square points of badge
 * red, `lightFraction` the share of light pixels.
 */
export function chatTabPixelCount(
  data: Uint8Array,
  frame: Box,
  chat: Box
): { red: number; lightFraction: number } {
  const shot = PNG.sync.read(Buffer.from(data))
  const scale = shot.width / frame.width
  let red = 0
  let light = 0
  let count = 0
  for (
    let y = Math.round((chat.y - frame.y) * scale);
    y < (chat.y - frame.y + chat.height) * scale;
    y++
  ) {
    for (
      let x = Math.round((chat.x - frame.x) * scale);
      x < (chat.x - frame.x + chat.width) * scale;
      x++
    ) {
      const i = 4 * (y * shot.width + x)
      const [r, g, b] = shot.data.subarray(i, i + 3)
      if (r > 200 && g < 110 && b < 110) red++
      if (r > 180 && g > 180 && b > 180) light++
      count++
    }
  }
  return { red: red / (scale * scale), lightFraction: light / count }
}
