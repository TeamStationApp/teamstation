import type { IncomingMessage, ServerResponse } from 'node:http'

/**
 * What each live player asked of a video's playlist and was answered, as the
 * fault server saw it pass: a leased browser gives no network log, and a TV
 * or phone never does. An open game's playlist offers delta updates
 * (`src/server/media/skippablePlaylist.ts`), and only here can a scenario see
 * whether a player asks for them and what a reload costs it.
 *
 * A row names its player by family alone. The request's token, address and
 * user agent are never kept.
 */

/**
 * Whose player asked, by user agent. `safari` is every WebKit browser that is
 * not Chromium, as any browser on an iPhone or iPad is; `applecoremedia` is
 * AVPlayer itself, in the iPhone app and TeamStation TV.
 */
export type PlayerFamily =
  'chrome' | 'safari' | 'applecoremedia' | 'media3' | 'other'

/**
 * What an answer holds: every segment, or a delta update, with the date of
 * the playlist's first segment above its skip (`dated`) or without (`plain`).
 */
export type AnswerForm = 'full' | 'plain' | 'dated'

/** What one playlist answer holds. */
export interface PlaylistAnswer {
  form: AnswerForm
  /** The segments its `EXT-X-SKIP` stands in for; 0 for a full answer. */
  skipped: number
  /** The segments it lists. */
  listed: number
  /** Its length, before any compression on the way to the player. */
  bytes: number
}

export interface PlaylistRow extends PlaylistAnswer {
  /** When the request came, in ms. */
  at: number
  video: string
  player: PlayerFamily
  /** Whether it asked for a delta update. */
  asked: boolean
}

/** The rows kept; the oldest go first. */
export const MAX_PLAYLIST_ROWS = 5000

const PLAYLIST_PATH = /^\/api\/v1\/videos\/([^/]+)\/hls\/index\.m3u8$/
const DATE_TAG = '#EXT-X-PROGRAM-DATE-TIME:'
const SKIP_LINE = /^#EXT-X-SKIP:.*?SKIPPED-SEGMENTS=(\d+)/m

export function playerFamily(userAgent: string | undefined): PlayerFamily {
  const agent = userAgent ?? ''
  if (agent.includes('AppleCoreMedia')) return 'applecoremedia'
  if (/Chrom(?:e|ium)\//.test(agent)) return 'chrome'
  if (agent.includes('AppleWebKit')) return 'safari'
  if (/Media3|ExoPlayer/i.test(agent)) return 'media3'
  return 'other'
}

/** What a media playlist's text holds, or undefined for any other text. */
export function readAnswer(text: string): PlaylistAnswer | undefined {
  if (!text.startsWith('#EXTM3U')) return undefined
  const skip = SKIP_LINE.exec(text)
  const form =
    skip == null
      ? 'full'
      : text.slice(0, skip.index).includes(DATE_TAG)
        ? 'dated'
        : 'plain'
  return {
    form,
    skipped: skip == null ? 0 : Number(skip[1]),
    listed: text.match(/^#EXTINF:/gm)?.length ?? 0,
    bytes: Buffer.byteLength(text)
  }
}

export class PlaylistRecord {
  private readonly rows: PlaylistRow[] = []

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Adds a row once `res` has been sent in full, when `req` reads a video's
   * media playlist. Every other request, and a playlist that was refused,
   * unchanged (304) or cut off, is left alone.
   */
  watch(req: IncomingMessage, res: ServerResponse): void {
    if (req.method !== 'GET') return
    const url = new URL(req.url ?? '/', 'http://proxy')
    const video = PLAYLIST_PATH.exec(url.pathname)?.[1]
    if (video == null) return
    const at = this.now()
    const asked = ['YES', 'v2'].includes(
      url.searchParams.get('_HLS_skip') ?? ''
    )
    const player = playerFamily(req.headers['user-agent'])
    const sent: Buffer[] = []
    const keep = (chunk: unknown): void => {
      if (typeof chunk === 'string' || chunk instanceof Uint8Array)
        sent.push(Buffer.from(chunk as Uint8Array))
    }
    const write = res.write.bind(res) as (...args: unknown[]) => boolean
    const end = res.end.bind(res) as (...args: unknown[]) => ServerResponse
    res.write = ((...args: unknown[]) => {
      keep(args[0])
      return write(...args)
    }) as ServerResponse['write']
    res.end = ((...args: unknown[]) => {
      keep(args[0])
      return end(...args)
    }) as ServerResponse['end']
    res.once('finish', () => {
      if (res.statusCode !== 200) return
      const answer = readAnswer(Buffer.concat(sent).toString())
      if (answer != null) this.add({ at, video, player, asked, ...answer })
    })
  }

  add(row: PlaylistRow): void {
    this.rows.push(row)
    if (this.rows.length > MAX_PLAYLIST_ROWS) this.rows.shift()
  }

  /** The rows whose request came at or after `since`, oldest first. */
  since(since: number): PlaylistRow[] {
    return this.rows.filter(row => row.at >= since)
  }
}
