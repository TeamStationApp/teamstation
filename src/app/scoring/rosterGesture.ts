import { edgeScrollVelocity } from './edgeScroll'
import { isDivisionRow, ROSTER_CARD_GAP, ROSTER_SLOT_MS } from './rosterLayout'

export interface RosterPoint {
  x: number
  y: number
}
export interface RosterRect extends RosterPoint {
  width: number
  height: number
}
export interface RosterTarget {
  measure: () => Promise<RosterRect>
  /** Takes the card; `false` when it refused it, so the card goes back. */
  drop: (id: number, edge?: 'before' | 'after') => unknown
  insertion?: 'row' | 'end'
  clip?: () => Promise<RosterRect>
  /** Placed at a fixed spot: a lifted card's closing slot never moves it. */
  fixed?: boolean
}
export interface RosterScroll {
  measure: () => Promise<RosterRect>
  scroll: (delta: number) => void
  offset?: () => number
  /**
   * `band`, the default: a list stepped a little each tick while the dragged
   * point is in a band at its top or bottom. `past`: a page, given a speed
   * (`setVelocity`) from the point's place against its edges, at or past
   * them, which it applies itself, every frame.
   */
  edge?: 'band' | 'past'
  /** A `past` scroll's speed, in px a second; upward is negative. */
  setVelocity?: (pxPerSecond: number) => void
}
export interface RosterPreview extends RosterPoint {
  label: string
  source?: string
  cardRect?: RosterRect
  grab?: RosterPoint
  target?: string
  edge?: 'before' | 'after'
}
/** A card let go with no drop, on its way back to its place. */
export interface RosterReturn {
  id: number
  source: string
  /** Its place in the window, once its list has settled. */
  home: RosterRect
  /** How far its list had scrolled when `home` was worked out. */
  offset: number
  /** Whether its list shows that place, or has scrolled it out of view. */
  inView: boolean
}

/**
 * Whether a card let go cross-fades to its place in place of travelling
 * there: under Reduce Motion, or where its list has scrolled the place away.
 */
export const rosterReturnFades = (
  card: RosterReturn,
  reduced: boolean
): boolean => reduced || !card.inView

type RosterGeometry = Map<
  string,
  { rect: RosterRect; clip?: () => Promise<RosterRect>; offset: number }
>
/** Where everything stands once a drag that left the places alone is over. */
interface RosterRest {
  source: string
  rect: RosterRect
  clip?: () => Promise<RosterRect>
  clipRect?: RosterRect
  offset: number
  geometry: RosterGeometry
  /** A target took the card: only its own place is sure to be as it was. */
  taken: boolean
}

export const containsRosterPoint = (r: RosterRect, p: RosterPoint): boolean =>
  p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height

/** The longest a lift waits for a list that is still moving. */
const MOST_WAIT_MS = 220
/** How long after a drag its list's places may still be opening again. */
const REOPEN_MS = ROSTER_SLOT_MS + 34

const within = (value: number, most: number): number =>
  Math.max(0, Math.min(most, value))

/** Both platform adapters measure in window coordinates; tokens discard stale measures/releases. */
export class RosterGesture {
  readonly listeners = new Set<(preview: RosterPreview | null) => void>()
  readonly sources = new Map<
    string,
    {
      measure: () => Promise<RosterRect>
      clip?: () => Promise<RosterRect>
      content: unknown
      /** The target in the same place, where the card is one itself. */
      target?: string
    }
  >()

  private geometry: RosterGeometry | null = null

  private geometryReady: Promise<void> = Promise.resolve()
  readonly heldListeners = new Set<(held: boolean) => void>()
  targets = new Map<string, RosterTarget>()
  scrolls = new Map<string, RosterScroll>()
  active: {
    id: number
    label: string
    start: RosterPoint
    point: RosterPoint
    moved: boolean
    source?: string
    rect?: RosterRect
    grab?: RosterPoint
    clip?: () => Promise<RosterRect>
    clipRect?: RosterRect
    /** How far the card's own list had scrolled when `rect` was measured. */
    offset?: number
  } | null = null

  preview: RosterPreview | null = null
  private publish(value: RosterPreview | null): void {
    this.preview = value
    // Held again, a card is no longer on its way back.
    if (value?.source != null && value.cardRect != null)
      this.returning.delete(value.source)
    this.notify(value)
    for (const listener of this.listeners) listener(value)
  }

  private revision = 0
  private moveRevision = 0
  constructor(
    private readonly notify: (preview: RosterPreview | null) => void
  ) {}

  private setHeld(held: boolean): void {
    for (const listener of this.heldListeners) listener(held)
    this.tellBusy()
  }

  /** Told as `busy` changes. */
  readonly busyListeners = new Set<(busy: boolean) => void>()
  /** The cards grabbed from the keyboard, by their sources. */
  private readonly grabs = new Set<string>()
  private wasBusy = false
  /**
   * Whether a card is held, by a drag or by the keyboard's grab, or is on its
   * way back to a place that has to stay where it was.
   */
  get busy(): boolean {
    return this.active != null || this.grabs.size > 0 || this.returning.size > 0
  }

  private tellBusy(): void {
    const { busy } = this
    if (busy === this.wasBusy) return
    this.wasBusy = busy
    for (const listener of this.busyListeners) listener(busy)
  }

  /** A card is grabbed from the keyboard, until the function answered. */
  grab(source: string): () => void {
    this.grabs.add(source)
    this.tellBusy()
    return () => {
      this.grabs.delete(source)
      this.tellBusy()
    }
  }

  /**
   * Whether something draws a card on its way back and calls `land` once it
   * is there (`RosterDragGroup`). Without it a card is back at once.
   */
  carries = false
  /** The cards on their way back, by source: drawn there, not in the list. */
  readonly returning = new Map<string, RosterReturn>()
  /** Told as a card starts back after its drag has ended, and as it lands. */
  readonly returnListeners = new Set<() => void>()
  private returns = 0
  private rest: RosterRest | null = null
  /** When the places the last drag closed or opened are as they were. */
  private reopenedAt = 0

  /** The card is in its place: its list draws it again. */
  land(source: string, id: number): void {
    if (this.returning.get(source)?.id !== id) return
    this.returning.delete(source)
    for (const listener of this.returnListeners) listener()
    this.tellBusy()
  }

  /** The group is going: nothing is left to carry a card back. */
  stopCarrying(): void {
    this.carries = false
    this.returning.clear()
    this.tellBusy()
  }

  /** Where everything stands after a drag that changes no place. */
  private restOf(
    drag: NonNullable<RosterGesture['active']>,
    taken: boolean
  ): RosterRest | null {
    if (drag.source == null || drag.rect == null || this.geometry == null)
      return null
    const offset = this.scrollOffset(drag.clip)
    return {
      source: drag.source,
      rect: { ...drag.rect, y: drag.rect.y - (offset - (drag.offset ?? 0)) },
      clip: drag.clip,
      clipRect: drag.clipRect,
      offset,
      taken,
      geometry: this.scrolledTo(this.geometry)
    }
  }

  /**
   * `geometry` where its lists have scrolled it to, as if measured now, so a
   * card and its targets share one scroll.
   */
  private scrolledTo(geometry: RosterRest['geometry']): RosterRest['geometry'] {
    return new Map(
      [...geometry].map(([key, { rect, clip, offset: was }]) => {
        const now = this.scrollOffset(clip)
        const y = rect.y - (now - was)
        return [key, { rect: { ...rect, y }, clip, offset: now }] as const
      })
    )
  }

  /**
   * The rect a card picked up while the last drag's places open again has at
   * rest, where that is known: where its list has scrolled it to since.
   */
  private rectAtRest(source: string, target?: string): RosterRect | undefined {
    const now = Date.now()
    if (this.rest == null || now >= this.reopenedAt || now < this.movingUntil)
      return
    const known =
      this.rest.source === source
        ? this.rest
        : this.rest.taken || target == null
          ? undefined
          : this.rest.geometry.get(target)
    if (known == null) return
    const { rect, clip, offset } = known
    return { ...rect, y: rect.y - (this.scrollOffset(clip) - offset) }
  }

  /** Starts a card back to its place, unless it never left it. */
  private sendBack(rest: RosterRest | null, moved: boolean): void {
    if (rest == null || !moved || !this.carries) return
    const { source, rect, clipRect, offset } = rest
    const middle = rect.y + rect.height / 2
    this.returning.set(source, {
      id: ++this.returns,
      source,
      home: rect,
      offset,
      inView:
        clipRect == null ||
        (middle >= clipRect.y && middle <= clipRect.y + clipRect.height)
    })
  }

  /** When the group's lists have settled, in `Date.now()` milliseconds. */
  private movingUntil = 0

  /** Told that one of the group's lists moves for `ms` from now. */
  listMoves(ms: number): void {
    this.movingUntil = Math.max(this.movingUntil, Date.now() + ms)
  }

  begin(id: number, label: string, point: RosterPoint, source?: string): void {
    this.cancel()
    const drag: NonNullable<RosterGesture['active']> = {
      id,
      label,
      start: point,
      point,
      moved: false,
      source
    }
    this.active = drag
    this.geometry = null
    const sourceCard = source == null ? undefined : this.sources.get(source)
    // A card picked up while its list opens the last one's place again is
    // held at once: where everything comes to rest is known from that drag.
    const rect =
      source == null || sourceCard == null
        ? undefined
        : this.rectAtRest(source, sourceCard.target)
    if (rect != null && sourceCard != null) {
      const { clip } = sourceCard
      const { clipRect, geometry } = this.rest!
      drag.rect = rect
      drag.clip = clip
      drag.clipRect = clip === this.rest!.clip ? clipRect : undefined
      drag.offset = this.scrollOffset(clip)
      drag.grab = {
        x: within(point.x - rect.x, rect.width),
        y: within(point.y - rect.y, rect.height)
      }
      this.geometry = this.scrolledTo(geometry)
      this.geometryReady = Promise.resolve()
      this.setHeld(true)
      this.publish(this.dragPreview(point))
      return
    }
    this.geometryReady =
      sourceCard == null
        ? Promise.resolve()
        : (async () => {
            // Measured as the lists come to rest, not where they pass.
            const wait = Math.min(
              MOST_WAIT_MS,
              Math.max(this.movingUntil, this.reopenedAt) - Date.now()
            )
            if (wait > 0) {
              await new Promise(resolve => setTimeout(resolve, wait))
              if (this.active !== drag) return
            }
            // Its list's own box is only for a way back: no lift waits for it.
            sourceCard
              .clip?.()
              .then(clipRect => {
                drag.clipRect = clipRect
              })
              .catch(() => undefined)
            const [rect, targets] = await Promise.all([
              sourceCard.measure(),
              Promise.all(
                [...this.targets].map(
                  async ([key, target]) =>
                    [
                      key,
                      {
                        rect: await target.measure(),
                        clip: target.clip,
                        offset: this.scrollOffset(target.clip)
                      }
                    ] as const
                )
              )
            ])
            if (this.active !== drag) return
            drag.rect = rect
            drag.clip = sourceCard.clip
            drag.offset = this.scrollOffset(sourceCard.clip)
            drag.grab = { x: point.x - rect.x, y: point.y - rect.y }
            this.geometry = new Map(targets)
            this.publish(this.dragPreview(drag.point))
          })().catch(() => {
            if (this.active === drag) this.cancel()
          })
    this.setHeld(true)
  }

  /**
   * Whether the last drag left its list's places as they were, so the place
   * it closed opens again: it ended with no drop, or on a target that takes
   * the card without making a place for it, as a locked lineup's slot does.
   */
  restores = false

  cancel(): void {
    this.end(true, true)
  }

  /** `goesBack`: the card was let go with no drop at all. */
  private end(restores: boolean, goesBack: boolean): void {
    const drag = this.active
    if (drag != null) {
      this.restores = restores
      this.rest = restores ? this.restOf(drag, !goesBack) : null
      this.reopenedAt = this.rest == null ? 0 : Date.now() + REOPEN_MS
      if (goesBack) this.sendBack(this.rest, drag.moved)
    }
    this.revision++
    this.active = null
    this.geometry = null
    this.stopPages()
    this.setHeld(false)
    this.publish(null)
  }

  private stopPages(): void {
    for (const scroll of this.scrolls.values())
      if (scroll.edge === 'past') scroll.setVelocity?.(0)
  }

  /**
   * How far the list a target is in has scrolled: its scroll area's, or,
   * for a target in none, the page's, which carries it as it scrolls.
   */
  private scrollOffset(clip?: () => Promise<RosterRect>): number {
    const scrolls = [...this.scrolls.values()]
    const scroll =
      scrolls.find(s => s.measure === clip) ??
      (clip == null ? scrolls.find(s => s.edge === 'past') : undefined)
    return scroll?.offset?.() ?? 0
  }

  private dragPreview(point: RosterPoint): RosterPreview {
    const drag = this.active!
    return {
      ...point,
      label: drag.label,
      source: drag.source,
      cardRect: drag.rect,
      grab: drag.grab
    }
  }

  /** The lowest division row but the one lifted, from where they all stood. */
  private lastDivisionRow(): string | undefined {
    const lifted = this.active?.rect
    if (lifted == null || this.geometry == null) return undefined
    let last: { key: string; y: number } | undefined
    for (const [key, { rect }] of this.geometry) {
      if (!isDivisionRow(key)) continue
      if (rect.x === lifted.x && rect.y === lifted.y) continue
      if (last == null || rect.y > last.y) last = { key, y: rect.y }
    }
    return last?.key
  }

  private async targetAt(
    point: RosterPoint
  ): Promise<{ key: string; edge?: 'before' | 'after' } | undefined> {
    const last = this.lastDivisionRow()
    // Each list's offset is read once per move, not once per target: a
    // page's is a read from its UI thread.
    const offsets = new Map<(() => Promise<RosterRect>) | undefined, number>()
    const offsetOf = (clip?: () => Promise<RosterRect>): number => {
      let offset = offsets.get(clip)
      if (offset == null) {
        offset = this.scrollOffset(clip)
        offsets.set(clip, offset)
      }
      return offset
    }
    const candidates = await Promise.all(
      [...this.targets].map(async ([key, target]) => {
        const frozen = this.geometry?.get(key)
        const rect =
          frozen == null
            ? await target.measure()
            : {
                ...frozen.rect,
                y: frozen.rect.y - (offsetOf(frozen.clip) - frozen.offset)
              }
        const drag = this.active
        const source =
          drag?.source == null ? undefined : this.sources.get(drag.source)
        if (
          frozen != null &&
          drag?.rect != null &&
          target.fixed !== true &&
          source?.clip === target.clip &&
          frozen.rect.y > drag.rect.y
        )
          rect.y -=
            drag.rect.height + (isDivisionRow(key) ? 0 : ROSTER_CARD_GAP)
        if (
          frozen != null &&
          drag?.rect != null &&
          source?.clip === target.clip &&
          frozen.rect.y === drag.rect.y &&
          frozen.rect.x === drag.rect.x &&
          target.insertion === 'row'
        )
          return undefined
        // Every card takes half the gap above it and half the gap below it,
        // so a release between two lineup cards or two defensive positions
        // is never lost. Anywhere below the end target, down to the bottom of
        // its list, is the end of the list: hovering it opens a gap above it,
        // so an auto-scroll at the bottom edge can carry it up past a finger
        // resting below its label. Without a list to bound it, the end target
        // is just itself. A division list has no end target: the row lifted
        // leaves its own height open below the last of the others, and that
        // room is the end of the list too.
        const below = key === last ? (drag?.rect?.height ?? 0) : 0
        const zone = {
          ...rect,
          y: rect.y - ROSTER_CARD_GAP / 2,
          height:
            target.insertion === 'end' && target.clip != null
              ? Number.POSITIVE_INFINITY
              : rect.height + ROSTER_CARD_GAP + below
        }
        const clip = target.clip == null ? zone : await target.clip()
        return containsRosterPoint(zone, point) &&
          containsRosterPoint(clip, point)
          ? {
              key,
              area: rect.width * rect.height,
              insideCard: containsRosterPoint(rect, point),
              edge:
                target.insertion == null
                  ? undefined
                  : target.insertion === 'end' ||
                      point.y < rect.y + rect.height / 2
                    ? ('before' as const)
                    : ('after' as const)
            }
          : undefined
      })
    )
    // A visible card wins over a neighbor's gap padding on compact fields.
    const hit = candidates
      .filter((c): c is NonNullable<typeof c> => c != null)
      .sort((a, b) =>
        a.insideCard === b.insideCard ? a.area - b.area : a.insideCard ? -1 : 1
      )[0]
    return hit
  }

  async move(point: RosterPoint): Promise<void> {
    const drag = this.active
    if (drag == null) return
    await this.geometryReady
    if (this.active !== drag) return
    drag.point = point
    drag.moved ||=
      Math.hypot(point.x - drag.start.x, point.y - drag.start.y) > 6
    if (!drag.moved) return
    const revision = this.revision
    const move = ++this.moveRevision
    this.publish({
      ...this.dragPreview(point),
      target: this.preview?.target,
      edge: this.preview?.edge
    })
    const target = await this.targetAt(point)
    if (revision === this.revision && move === this.moveRevision)
      this.publish({
        ...this.dragPreview(point),
        target: target?.key,
        edge: target?.edge
      })
  }

  async release(point: RosterPoint): Promise<boolean> {
    const drag = this.active
    if (drag == null) return false
    const revision = this.revision
    await this.geometryReady
    const target = drag.moved ? await this.targetAt(point) : undefined
    if (revision !== this.revision) return true
    const taker = target == null ? undefined : this.targets.get(target.key)
    const rest = this.restOf(drag, false)
    this.end(target?.edge == null, taker == null)
    if (taker?.drop(drag.id, target?.edge) === false) {
      this.restores = true
      this.rest = rest
      this.reopenedAt = Date.now() + REOPEN_MS
      this.sendBack(rest, drag.moved)
      for (const listener of this.returnListeners) listener()
      this.tellBusy()
    }
    return drag.moved
  }

  async tick(): Promise<void> {
    const drag = this.active
    if (drag?.moved !== true) return
    const revision = this.revision
    for (const scroll of this.scrolls.values()) {
      const rect = await scroll.measure()
      if (revision !== this.revision) return
      if (scroll.edge === 'past') {
        const over =
          drag.point.x >= rect.x && drag.point.x <= rect.x + rect.width
        scroll.setVelocity?.(
          over
            ? edgeScrollVelocity(drag.point.y, rect.y, rect.y + rect.height)
            : 0
        )
        continue
      }
      if (!containsRosterPoint(rect, drag.point)) continue
      const band = Math.min(36, rect.height / 4)
      const delta =
        drag.point.y < rect.y + band
          ? -18
          : drag.point.y > rect.y + rect.height - band
            ? 18
            : 0
      if (delta !== 0) scroll.scroll(delta)
    }
    if (revision === this.revision) await this.move(drag.point)
  }
}
