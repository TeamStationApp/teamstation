/** What `holdScrollAnchor` reads of an element: where its top is drawn. */
export interface AnchorElement {
  getBoundingClientRect: () => { top: number }
  /** With `yields`, an anchor taken off the page holds it no more. */
  readonly isConnected?: boolean
}

/** What `holdScrollAnchor` reads and moves of the page's scroll element. */
export interface AnchorScroller {
  scrollTop: number
  /** With `yields`, tells a page pulled back to its end from a scroll. */
  readonly scrollHeight?: number
  readonly clientHeight?: number
  /** The content, whose own and children's size changes are watched. */
  firstElementChild: (AnchorElement & { children: ArrayLike<object> }) | null
  addEventListener: (
    type: string,
    listener: () => void,
    options?: object
  ) => void
  removeEventListener: (type: string, listener: () => void) => void
}

/** A `ResizeObserver`, or a stand-in for one in a test. */
export interface AnchorObserver {
  observe: (target: object) => void
  disconnect: () => void
}

/**
 * On the web, for `ms`, moves the page's scroll offset with the content
 * above `anchor` as it grows or shrinks, so the anchor stays where it is in
 * the page's viewport: each time the page's content or a child of it changes
 * size, before the browser paints, the offset moves by `share` of how far
 * the anchor has moved in the content. A swap above the anchor that leaves
 * the page shorter would otherwise have the browser clamp the offset of a
 * page scrolled to its end frame by frame, moving everything it shows the
 * wrong way while the swap eases; held, what is above the anchor moves with
 * the swap, and what is below stays.
 *
 * `share` is 1 when the offset can take the whole change. When it cannot
 * (the page is scrolled less far than the content above will shrink), a
 * share below 1 splits it along the swap's own curve: what is above moves
 * down, the anchor and what is below move up, both from the first frame to
 * the last, rather than standing still until the offset reaches the top
 * and then all moving at once. A wheel, touch or pointer on the page lets
 * go at once, so it never fights the user. With `yields` so does any scroll
 * that moved the page since it was last left, as a key's or a flick's that
 * was under way before: the offset is read before each write, and one that
 * is neither where it was left nor pulled back to the page's end is the
 * user's. A wheel, touch or pointer that moves nothing then lets go of
 * nothing: a caller that knows of a scroll about to begin lets go itself.
 * Returns what lets go early.
 */
export function holdScrollAnchor(
  scroller: AnchorScroller,
  anchor: AnchorElement,
  {
    ms,
    share = 1,
    yields = false
  }: { ms: number; share?: number; yields?: boolean },
  observer: (onResize: () => void) => AnchorObserver,
  wait: (run: () => void, ms: number) => () => void
): () => void {
  const content = scroller.firstElementChild
  /** Where the anchor is in the content, whatever the offset. */
  const inContent = (): number =>
    anchor.getBoundingClientRect().top -
    (content?.getBoundingClientRect().top ?? 0)
  const start = inContent()
  const offset = scroller.scrollTop
  /** Where it last left the page. */
  let left = offset
  const scrolled = (): boolean => {
    const at = scroller.scrollTop
    if (Math.abs(at - left) <= 1) return false
    const { scrollHeight = Infinity, clientHeight = 0 } = scroller
    return at > left || at < scrollHeight - clientHeight - 1
  }
  let done = false
  const follow = (): void => {
    if (done) return
    if (yields && (anchor.isConnected === false || scrolled())) {
      release()
      return
    }
    const next = Math.max(0, offset + share * (inContent() - start))
    if (Math.abs(next - scroller.scrollTop) >= 0.5) scroller.scrollTop = next
    left = scroller.scrollTop
  }
  const watch = observer(follow)
  if (content != null) {
    watch.observe(content)
    for (const child of Array.from(content.children)) watch.observe(child)
  }
  const events = yields ? [] : ['wheel', 'touchstart', 'pointerdown']
  let stopTimer = (): void => {}
  const release = (): void => {
    if (done) return
    done = true
    watch.disconnect()
    stopTimer()
    for (const type of events) scroller.removeEventListener(type, release)
  }
  for (const type of events)
    scroller.addEventListener(type, release, { passive: true })
  stopTimer = wait(release, ms)
  return release
}

/**
 * The share of a change of `loss` px above the anchor that a page scrolled
 * `offset` px can take: all of it, or as much as it has above.
 */
export function anchorShare(offset: number, loss: number): number {
  return loss <= offset ? 1 : Math.max(0, offset / loss)
}
