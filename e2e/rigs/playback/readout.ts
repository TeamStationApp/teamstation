/**
 * The player's own account of each tile, from its `?debug=1` readout
 * (`useMultiCam`'s `showReadout`), as the suite reads it off the screen's
 * accessibility text:
 *
 *   1st       buf 3.2s  ready 4  at 2729.3  to 2731.0  end 5630.3  net 2  paused  ok  map hls
 *   clock 812.4s  held  ahead ≤ 30s  heard 1st  gate all-short 4.1s
 *
 * Fields between `to` and `playing`/`paused` (`end`, `net`, `seeking`, and
 * whatever the player adds there next) are skipped, and fields after the
 * stall are read by name, so a line that grows keeps parsing.
 *
 * After them, one `trace` line per tile that keeps one (`playerTrace.ts`):
 * what its player did since the newest seek, kept as it is (`Readout.trace`)
 * and never read as a tile or the clock.
 *
 *   trace 1st  -120 pause():hold 51.9 r1  +0 seek:exact 51.9 r1  +8 seeking 51.9 r1
 */
export interface TileReadout {
  name: string
  bufSec: number
  ready: number
  atSec: number
  toSec: number | null
  /**
   * The end of what the tile's element can seek to (its `end` field, or the
   * single player's `seekable a–b`), in element seconds; null when the line
   * gives none.
   */
  endSec: number | null
  playing: boolean
  stalledSec: number | null
  parked: string | null
  leftOut: boolean
}

export interface ClockReadout {
  clockSec: number
  held: boolean
  gate: string | null
}

export interface Readout {
  atMs: number
  tiles: TileReadout[]
  clock: ClockReadout | null
  /** Each tile's `trace` line, as drawn; empty when the readout keeps none. */
  trace: string[]
  /**
   * When the read was asked for, where it took long (an iPhone's tree):
   * `atMs` is the middle of the read, and the lines it carries can be
   * older than either (`READOUT_REFRESH_MS`).
   */
  askedMs?: number
}

/**
 * How old a readout's lines can be when read: the game page's own player
 * samples its readout once a second (`SinglePlayerReadout`).
 */
export const READOUT_REFRESH_MS = 1000

/** The player says it is playing, not held, on every tile it shows. */
function saysPlaying(snapshot: Readout): boolean {
  return (
    snapshot.clock?.held !== true &&
    snapshot.tiles.length > 0 &&
    snapshot.tiles.every(tile => tile.playing)
  )
}

/**
 * When the player itself first said it was playing after a release at
 * `releaseAtMs`, from its readout's snapshots: between the last read that
 * said it was not (within `earlyWithinMs` of the release: the first reads
 * can still show the old place playing, before the grid holds for the new
 * one) and the first after it that said it was. `startMs` is the earliest
 * that last held read can date its lines: no later than its stamp, nor
 * than when it was asked less `READOUT_REFRESH_MS`, so the probe's own
 * pace is never blamed on the player; undefined with no snapshots, null
 * when none said playing. `heldUntilMs` and `playingByMs` are the span,
 * for the notes.
 */
export function readoutStart(
  snapshots: readonly Readout[],
  releaseAtMs: number,
  earlyWithinMs: number
): {
  startMs: number | null | undefined
  heldUntilMs: number
  playingByMs: number | null
} {
  let lastNot = -1
  snapshots.forEach((snapshot, index) => {
    if (!saysPlaying(snapshot) && snapshot.atMs <= releaseAtMs + earlyWithinMs)
      lastNot = index
  })
  const firstPlaying = snapshots.findIndex(
    (snapshot, index) => index > lastNot && saysPlaying(snapshot)
  )
  const held = firstPlaying <= 0 ? null : snapshots[firstPlaying - 1]
  const heldUntilMs =
    held == null
      ? 0
      : Math.min(
          held.atMs,
          held.askedMs == null ? held.atMs : held.askedMs - READOUT_REFRESH_MS
        ) - releaseAtMs
  const playingByMs =
    firstPlaying < 0 ? null : snapshots[firstPlaying].atMs - releaseAtMs
  return {
    startMs:
      snapshots.length === 0
        ? undefined
        : firstPlaying < 0
          ? null
          : Math.max(0, Math.round(heldUntilMs)),
    heldUntilMs,
    playingByMs
  }
}

const TILE =
  /^(.*?)\s+buf (-?[0-9.]+)s\s+ready (\d)\s+at (-?[0-9.]+)\s+to (-?[0-9.]+|—)(?:\s+(?!playing\b|paused\b)\S+)*\s+(playing|paused)\s+(ok|stalled (-?[0-9.]+)s)(.*)$/
const CLOCK = /^clock (-?[0-9.]+)s\s+(playing|held)(.*)$/
/**
 * The game page's own player's first line (`SinglePlayerReadout`'s
 * `describeMedia`): `playing ready 4 net 2 at 29.1 seekable 0.0–5630.3 buf
 * 24.3–96.0`, the element's own position after `at`.
 */
const SINGLE =
  /^(playing|paused) ready (\d+) net \S+(?: seeking)? at (-?[0-9.]+) seekable \S+ buf (?:-?[0-9.]+–(-?[0-9.]+)|—)/

/** Whether a line is a tile's `trace` line (`playerTrace.ts` `traceLine`). */
function isTrace(line: string): boolean {
  return line.startsWith('trace ')
}

/** The name a single player's readout is judged under. */
export const SINGLE_PLAYER = 'player'

/**
 * The readout's lines among the screen's text: the grid's tiles and clock,
 * its tiles' `trace` lines, and the game page's own player's first line,
 * which says where its element is. Safari on an iPhone draws that player's
 * readout over its counter, so there the element's position is what can be
 * judged. The trace lines are drawn as one text, a line each, so each text
 * is read line by line.
 */
export function readoutLines(texts: string[]): string[] {
  return texts
    .flatMap(text => text.split('\n'))
    .filter(
      text =>
        / buf -?[0-9.]+s {2}ready /.test(text) ||
        /^clock -?[0-9.]+s /.test(text) ||
        isTrace(text.trim()) ||
        SINGLE.test(text.trim())
    )
}

/**
 * The take's length as the player itself reports it: a tile's `end` field,
 * or the end of the single player's seekable range. The longest one shown;
 * null when no readout line gives a length above zero.
 */
export function readoutEnd(texts: string[]): number | null {
  let longest: number | null = null
  for (const line of readoutLines(texts).map(text => text.trim())) {
    // A trace's numbers are where its player went, not how long the take is.
    if (isTrace(line)) continue
    const found = TILE.test(line)
      ? /\send (\d+(?:\.\d+)?)\b/.exec(line)
      : /\bseekable -?[0-9.]+–(\d+(?:\.\d+)?)\b/.exec(line)
    const sec = found == null ? 0 : Number(found[1])
    if (sec > 0 && (longest == null || sec > longest)) longest = sec
  }
  return longest
}

/**
 * One snapshot of the readout's lines; lines that are not readout lines are
 * ignored. The game page's own player is a tile of its own, `SINGLE_PLAYER`,
 * only where no grid tile is on screen: under a full-screen grid it is the
 * page's player, waiting, not what is playing.
 */
export function parseReadout(lines: string[], atMs: number): Readout {
  const tiles: TileReadout[] = []
  const single: TileReadout[] = []
  let clock: ClockReadout | null = null
  const trace: string[] = []
  for (const raw of lines) {
    const line = raw.trim()
    // Before anything else: a trace's entries are never a tile or the clock.
    if (isTrace(line)) {
      trace.push(line)
      continue
    }
    const own = SINGLE.exec(line)
    if (own != null) {
      const atSec = Number(own[3])
      single.push({
        name: SINGLE_PLAYER,
        bufSec: own[4] == null ? 0 : Math.max(0, Number(own[4]) - atSec),
        ready: Number(own[2]),
        atSec,
        toSec: null,
        endSec: numberOr(/\bseekable -?[0-9.]+–(-?[0-9.]+)/.exec(line)?.[1]),
        playing: own[1] === 'playing',
        stalledSec: null,
        parked: null,
        leftOut: false
      })
      continue
    }
    const tile = TILE.exec(line)
    if (tile != null) {
      const rest = tile[9]
      tiles.push({
        name: tile[1].trim(),
        bufSec: Number(tile[2]),
        ready: Number(tile[3]),
        atSec: Number(tile[4]),
        toSec: tile[5] === '—' ? null : Number(tile[5]),
        // Read after the name, so a name cannot pass for the field.
        endSec: numberOr(
          /\send (-?[0-9.]+)(?=\s|$)/.exec(line.slice(tile[1].length))?.[1]
        ),
        playing: tile[6] === 'playing',
        stalledSec: tile[8] == null ? null : Number(tile[8]),
        parked: /parked (\S+)/.exec(rest)?.[1] ?? null,
        leftOut: rest.includes('left out')
      })
      continue
    }
    const held = CLOCK.exec(line)
    if (held != null) {
      clock = {
        clockSec: Number(held[1]),
        held: held[2] === 'held',
        gate: /gate (.+)$/.exec(held[3])?.[1].trim() ?? null
      }
    }
  }
  return {
    atMs,
    tiles: tiles.length > 0 ? tiles : single.slice(0, 1),
    clock,
    trace
  }
}

/** A number field's text as a number; null when absent or not a number. */
function numberOr(text: string | undefined): number | null {
  const value = text == null ? NaN : Number(text)
  return Number.isFinite(value) ? value : null
}

/**
 * The live bar's end, in the take's clock seconds, from one snapshot: the
 * clock stands for each tile's `to` (where the clock points the element;
 * while held after a scrub, the clock is drawn at the target whatever the
 * element says), so a tile's seekable end lies `end − to` past the clock.
 * A tile whose `to` is `—` is not on the take's clock (the bar leaves it out
 * of its end too), nor is the page's single player: both are left out. The
 * furthest across the tiles left; null without a clock or any such tile's
 * `end`.
 */
export function liveEdgeSec(snapshot: Readout): number | null {
  if (snapshot.clock == null) return null
  let ahead: number | null = null
  for (const tile of snapshot.tiles) {
    if (tile.endSec == null || tile.toSec == null) continue
    const past = tile.endSec - tile.toSec
    if (ahead == null || past > ahead) ahead = past
  }
  return ahead == null ? null : snapshot.clock.clockSec + ahead
}

export interface ReadoutRules {
  /** A tile whose position stands still longer than this, while meant to play, froze. */
  freezeMs: number
  /** Slower than this fraction of real time over the window is a stutter. */
  minRate: number
}

/**
 * The readout is redrawn once a second, on the grid's watchdog tick, and that
 * tick is late whenever the page is busy — so two reads more than a second
 * apart can show the same position over a picture that never stopped. It
 * judges only what it can see: a stall of several seconds, and the rate over
 * the whole window. Short freezes are the screenshots', the counter's and the
 * webcam's to find.
 */
export const READOUT_RULES: ReadoutRules = { freezeMs: 2500, minRate: 0.9 }

export interface ReadoutVerdict {
  /** Per tile: how far its position moved per real second, as a fraction of 1. */
  rates: Record<string, number | null>
  freezes: Array<{ tile: string; fromMs: number; toMs: number }>
  heldMs: number
  pass: boolean
  reasons: string[]
}

/** How old the readout can be when read. */
export const STALE_MS = 1000

/**
 * Judges a play window from readout snapshots. A tile froze when its `at`
 * stood still for longer than `freezeMs`; the grid stuttered when two reads
 * in a row found it held, or when a tile moved at less than `minRate` of real
 * time. The viewer never
 * pauses inside a play window, so a paused tile is no excuse.
 */
export function judgeReadout(
  window: Readout[],
  rules: ReadoutRules = READOUT_RULES,
  afterSeek = false
): ReadoutVerdict {
  // The readout is up to a second old when read: reads in the window's first
  // second that still find the grid held are the landing it had not caught up
  // with yet — a scrub's old place, which would read as playing backwards —
  // and not playback. A fast seek may never redraw while held, so after a
  // known seek the playing readout has the same freshness delay. A hold or
  // backwards movement past that first second is still judged.
  const staleUntil = (window[0]?.atMs ?? 0) + STALE_MS
  let lead = 0
  while (lead < window.length - 2 && window[lead].atMs < staleUntil) {
    if (!afterSeek && window[lead].clock?.held !== true) break
    lead += 1
  }
  const snapshots = window.slice(lead)
  const reasons: string[] = []
  const names = [...new Set(snapshots.flatMap(s => s.tiles.map(t => t.name)))]
  const rates: Record<string, number | null> = {}
  const freezes: ReadoutVerdict['freezes'] = []
  for (const name of names) {
    const series = snapshots
      .map(s => ({ atMs: s.atMs, tile: s.tiles.find(t => t.name === name) }))
      .filter((s): s is { atMs: number; tile: TileReadout } => s.tile != null)
    const first = series[0]
    const last = series[series.length - 1]
    rates[name] =
      series.length >= 2 && last.atMs > first.atMs
        ? (last.tile.atSec - first.tile.atSec) /
          ((last.atMs - first.atMs) / 1000)
        : null
    let stillFrom: number | null = null
    for (let i = 1; i < series.length; i++) {
      const same = series[i].tile.atSec === series[i - 1].tile.atSec
      if (same) stillFrom ??= series[i - 1].atMs
      if ((!same || i === series.length - 1) && stillFrom != null) {
        const toMs = same ? series[i].atMs : series[i - 1].atMs
        if (toMs - stillFrom > rules.freezeMs)
          freezes.push({ tile: name, fromMs: stillFrom, toMs })
        stillFrom = null
      }
    }
    // The readout's position is up to a second old when read, at either end
    // of the window: a second's worth of the rate is that, not playback.
    const rate = rates[name]
    const span = series.length >= 2 ? last.atMs - first.atMs : 0
    const allowed = span > 0 ? rules.minRate - 1000 / span : rules.minRate
    if (rate != null && rate < allowed) {
      reasons.push(`${name} moved at ${rate.toFixed(2)}× real time`)
    }
  }
  for (const freeze of freezes) {
    reasons.push(
      `${freeze.tile} stood still for ${freeze.toMs - freeze.fromMs} ms`
    )
  }
  // Held across two reads in a row, so that one late redraw is not a hold.
  let heldMs = 0
  for (let i = 1; i < snapshots.length; i++) {
    if (
      snapshots[i - 1].clock?.held === true &&
      snapshots[i].clock?.held === true
    )
      heldMs += snapshots[i].atMs - snapshots[i - 1].atMs
  }
  if (heldMs > 0) reasons.push(`the grid held for ${heldMs} ms`)
  if (names.length === 0) reasons.push('no readout lines')
  return { rates, freezes, heldMs, pass: reasons.length === 0, reasons }
}
