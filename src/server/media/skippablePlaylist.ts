/**
 * One open playlist as players are served it: whole, or as a delta update
 * that stands a line, `#EXT-X-SKIP`, in for the older segments the player
 * already holds.
 *
 * An open game's playlist lists every segment since the start, and a player
 * reloads it every few seconds. The whole of it offers deltas
 * (`#EXT-X-SERVER-CONTROL:CAN-SKIP-UNTIL`), and a player that supports them
 * then asks for one on each reload, so what a reload costs it stays the same
 * however old the game is.
 */

/**
 * What a request is answered with: the whole playlist, a delta as the HLS
 * specification describes it, or one that also dates the start of the
 * playlist, above the skip.
 *
 * After a reconnect the playlist's dates jump by the camera's absence. Media3
 * works out where a playlist starts from the first date it meets, less the
 * lengths of the segments before it, so once such a hole is among the skipped
 * segments a plain delta would move its timeline by the hole. The first
 * segment's date above the skip keeps it still, and hls.js passes over it.
 */
export type DeltaForm = 'none' | 'plain' | 'dated'

/** The least a delta lists, in seconds from the playlist's end. */
const LEAST_BOUNDARY_SEC = 120
/** The least the HLS specification allows, in target durations. */
const BOUNDARY_TARGETS = 6
/** The first protocol version with `EXT-X-SKIP`. */
const SKIP_VERSION = 9

const DATE_TAG = '#EXT-X-PROGRAM-DATE-TIME:'
const MAP_TAG = '#EXT-X-MAP:'
const TARGET_TAG = '#EXT-X-TARGETDURATION:'
const VERSION_TAG = '#EXT-X-VERSION:'
/** The tags that belong to a segment, so end the header. */
const SEGMENT_TAG =
  /^#(?:EXTINF:|EXT-X-(?:DISCONTINUITY$|PROGRAM-DATE-TIME:|BYTERANGE:|GAP$))/

/**
 * What a request gets, from its `_HLS_skip` and its user agent.
 *
 * Apple's player gets the plain form, since how it reads the other is not
 * known. It is every request that names `AppleCoreMedia`, and every WebKit
 * browser that is not Chromium: Safari, and any browser on an iPhone or iPad,
 * hands it the playlist under the page's own user agent.
 */
export function deltaForm(
  skip: unknown,
  userAgent: string | undefined
): DeltaForm {
  // `v2` also skips date ranges, and these playlists have none.
  if (skip !== 'YES' && skip !== 'v2') return 'none'
  const agent = userAgent ?? ''
  const apple =
    agent.includes('AppleCoreMedia') ||
    (agent.includes('AppleWebKit') && !/Chrom(?:e|ium)\//.test(agent))
  return apple ? 'plain' : 'dated'
}

/** Playlist text whose URLs are ready for a player. */
export interface ServedText {
  text: string
  /**
   * Whether any URL in it is presigned, so expires. A player that skipped a
   * segment would keep its old URL.
   */
  presigned: boolean
}

interface Segment {
  /** Its lines, tags and URI, each ended. */
  text: string
  seconds: number
  /** The map line it plays under, ended. */
  map: string
  /** Whether `text` holds that map line itself. */
  ownMap: boolean
  dated: boolean
}

export class SkippablePlaylist {
  /** The whole playlist, as a player that asks for no delta gets it. */
  full = ''
  /** Whether any of its URLs is presigned. */
  presigned = false
  closed = false

  private count = 0
  /**
   * A delta must skip more segments than this: the most this copy had when
   * it was last replaced, or first read. A replacement can change earlier
   * lines, so a player holding what came before it must lack a segment that
   * is skipped, and fetch the whole playlist, instead of merging the delta
   * over lines that changed.
   */
  private floor = 0
  private boundarySec = LEAST_BOUNDARY_SEC
  /** The line that offers deltas, while `full` has it. */
  private offer = ''
  /** The header a delta starts with. */
  private head = ''
  /** The newest segments: the fewest that reach back past the boundary. */
  private recent: Segment[] = []
  private recentSec = 0
  /** Tags after the last segment, which belong to the next one. */
  private pending: string[] = []
  /** The map line in force, ended. */
  private map = ''
  private dated = false
  /** The first segment's own date line, ended. */
  private firstDate = ''
  private readonly deltas = new Map<DeltaForm, string>()

  /** Takes a body that does not extend the last. */
  replace({ text, presigned }: ServedText): void {
    const before = this.count
    this.presigned = presigned
    this.closed = false
    this.count = 0
    this.recent = []
    this.recentSec = 0
    this.pending = []
    this.map = ''
    this.dated = false
    this.firstDate = ''
    this.deltas.clear()
    const lines = text.split('\n')
    this.readHeader(lines)
    this.take(lines)
    this.floor = Math.max(this.floor, before, this.count)
    this.full =
      this.offer !== '' && this.skippable()
        ? text.replace(/^#EXT-X-TARGETDURATION:.*\n/m, `$&${this.offer}`)
        : text
    if (!this.skippable()) this.offer = ''
  }

  /** Takes whole lines that follow the ones it has. */
  append({ text, presigned }: ServedText): void {
    this.presigned ||= presigned
    this.deltas.clear()
    this.take(text.split('\n'))
    this.full += text
    if (this.offer !== '' && !this.skippable()) {
      this.full = this.full.replace(this.offer, '')
      this.offer = ''
    }
  }

  /** The delta to answer with, or undefined when only `full` is right. */
  delta(form: DeltaForm): string | undefined {
    if (form === 'none' || this.offer === '') return undefined
    const skipped = this.count - this.recent.length
    if (skipped <= this.floor) return undefined
    const first = this.recent[0]
    // Players date what they skip from these two.
    if (this.dated && (this.firstDate === '' || !first.dated)) return undefined
    let text = this.deltas.get(form)
    if (text == null) {
      text = [
        this.head,
        form === 'dated' ? this.firstDate : '',
        `#EXT-X-SKIP:SKIPPED-SEGMENTS=${String(skipped)}\n`,
        // After the skip: a camera that reconnected has another map than the
        // header's.
        first.ownMap ? '' : first.map,
        ...this.recent.map(segment => segment.text)
      ].join('')
      this.deltas.set(form, text)
    }
    return text
  }

  private skippable(): boolean {
    return !this.closed && !this.presigned
  }

  /** Removes the header from the front of `lines`, keeping what deltas need. */
  private readHeader(lines: string[]): void {
    const end = lines.findIndex(raw => {
      const line = raw.trim()
      return SEGMENT_TAG.test(line) || (line !== '' && !line.startsWith('#'))
    })
    const header = lines.splice(0, end === -1 ? lines.length : end)
    const head: string[] = []
    let version = SKIP_VERSION
    this.offer = ''
    for (const raw of header) {
      const line = raw.trim()
      if (line.startsWith(MAP_TAG)) this.map = ended([line])
      else if (line === '#EXT-X-ENDLIST') this.closed = true
      else if (line.startsWith(VERSION_TAG))
        version = Math.max(version, Number(line.slice(VERSION_TAG.length)))
      else if (line !== '') head.push(line)
      const target = line.startsWith(TARGET_TAG)
        ? Number(line.slice(TARGET_TAG.length))
        : 0
      if (target > 0) {
        this.boundarySec = Math.max(
          LEAST_BOUNDARY_SEC,
          BOUNDARY_TARGETS * target
        )
        const offer = `#EXT-X-SERVER-CONTROL:CAN-SKIP-UNTIL=${this.boundarySec.toFixed(1)}`
        head.push(offer)
        this.offer = `${offer}\n`
      }
    }
    // The version stands right after `#EXTM3U`.
    head.splice(1, 0, `${VERSION_TAG}${String(version)}`)
    this.head = ended(head)
  }

  private take(lines: string[]): void {
    for (const raw of lines) {
      const line = raw.trim()
      if (line === '') continue
      if (line === '#EXT-X-ENDLIST') {
        this.closed = true
        continue
      }
      this.pending.push(line)
      if (!line.startsWith('#')) this.takeSegment(this.pending.splice(0))
    }
  }

  /** Takes one segment's lines, its URI last. */
  private takeSegment(lines: string[]): void {
    let seconds = 0
    let date = ''
    let ownMap = false
    for (const line of lines) {
      if (line.startsWith('#EXTINF:')) {
        const length = Number.parseFloat(line.slice('#EXTINF:'.length))
        seconds = Number.isFinite(length) ? length : 0
      } else if (line.startsWith(DATE_TAG)) date = ended([line])
      else if (line.startsWith(MAP_TAG)) {
        ownMap = true
        this.map = ended([line])
      }
    }
    if (this.count === 0) this.firstDate = date
    this.count++
    this.dated ||= date !== ''
    this.recent.push({
      text: ended(lines),
      seconds,
      map: this.map,
      ownMap,
      dated: date !== ''
    })
    this.recentSec += seconds
    while (this.recentSec - this.recent[0].seconds >= this.boundarySec)
      this.recentSec -= this.recent.shift()!.seconds
  }
}

/**
 * Lines as text of its own. A line cut out of a body keeps the whole body in
 * memory for as long as it is held; what a join makes does not.
 */
function ended(lines: string[]): string {
  return [...lines, ''].join('\n')
}
