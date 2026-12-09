import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import {
  type IncomingMessage,
  request as httpRequest,
  type ServerResponse
} from 'node:http'

import { upstreamFailed } from '../core/forward'
import { FAULTS } from './catalogue'

/**
 * The stream faults (`frozen-video`, `no-audio`), applied by the fault server
 * to the HLS the API answers. While one is set, every media playlist the API
 * answers has its segment and `EXT-X-MAP` URIs replaced by
 * `/__e2e/stream/<mac>/<n>/<name>`, an index into a table of the original
 * URLs (and byte ranges) and the file's own name, so the fault server sees
 * every piece the player fetches and a reader of the playlist still knows
 * each piece by its name. `<mac>` is an HMAC of `<n>` under the injector's
 * own secret: only a player handed a rewritten playlist that named `<n>`,
 * through the API's own token check, can ask for it, and no other `<n>`.
 *
 * - `frozen-video` answers the map and the first segment a playlist's player
 *   asks for, and holds every later segment unanswered, so the picture plays
 *   that one segment and stops while the page stays up;
 * - `no-audio` answers the map and every segment with every track but the
 *   video one removed at box level (`stripToVideo`), so the video's decode
 *   times stay exactly as they were.
 *
 * A playlist with no `EXT-X-MAP` (MPEG-TS segments) is forwarded as it came,
 * with a log line, so a run under the fault reads as not caught rather than as
 * a false catch. No injection path or log line carries a URL query: a
 * playlist's carries the viewer's token, a presigned segment URL its
 * signature.
 *
 * The table outlives a fault change: a sweep runs several scenarios on one
 * stack, and a run that starts or ends sets or clears the fault under the
 * others' players, so a known `<n>` is answered after a clear with its
 * original bytes, never a 404 a player would read as a frozen picture. Only
 * a real change of fault starts a new generation: what was held is answered
 * again under the new fault, cached answers and source reads in flight are
 * dropped, and a playlist reply or source read of an earlier generation is
 * never applied or recorded under the new one. A playlist's pieces live and
 * go together: each time the playlist is rewritten, or any of its pieces is
 * served, all of them are kept. They are dropped only at a fault change once
 * the playlist has gone untouched for two changes and for `idleMs` (two
 * hours, past any scenario's ceiling), so a player still reading a
 * recording never meets a 404 and the table holds only playlists in use.
 */

/** The path the stream route answers under, before its MAC and index. */
export const STREAM_ROUTE = '/__e2e/stream/'

/** A media playlist the API answers: `master.m3u8` is not one. */
export function isMediaPlaylist(path: string): boolean {
  return /^\/api\/v1\/videos\/[^/]+\/hls\/(?:index|video)\.m3u8$/.test(path)
}

/** What a rewritten playlist named, one row per `/__e2e/stream/<n>`. */
export interface StreamSource {
  kind: 'map' | 'segment'
  /** The original URL, its query (a presigned signature) kept. */
  url: string
  /** A byte range of `url`, for a `single-file` playlist. */
  offset?: number
  length?: number
}

/**
 * Rewrites a media playlist's map and segment URIs to `/__e2e/stream/<n>/<name>`,
 * `assign` giving each source its `<n>` and `<name>` its file's own name (a
 * reader of the playlist still knows `init.mp4` from `seg000012.m4s`; the
 * route ignores it), with every byte range dropped (each range becomes a
 * source of its own), or null when it has no `EXT-X-MAP`. Relative URIs are
 * resolved against `base`.
 */
export function rewritePlaylist(
  body: string,
  base: string,
  assign: (source: StreamSource, map?: number) => number,
  route: (n: number) => string = n => `${STREAM_ROUTE}${n}`
): { text: string; segments: number } | null {
  const lines = body.split('\n')
  if (!lines.some(line => line.trim().startsWith('#EXT-X-MAP:'))) return null
  /** A source's URI: its `<n>`, then its file's name, never its query. */
  const uriOf = (n: number, url: string): string => {
    const name = new URL(url).pathname.split('/').pop() ?? ''
    return `${route(n)}/${name === '' ? 'source' : name}`
  }
  /** Where each URL's last range ended, for a range with no `@<offset>`. */
  const ends = new Map<string, number>()
  let range: { length: number; offset?: number } | undefined
  let map: number | undefined
  let segments = 0
  const out: string[] = []
  /** A range's offset and length; one with no offset starts where the URL's last ended. */
  const ranged = (
    url: string,
    given: { length: number; offset?: number } | undefined
  ): Pick<StreamSource, 'offset' | 'length'> => {
    if (given == null) return {}
    const offset = given.offset ?? ends.get(url) ?? 0
    ends.set(url, offset + given.length)
    return { offset, length: given.length }
  }
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.startsWith('#EXT-X-MAP:')) {
      const uri = /URI="([^"]+)"/.exec(trimmed)?.[1]
      if (uri == null) {
        out.push(line)
        continue
      }
      const url = new URL(uri, base).href
      const byterange = /BYTERANGE="(\d+)(?:@(\d+))?"/.exec(trimmed)
      const given =
        byterange == null
          ? undefined
          : {
              length: Number(byterange[1]),
              ...(byterange[2] == null ? {} : { offset: Number(byterange[2]) })
            }
      map = assign({ kind: 'map', url, ...ranged(url, given) })
      out.push(
        trimmed
          .replace(/,?BYTERANGE="[^"]*"/, '')
          .replace(/URI="[^"]+"/, `URI="${uriOf(map, url)}"`)
          .replace('#EXT-X-MAP:,', '#EXT-X-MAP:')
      )
      continue
    }
    if (trimmed.startsWith('#EXT-X-BYTERANGE:')) {
      const [length, offset] = trimmed
        .slice('#EXT-X-BYTERANGE:'.length)
        .split('@')
      range = {
        length: Number(length),
        ...(offset == null ? {} : { offset: Number(offset) })
      }
      continue
    }
    if (trimmed === '' || trimmed.startsWith('#')) {
      out.push(line)
      continue
    }
    const url = new URL(trimmed, base).href
    const n = assign({ kind: 'segment', url, ...ranged(url, range) }, map)
    range = undefined
    segments++
    out.push(uriOf(n, url))
  }
  return { text: out.join('\n'), segments }
}

/** One ISO-BMFF box: where it starts, its whole size and its header's. */
interface Box {
  type: string
  at: number
  size: number
  header: number
}

/** The boxes between `start` and `end`, refusing one that runs past `end`. */
function boxesIn(buf: Buffer, start: number, end: number): Box[] {
  const out: Box[] = []
  let at = start
  while (at + 8 <= end) {
    let size = buf.readUInt32BE(at)
    let header = 8
    if (size === 1) {
      size = Number(buf.readBigUInt64BE(at + 8))
      header = 16
    }
    if (size === 0) size = end - at
    const type = buf.toString('latin1', at + 4, at + 8)
    if (size < header || at + size > end)
      throw new Error(`a ${type} box at ${at} runs past its parent`)
    out.push({ type, at, size, header })
    at += size
  }
  return out
}

const childrenOf = (buf: Buffer, box: Box): Box[] =>
  boxesIn(buf, box.at + box.header, box.at + box.size)

const bytesOf = (buf: Buffer, box: Box): Buffer =>
  buf.subarray(box.at, box.at + box.size)

/** A container box around `children`, its header as long as the original's. */
function rebox(type: string, header: number, children: Buffer[]): Buffer {
  const body = Buffer.concat(children)
  const head = Buffer.alloc(header)
  if (header === 16) {
    head.writeUInt32BE(1, 0)
    head.writeBigUInt64BE(BigInt(16 + body.length), 8)
  } else {
    head.writeUInt32BE(8 + body.length, 0)
  }
  head.write(type, 4, 'latin1')
  return Buffer.concat([head, body])
}

/** A full box's flags. */
const flagsOf = (buf: Buffer, box: Box): number =>
  buf.readUInt32BE(box.at + box.header) & 0xffffff

/** The track id of a `trak`, from its `tkhd`. */
function trakId(buf: Buffer, trak: Box): number | undefined {
  const tkhd = childrenOf(buf, trak).find(box => box.type === 'tkhd')
  if (tkhd == null) return undefined
  const body = tkhd.at + tkhd.header
  return buf.readUInt32BE(body + 4 + (buf[body] === 1 ? 16 : 8))
}

/** The handler of a `trak` (`vide`, `soun` …), from its `mdia`'s `hdlr`. */
function trakHandler(buf: Buffer, trak: Box): string | undefined {
  const mdia = childrenOf(buf, trak).find(box => box.type === 'mdia')
  const hdlr =
    mdia == null
      ? undefined
      : childrenOf(buf, mdia).find(box => box.type === 'hdlr')
  if (hdlr == null) return undefined
  const body = hdlr.at + hdlr.header
  return buf.toString('latin1', body + 8, body + 12)
}

/** The track id a `trex`, or a `traf`'s `tfhd`, names. */
const namedTrack = (buf: Buffer, box: Box): number =>
  buf.readUInt32BE(box.at + box.header + 4)

/** The video track's id, read from a map's (`init.mp4`'s) `moov`. */
export function videoTrackIdOf(init: Buffer): number {
  const moov = boxesIn(init, 0, init.length).find(box => box.type === 'moov')
  if (moov == null) throw new Error('the map has no moov')
  for (const trak of childrenOf(init, moov).filter(b => b.type === 'trak')) {
    const id = trakId(init, trak)
    if (trakHandler(init, trak) === 'vide' && id != null) return id
  }
  throw new Error('the map has no video trak')
}

/** A map without every track but `video`: its `trak` and `trex` kept byte for byte. */
function stripMoov(buf: Buffer, moov: Box, video: number): Buffer {
  const kids: Buffer[] = []
  let kept = 0
  for (const box of childrenOf(buf, moov)) {
    if (box.type === 'trak') {
      if (trakId(buf, box) !== video) continue
      kept++
    }
    if (box.type === 'mvex') {
      const ex = childrenOf(buf, box)
        .filter(b => b.type !== 'trex' || namedTrack(buf, b) === video)
        .map(b => bytesOf(buf, b))
      kids.push(rebox('mvex', box.header, ex))
      continue
    }
    kids.push(bytesOf(buf, box))
  }
  if (kept === 0) throw new Error(`the map has no trak ${video}`)
  return rebox('moov', moov.header, kids)
}

const BASE_DATA_OFFSET = 0x000001
const DEFAULT_BASE_IS_MOOF = 0x020000
const DATA_OFFSET = 0x000001

/**
 * A `moof` without every `traf` but the video's, its `trun` `data_offset`
 * reduced by the bytes of the `traf`s removed from this `moof`: the offset
 * counts from the `moof`'s first byte, and the `moof` shrank by that much.
 */
function stripMoof(buf: Buffer, moof: Box, video: number): Buffer {
  const kids: Buffer[] = []
  const kept: Array<{ traf: Box; at: number }> = []
  let removed = 0
  for (const box of childrenOf(buf, moof)) {
    if (box.type !== 'traf') {
      kids.push(bytesOf(buf, box))
      continue
    }
    const tfhd = childrenOf(buf, box).find(b => b.type === 'tfhd')
    if (tfhd == null) throw new Error('a traf has no tfhd')
    const track = namedTrack(buf, tfhd)
    if (track !== video) {
      removed += box.size
      continue
    }
    const flags = flagsOf(buf, tfhd)
    if ((flags & BASE_DATA_OFFSET) !== 0)
      throw new Error(`track ${track}'s tfhd has base-data-offset-present`)
    if ((flags & DEFAULT_BASE_IS_MOOF) === 0)
      throw new Error(`track ${track}'s tfhd lacks default-base-is-moof`)
    for (const trun of childrenOf(buf, box).filter(b => b.type === 'trun'))
      if ((flagsOf(buf, trun) & DATA_OFFSET) === 0)
        throw new Error(`track ${track}'s trun lacks data-offset-present`)
    kept.push({ traf: box, at: kids.length })
    kids.push(Buffer.from(bytesOf(buf, box)))
  }
  if (kept.length === 0) throw new Error(`a moof has no traf of track ${video}`)
  for (const { traf, at } of kept) {
    const copy = kids[at]
    for (const trun of boxesIn(copy, traf.header, copy.length)) {
      if (trun.type !== 'trun') continue
      const offset = trun.at + trun.header + 8
      copy.writeInt32BE(copy.readInt32BE(offset) - removed, offset)
    }
  }
  return rebox('moof', moof.header, kids)
}

/**
 * `bytes` (a map, or a segment or a byte-range slice of one) with every track
 * but `videoTrackId` removed at box level, its video boxes byte for byte but
 * for each `trun`'s `data_offset`. A segment loses every `sidx`; `styp` and
 * `mdat` stay as they came. Throws when it cannot strip safely: a kept `tfhd`
 * with an absolute base offset or without `default-base-is-moof`, or a kept
 * `trun` without its own data offset.
 */
export function stripToVideo(bytes: Buffer, videoTrackId: number): Buffer {
  const top = boxesIn(bytes, 0, bytes.length)
  if (top.some(box => box.type === 'moov')) {
    return Buffer.concat(
      top.map(box =>
        box.type === 'moov'
          ? stripMoov(bytes, box, videoTrackId)
          : bytesOf(bytes, box)
      )
    )
  }
  if (!top.some(box => box.type === 'moof'))
    throw new Error('neither a map (moov) nor a segment (moof)')
  return Buffer.concat(
    top
      .filter(box => box.type !== 'sidx')
      .map(box =>
        box.type === 'moof'
          ? stripMoof(bytes, box, videoTrackId)
          : bytesOf(bytes, box)
      )
  )
}

/** A source's key in the table: one `<n>` per kind, URL and range. */
const keyOf = (source: StreamSource): string =>
  [source.kind, source.url, source.offset, source.length].join(' ')

/** A row of the injector's table: a source, its playlist and its map. */
interface Row extends StreamSource {
  /** The playlist's path, without its query. */
  playlist: string
  /** The `<n>` of the map in effect for a segment. */
  map?: number
  /** The map's video track, once read (`no-audio`). */
  videoTrackId?: number
  /** Every playlist path that named it: it lives while any of them does. */
  playlists: Set<string>
}

/** How long a playlist untouched across two fault changes keeps its pieces. */
export const STREAM_IDLE_MS = 2 * 60 * 60_000

/** What `/__e2e/stream/<mac>/<n>` answers. */
interface Answer {
  status: number
  body: Buffer
  type: string
  /** Whether the fault changed the bytes (`no-audio`'s strip). */
  altered?: boolean
}

export interface StreamInjectorOptions {
  /** The API, as the proxy forwards to it. */
  target: string
  /** The proxy's injections, for what the stream route answers. */
  injections: () => Array<{ at: number; fault: string; path: string }>
  /** The fault server's log. */
  log?: (line: string) => void
  /** Reads a source; `fetch` by default (tests use loopback servers either way). */
  fetch?: typeof fetch
  /** `STREAM_IDLE_MS` by default. */
  idleMs?: number
  /** The clock playlists are touched by; `Date.now` by default. */
  now?: () => number
}

/**
 * The stream injector the fault server hands its proxy as `stream`, and whose
 * `serve` answers `/__e2e/stream/<mac>/<n>`.
 */
export class StreamInjector {
  /** The key of each `<n>`'s MAC. */
  private readonly secret = randomBytes(32)
  private fault: string | null = null
  /** Bumped at each real change of fault: what an earlier one began is dropped. */
  private generation = 0
  private aborts = new AbortController()
  private readonly rows = new Map<number, Row>()
  private next = 0
  private readonly keys = new Map<string, number>()
  /** Per playlist path, the generation and time it was last rewritten or served from. */
  private readonly touched = new Map<
    string,
    { generation: number; at: number }
  >()

  private readonly cache = new Map<number, Promise<Answer>>()
  /** Per playlist path, the one segment `frozen-video` answers. */
  private readonly first = new Map<string, number>()
  /** The segments `frozen-video` holds, each with its request and `<n>`. */
  private readonly held = new Map<
    ServerResponse,
    { req: IncomingMessage; n: number }
  >()

  private readonly target: URL
  private readonly log: (line: string) => void
  private readonly fetch: typeof fetch

  constructor(private readonly options: StreamInjectorOptions) {
    this.target = new URL(options.target)
    this.log = options.log ?? console.log
    this.fetch = options.fetch ?? fetch
  }

  /** How many sources the table holds. */
  get size(): number {
    return this.rows.size
  }

  /** The route a rewritten playlist names for `<n>`, before the file's name. */
  uri(n: number): string {
    return `${STREAM_ROUTE}${this.mac(n)}/${n}`
  }

  private mac(n: number): string {
    return createHmac('sha256', this.secret)
      .update(String(n))
      .digest('hex')
      .slice(0, 32)
  }

  /** Whether `given` is `<n>`'s MAC, compared in constant time. */
  private macOk(n: number, given: string): boolean {
    const want = Buffer.from(this.mac(n))
    const got = Buffer.from(given)
    return got.length === want.length && timingSafeEqual(got, want)
  }

  /**
   * Told of every fault set, the same one again included. Only a real change
   * starts a new generation: source reads in flight stop, the cache and
   * `frozen-video`'s first segments go, and each held segment is answered
   * again under the new fault. A playlist untouched for two changes and
   * for `idleMs` goes, with every piece no live playlist still names.
   */
  setFault(fault: string | null): void {
    if (fault === this.fault) return
    this.fault = fault
    this.generation++
    const now = (this.options.now ?? Date.now)()
    const idleMs = this.options.idleMs ?? STREAM_IDLE_MS
    for (const [playlist, last] of this.touched)
      if (last.generation < this.generation - 1 && now - last.at >= idleMs)
        this.touched.delete(playlist)
    for (const [n, row] of this.rows) {
      if ([...row.playlists].some(path => this.touched.has(path))) continue
      this.rows.delete(n)
      this.keys.delete(keyOf(row))
    }
    this.aborts.abort()
    this.aborts = new AbortController()
    this.cache.clear()
    this.first.clear()
    const held = [...this.held]
    this.held.clear()
    for (const [res, { req, n }] of held) this.serve(req, res, n, this.mac(n))
  }

  /**
   * The proxy's hook: takes a media playlist's `GET` while a stream fault is
   * set, answering true; anything else is the proxy's, answering false.
   */
  answer(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    fault: string,
    record: (path: string) => void
  ): boolean {
    if (FAULTS[fault]?.how !== 'stream' || !isMediaPlaylist(path)) return false
    this.setFault(fault)
    const generation = this.generation
    const headers = {
      ...req.headers,
      host: req.headers.host ?? this.target.host
    }
    delete headers['accept-encoding']
    const upstream = httpRequest(
      {
        host: this.target.hostname,
        port: this.target.port,
        method: 'GET',
        path: req.url,
        headers,
        agent: false
      },
      reply => {
        const chunks: Buffer[] = []
        reply.on('error', () => {
          upstreamFailed(res)
        })
        reply.on('data', (chunk: Buffer) => chunks.push(chunk))
        reply.on('end', () => {
          const body = Buffer.concat(chunks)
          const status = reply.statusCode ?? 502
          const out: Record<string, unknown> = { ...reply.headers }
          delete out['transfer-encoding']
          // The fault changed while the API answered: the reply is the API's own.
          if (generation !== this.generation) {
            res.writeHead(status, { ...out, 'content-length': body.length })
            res.end(body)
            this.log(`stream ${fault} dropped a stale playlist ${path}`)
            return
          }
          const text = body.toString()
          const isJson = String(reply.headers['content-type']).includes('json')
          const rewritten =
            status !== 200 || isJson || !text.startsWith('#EXTM3U')
              ? undefined
              : rewritePlaylist(
                  text,
                  new URL(req.url ?? path, this.target).href,
                  (source, map) => this.assign(source, path, map),
                  n => this.uri(n)
                )
          if (rewritten == null) {
            if (status === 200 && !isJson && text.startsWith('#EXTM3U'))
              this.log(`stream ${fault} cannot apply ${path}: no EXT-X-MAP`)
            res.writeHead(status, { ...out, 'content-length': body.length })
            res.end(body)
            return
          }
          const answer = Buffer.from(rewritten.text)
          delete out.etag
          delete out['last-modified']
          res.writeHead(200, {
            ...out,
            'content-length': answer.length,
            'cache-control': 'no-store'
          })
          res.end(answer)
          record(path)
          this.log(`stream ${fault} playlist ${path} ${rewritten.segments}`)
        })
      }
    )
    upstream.on('error', () => {
      upstreamFailed(res)
    })
    upstream.end()
    req.resume()
    return true
  }

  /**
   * Answers `/__e2e/stream/<mac>/<n>`, a source a rewritten playlist named:
   * under no stream fault, its original bytes. A `<mac>` that is not `<n>`'s
   * is a 404, as is a row the table has dropped.
   */
  serve(
    req: IncomingMessage,
    res: ServerResponse,
    n: number,
    mac: string
  ): void {
    req.resume()
    const fault = this.fault ?? 'none'
    const generation = this.generation
    const row = this.macOk(n, mac) ? this.rows.get(n) : undefined
    if (row == null) {
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end(`no stream source ${n}\n`)
      this.log(`stream ${fault} unknown ${n}`)
      return
    }
    this.keep(row)
    const path = `${STREAM_ROUTE}${n}`
    if (fault === 'frozen-video' && row.kind === 'segment') {
      const first = this.first.get(row.playlist)
      if (first == null) this.first.set(row.playlist, n)
      else if (first !== n) {
        this.held.set(res, { req, n })
        res.once('close', () => this.held.delete(res))
        this.record(fault, path)
        this.log(`stream ${fault} held ${n}`)
        return
      }
    }
    // Begun under an earlier fault: answered again under the one set now.
    const again = (): boolean => {
      if (generation === this.generation) return false
      this.serve(req, res, n, mac)
      return true
    }
    this.load(n, fault).then(
      answer => {
        if (again()) return
        if (answer.status !== 200) {
          res.writeHead(answer.status, { 'content-type': answer.type })
          res.end(answer.body)
          this.log(`stream ${fault} upstream ${n} answered ${answer.status}`)
          return
        }
        res.writeHead(200, {
          'content-type': answer.type,
          'content-length': answer.body.length,
          'cache-control': 'no-store'
        })
        res.end(answer.body)
        // Only what the fault changed is an injection: an original answer is not.
        if (answer.altered === true) this.record(fault, path)
        this.log(
          `stream ${fault} served ${n}${answer.altered === true ? ' stripped' : ''}`
        )
      },
      (error: unknown) => {
        if (again()) return
        upstreamFailed(res)
        this.log(
          `stream ${fault} upstream ${n}: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    )
  }

  private record(fault: string, path: string): void {
    this.options.injections().push({ at: Date.now(), fault, path })
  }

  private assign(source: StreamSource, playlist: string, map?: number): number {
    const key = keyOf(source)
    this.touch(playlist)
    const known = this.keys.get(key)
    const row = known == null ? undefined : this.rows.get(known)
    if (known != null && row != null) {
      row.playlists.add(playlist)
      return known
    }
    const n = this.next++
    this.rows.set(n, {
      ...source,
      playlist,
      ...(map == null ? {} : { map }),
      playlists: new Set([playlist])
    })
    this.keys.set(key, n)
    return n
  }

  /** Source `n`'s answer, once per `<n>`: under `no-audio`, stripped. */
  private async load(n: number, fault: string): Promise<Answer> {
    const cached = this.cache.get(n)
    if (cached != null) return await cached
    const loading = this.loadOnce(n, fault)
    this.cache.set(n, loading)
    // A later generation's read of the same <n> is not this one's to drop.
    const drop = (): void => {
      if (this.cache.get(n) === loading) this.cache.delete(n)
    }
    try {
      const answer = await loading
      if (answer.status !== 200) drop()
      return answer
    } catch (error) {
      drop()
      throw error
    }
  }

  /** Keeps every piece of each playlist that named `row`: a player of it may ask for any. */
  private keep(row: Row): void {
    for (const playlist of row.playlists) this.touch(playlist)
  }

  private touch(playlist: string): void {
    this.touched.set(playlist, {
      generation: this.generation,
      at: (this.options.now ?? Date.now)()
    })
  }

  private async loadOnce(n: number, fault: string): Promise<Answer> {
    const row = this.rows.get(n)
    if (row == null) throw new Error(`source ${n} was dropped`)
    const answer = await this.slice(row)
    if (fault !== 'no-audio' || answer.status !== 200) return answer
    try {
      if (row.kind === 'map') {
        row.videoTrackId = videoTrackIdOf(answer.body)
        return {
          ...answer,
          body: stripToVideo(answer.body, row.videoTrackId),
          altered: true
        }
      }
      const map = row.map == null ? undefined : this.rows.get(row.map)
      if (map != null && map.videoTrackId == null)
        await this.load(row.map!, fault)
      if (map?.videoTrackId == null)
        throw new Error("its map's video track is unknown")
      return {
        ...answer,
        body: stripToVideo(answer.body, map.videoTrackId),
        altered: true
      }
    } catch (error) {
      this.log(
        `stream no-audio cannot strip ${n}: ${error instanceof Error ? error.message : String(error)}`
      )
      return answer
    }
  }

  /** A source's bytes: the whole object, or its range as a whole object. */
  private async slice(row: Row): Promise<Answer> {
    const ranged = row.offset != null && row.length != null
    const reply = await this.fetch(row.url, {
      signal: this.aborts.signal,
      headers: ranged
        ? { range: `bytes=${row.offset}-${row.offset! + row.length! - 1}` }
        : {}
    })
    const body = Buffer.from(await reply.arrayBuffer())
    const type = reply.headers.get('content-type') ?? 'application/octet-stream'
    if (reply.status !== 200 && reply.status !== 206)
      return { status: reply.status, body, type }
    if (!ranged) return { status: 200, body, type }
    const offset = row.offset!
    const length = row.length!
    if (reply.status === 206) {
      if (body.length !== length)
        throw new Error(`a ${body.length}-byte range, wanted ${length}`)
      return { status: 200, body, type }
    }
    if (body.length < offset + length)
      throw new Error(
        `a ${body.length}-byte object, wanted ${length} bytes at ${offset}`
      )
    return { status: 200, body: body.subarray(offset, offset + length), type }
  }
}
