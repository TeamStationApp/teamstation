import { LAYOUT } from './testPattern'

/** The cut picture a counter is read from: RGBA pixels, dark on light. */
export interface CounterPicture {
  width: number
  height: number
  data: Uint8Array
}

/** The font's size on the picture `cutBox` cuts, the counter's box 160 px high. */
const FONT_PX = (160 * LAYOUT.counter.size) / LAYOUT.counter.h

/**
 * Where the digits lie on that picture, which has a margin round the box. The
 * pattern draws the counter centred in its box, in a monospaced font whose
 * digits are 0.602 of its size wide. The rows stay clear of the thin dark
 * lines a cut can have at its edges.
 */
export const CELLS = {
  count: 7,
  width: FONT_PX * 0.602,
  top: 44,
  bottom: 156,
  /** The grid each cell is averaged to. */
  columns: 14,
  rows: 22
}

/**
 * How far the counter may sit from where the layout puts it, in x and y, and
 * how far its size may be off. Between them they read a counter up to 4 px or
 * 3% off, and most at 6 px or 4%; further off, it is soon unread.
 */
const SHIFTS = [-4, -2, 0, 2, 4]
const SCALES = [0.97, 1, 1.03]
/** A cell that varies less than this, over its whole grid, shows nothing. */
const BLANK_NORM = 150
/** The least a cell must correlate with its digit. */
export const MIN_SCORE = 0.75
/**
 * The least a cell must fit its digit better than the next one. The closest
 * two, 3 and 8, blended half and half are 0.05 apart, and a counter a
 * translucent bar half covers still has 0.10.
 */
export const MIN_MARGIN = 0.08

/**
 * The pattern's ten digits, each a cell averaged to the grid: ink from 0
 * (none) to f (full). They are the mean of counters cut from the iOS app and
 * from Safari on an iPhone.
 */
export const DIGIT_TEMPLATES: ReadonlyArray<readonly string[]> = [
  // 0
  [
    '00000000000000',
    '00000255310000',
    '00018effea2000',
    '0009febadfb100',
    '004ef6004df700',
    '009fa0000cfd10',
    '01df60006fff30',
    '02ef3001ceef60',
    '04fe2007f7bf80',
    '05fe102ec1bf90',
    '06fd109f50af90',
    '06fd13eb00af90',
    '05fe2be300bf90',
    '04fe7f8000bf80',
    '03ffed2000cf70',
    '01dff60001ef40',
    '00afc10005fe10',
    '005fe4002cf800',
    '001bfd76bfd200',
    '0002befffd4000',
    '00001689720000',
    '00000000000000'
  ],
  // 1
  [
    '00000000000000',
    '00000011100000',
    '000014add30000',
    '0003aefff40000',
    '004efebef40000',
    '005d932ef30000',
    '0022002ef40000',
    '0000002ef40000',
    '0000002ef40000',
    '0000002ef40000',
    '0000002ef40000',
    '0000002ef40000',
    '0000002ef40000',
    '0000002ef40000',
    '0000002ef40000',
    '0000002ef40000',
    '0000002ef40000',
    '0001113ef41100',
    '0008dddffddda0',
    '0009eeeeeeeeb0',
    '00035555555540',
    '00000000000000'
  ],
  // 2
  [
    '00000000000000',
    '00025798510000',
    '008defffec4000',
    '01cec867cfe400',
    '009510001cfb00',
    '0010000005fe20',
    '0000000004fe30',
    '0000000005fe20',
    '0000000008fc10',
    '000000002df700',
    '000000019fc200',
    '00000006ed5000',
    '0000004de70000',
    '000002cf910000',
    '00001afa100000',
    '00018fc3000000',
    '0017ec40000000',
    '006ed511111100',
    '01dfebbbbbbb30',
    '01deeeeeeeee50',
    '00344444444420',
    '00000000000000'
  ],
  // 3
  [
    '00000000000000',
    '00125798520000',
    '007efffffd6000',
    '009db767cfe500',
    '004300001afc00',
    '0000000004fe20',
    '0000000003ee30',
    '0000000005fd20',
    '000000113cf900',
    '000029abeea200',
    '00003eeffc3000',
    '00001556bfe400',
    '0000000008fd10',
    '0000000001df50',
    '0000000000bf80',
    '0000000000bf90',
    '0000000002df70',
    '0282000028fd30',
    '02fea767bfe800',
    '01ceffffed8100',
    '00136898630000',
    '00000000000000'
  ],
  // 4
  [
    '00000000000000',
    '00000000332000',
    '00000003dfd100',
    '00000019ffd200',
    '0000004ecfd200',
    '000002cc6fd200',
    '000008e55fd200',
    '00003db15fd200',
    '00019e405fd200',
    '0004ea005fd200',
    '001be4005fd200',
    '006f90005fd200',
    '02dd30005fd200',
    '07fa22226fe420',
    '08feeeeeeffee4',
    '06ccccccefecc4',
    '001111115fd210',
    '000000005fd200',
    '000000005fd200',
    '000000004ed200',
    '00000000144100',
    '00000000000000'
  ],
  // 5
  [
    '00000000000000',
    '00122222222100',
    '005eeeeeeee500',
    '005fecccccc500',
    '005fc100000000',
    '005fc000000000',
    '005fc000000000',
    '005fc121000000',
    '005fecddb60000',
    '005feddeffa100',
    '004842139ff800',
    '0000000009fd20',
    '0000000003ef50',
    '0000000001df70',
    '0000000001cf80',
    '0000000001df70',
    '0000000004ee40',
    '015100002bfc10',
    '02ec8657cfe500',
    '01dfffffed6000',
    '00268999620000',
    '00000000000000'
  ],
  // 6
  [
    '00000000000000',
    '00000147863000',
    '00004cfffff700',
    '0004dfd879d900',
    '001bfa10001400',
    '005fc200000000',
    '00af7000000000',
    '01ce4023310000',
    '02ee37dffc6000',
    '02ee8edcdff700',
    '03ffe92019fe20',
    '03ffc20001df70',
    '03ef9000009fb0',
    '02ef6000007fc1',
    '01ef5000007fc1',
    '00cf7000007fc1',
    '008fa00001af90',
    '003ee40004ee50',
    '0009fe857dfa10',
    '0001bffffeb300',
    '00001589961000',
    '00000000000000'
  ],
  // 7
  [
    '00000000000000',
    '01222222222210',
    '02deeeeeeeee90',
    '02cdddddddfe70',
    '0000000004ed20',
    '0000000008fa00',
    '000000001df600',
    '000000005fd200',
    '00000000afa000',
    '00000002ee5000',
    '00000006fd1000',
    '0000000af90000',
    '0000002ef50000',
    '0000006fd20000',
    '000001bf900000',
    '000003ee400000',
    '000008fc100000',
    '00001cf7000000',
    '00004fe3000000',
    '00008eb1000000',
    '00004530000000',
    '00000000000000'
  ],
  // 8
  [
    '00000000000000',
    '00001478630000',
    '0004befffe9100',
    '002cfd879ef900',
    '007fd30006fe30',
    '00bf900001df60',
    '00cf700001df60',
    '00af900002de50',
    '004ee30016fc10',
    '0007ed879ed400',
    '00017efffd4000',
    '0018eda9bed500',
    '007fc30006fe30',
    '01df600000bf90',
    '03fe3000008fc0',
    '03fe2000007fc1',
    '02ff5000009fb0',
    '01cfc10004ef70',
    '005ffc658dfc20',
    '0006effffec400',
    '00002799861000',
    '00000000000000'
  ],
  // 9
  [
    '00000000000000',
    '00002588610000',
    '0005dffffd5000',
    '003dfc77cfe300',
    '00afc2001afa00',
    '02ef500003ee20',
    '03fe200001df60',
    '04fe100001cf80',
    '04fe100001cfa0',
    '03fe200002dfb0',
    '01df700005ffb0',
    '008fe3013cefb0',
    '001dfeaaddafb0',
    '0003befed67fa0',
    '00000354209f70',
    '0000000001ce50',
    '0000000005ec10',
    '001300013cf700',
    '001da668dfb100',
    '001cffffea2000',
    '00026898510000',
    '00000000000000'
  ]
]

/** The values less their mean, at unit length, and the length they had. */
function normalised(values: number[]): { norm: number; unit: number[] } {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length
  const rest = values.map(value => value - mean)
  const norm = Math.sqrt(rest.reduce((sum, value) => sum + value * value, 0))
  return { norm, unit: rest.map(value => value / norm) }
}

const TEMPLATES = DIGIT_TEMPLATES.map(
  rows =>
    normalised(Array.from(rows.join(''), digit => parseInt(digit, 16) * 17))
      .unit
)

/** The mean ink of each grid square of the cell at `x0`, `y0`. */
function cellInk(
  picture: CounterPicture,
  x0: number,
  y0: number,
  width: number,
  height: number
): number[] {
  const { columns, rows } = CELLS
  const stepX = width / columns
  const stepY = height / rows
  const ink: number[] = []
  for (let row = 0; row < rows; row++) {
    const top = Math.round(y0 + row * stepY)
    const bottom = Math.round(y0 + (row + 1) * stepY)
    for (let column = 0; column < columns; column++) {
      const left = Math.round(x0 + column * stepX)
      const right = Math.round(x0 + (column + 1) * stepX)
      let sum = 0
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          sum += 255 - picture.data[(y * picture.width + x) * 4]
        }
      }
      ink.push(sum / ((bottom - top) * (right - left)))
    }
  }
  return ink
}

/** The digit a cell fits best, how well, and by how much over the next. */
interface CellMatch {
  digit: number
  score: number
  margin: number
}

/** The digit a cell's ink fits best, or null for a blank cell. */
function matchCell(ink: number[]): CellMatch | null {
  const { norm, unit } = normalised(ink)
  if (norm < BLANK_NORM) return null
  const match = { digit: 0, score: -1, margin: 0 }
  TEMPLATES.forEach((template, digit) => {
    let score = 0
    for (let i = 0; i < unit.length; i++) score += unit[i] * template[i]
    if (score > match.score) {
      match.margin = score - match.score
      match.score = score
      match.digit = digit
    } else {
      match.margin = Math.min(match.margin, match.score - score)
    }
  })
  return match
}

/** The seven cells' ink, what each fits best, and how well they fit in all. */
interface CounterMatch {
  ink: number[][]
  cells: Array<CellMatch | null>
  total: number
}

function matchCells(ink: number[][]): CounterMatch {
  const cells = ink.map(matchCell)
  const total = cells.reduce((sum, cell) => sum + (cell?.score ?? 0), 0)
  return { ink, cells, total }
}

/** The seven digits of a match, or null when one that counts is unclear. */
function clearDigits({ cells }: CounterMatch): string | null {
  const [leading, ...rest] = cells
  let digits = String(leading?.digit ?? 0)
  for (const cell of rest) {
    if (cell == null || cell.score < MIN_SCORE || cell.margin < MIN_MARGIN) {
      return null
    }
    digits += String(cell.digit)
  }
  return digits
}

const median = (values: number[]): number =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]

/**
 * The best match with one step of dimming undone, as the player's translucent
 * controls leave over the lower part of the counter: from each row in turn,
 * the rows below are scaled up to the ink of the rows above. Null when no row
 * has such a step. The two rows at each end hold little of a digit, so they
 * are not measured.
 */
function matchUndimmed(ink: number[][]): CounterMatch | null {
  const { columns, rows } = CELLS
  // A row's full ink: its fifth highest square, past a stray bright one.
  const peaks = Array.from({ length: rows }, (_, row) => {
    const across = ink.flatMap(cell =>
      cell.slice(row * columns, (row + 1) * columns)
    )
    return across.sort((a, b) => b - a)[4]
  })
  let best: CounterMatch | null = null
  for (let edge = 5; edge <= rows - 5; edge++) {
    const kept =
      median(peaks.slice(edge, rows - 2)) / median(peaks.slice(2, edge))
    // Less is hidden, not dimmed; more is no step, and reads as it is.
    if (!(kept > 0.08 && kept < 0.7)) continue
    const match = matchCells(
      ink.map(cell =>
        cell.map((value, index) =>
          index < edge * columns ? value : Math.min(255, value / kept)
        )
      )
    )
    if (best == null || match.total > best.total) best = match
  }
  return best
}

/**
 * The seven digits the pattern's counter shows on a picture `cutBox` cut, or
 * null when it cannot be read: any of the last six cells blank, unlike every
 * digit (as in another font), or nearly as like a second one. Each cell is
 * correlated with the pattern's own digits, at the one small shift and scale
 * of the whole counter that fits best, and once more with a bar's dimming
 * undone when that is unclear. The leading cell is always 0 and
 * `parseCounter` drops it, so it is given its best digit whatever its fit.
 *
 * A cover that leaves the shape of another digit reads as that digit: an 8
 * with only its left strokes hidden is a 3. The player's overlays lie across
 * the whole counter, and covers of that kind left it right or unread.
 */
export function matchCounter(picture: CounterPicture): string | null {
  const { count, top, bottom } = CELLS
  const centre = picture.width / 2
  const middle = (top + bottom) / 2
  const reach = Math.max(...SHIFTS)
  const largest = Math.max(...SCALES)
  if (
    centre < (count * CELLS.width * largest) / 2 + reach ||
    picture.height < middle + ((bottom - top) * largest) / 2 + reach
  ) {
    return null
  }
  let best: CounterMatch | null = null
  for (const scale of SCALES) {
    const width = CELLS.width * scale
    const height = (bottom - top) * scale
    for (const dy of SHIFTS) {
      for (const dx of SHIFTS) {
        const ink = Array.from({ length: count }, (_, index) =>
          cellInk(
            picture,
            centre + (index - count / 2) * width + dx,
            middle - height / 2 + dy,
            width,
            height
          )
        )
        const match = matchCells(ink)
        if (best == null || match.total > best.total) best = match
      }
    }
  }
  if (best == null) return null
  const digits = clearDigits(best)
  if (digits != null) return digits
  const undimmed = matchUndimmed(best.ink)
  return undimmed != null && undimmed.total > best.total
    ? clearDigits(undimmed)
    : null
}
