import { toolPath } from '../../core/tools'
import {
  cutBox,
  makeRunTool,
  type PixelRect,
  type RunTool
} from '../../core/video'

/**
 * How far inside a Defense card its text is read, in points: clear of the
 * card's border and round corners.
 */
const INSET = 3

/**
 * The lines of text on one Defense card, top to bottom, read with tesseract
 * from the screenshot `png`. `card` is in the hierarchy's points, `scale` the
 * screenshot's pixels to a point. The cut it reads stays at `scratch`.
 */
export function cardLines(
  png: string,
  card: { x: number; y: number; width: number; height: number },
  scale: number,
  scratch: string,
  run: RunTool = makeRunTool()
): string[] {
  const box: PixelRect = {
    x: (card.x + INSET) * scale,
    y: (card.y + INSET) * scale,
    w: (card.width - 2 * INSET) * scale,
    h: (card.height - 2 * INSET) * scale
  }
  cutBox(png, box, scratch, 'white', run)
  // One block of text, of however many lines it has.
  const read = run(toolPath('tesseract'), [scratch, 'stdout', '--psm', '6'])
  if (read.status !== 0)
    throw new Error(`tesseract could not read the card: ${read.stderr}`)
  return read.stdout
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '')
}

/**
 * What is wrong with a card that should say `position` over `name`, or
 * undefined: two lines, the second the whole name. A name wrapped onto a
 * second line makes three.
 *
 * The position is compared in capitals, letters and digits only, a letter
 * said twice in a row counting once: tesseract read SS as "ss", the lone C
 * as "Cc" and the lone P as "Pp". The card's button, by whose label it was
 * found, names the position exactly.
 */
export function cardProblem(
  lines: string[],
  position: string,
  name: string
): string | undefined {
  const said = `the ${position} card reads ${JSON.stringify(lines)}`
  if (lines.length !== 2) return `${said}: not two lines`
  if (lines[1] !== name) return `${said}: not ${name}`
  const plain = (text: string): string =>
    text
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .replace(/(.)\1+/g, '$1')
  if (plain(lines[0]) !== plain(position)) return `${said}: not ${position}`
  return undefined
}
