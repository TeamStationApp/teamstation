import { edgeScrollVelocity } from './edgeScroll'
import { isDivisionRow, ROSTER_CARD_GAP } from './rosterLayout'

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
  drop: (id: number, edge?: 'before' | 'after') => void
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
export const containsRosterPoint = (r: RosterRect, p: RosterPoint): boolean =>
  p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height

/** The longest a lift waits for a list that is still moving. */
const MOST_WAIT_MS = 220

/** Both platform adapters measure in window coordinates; tokens discard stale measures/releases. */
export class RosterGesture {
  readonly listeners = new Set<(preview: RosterPreview | null) => void>()
  readonly sources = new Map<
    string,
    {
      measure: () => Promise<RosterRect>
      clip?: () => Promise<RosterRect>
      content: unknown
    }
  >()

  private geometry: Map<
    string,
    { rect: RosterRect; clip?: () => Promise<RosterRect>; offset: number }
  > | null = null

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
  } | null = null

  preview: RosterPreview | null = null
  private publish(value: RosterPreview | null): void {
    this.preview = value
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
    this.geometryReady =
      sourceCard == null
        ? Promise.resolve()
        : (async () => {
            // Measured as the lists come to rest, not where they pass.
            const wait = Math.min(MOST_WAIT_MS, this.movingUntil - Date.now())
            if (wait > 0) {
              await new Promise(resolve => setTimeout(resolve, wait))
              if (this.active !== drag) return
            }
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
    this.end(true)
  }

  private end(restores: boolean): void {
    if (this.active != null) this.restores = restores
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
    this.end(target?.edge == null)
    if (target != null) this.targets.get(target.key)?.drop(drag.id, target.edge)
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
