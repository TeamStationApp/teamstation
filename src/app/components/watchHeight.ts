/** What hears each view's height, as the browser lays it out. */
const watched = new Map<Element, (height: number) => void>()
let watcher: ResizeObserver | undefined

/**
 * On the web, tells a view's height as each frame lays it out, before the
 * frame is painted, until the function it answers is called. One observer
 * serves every view: a long list has hundreds of them.
 */
export function watchHeight(
  node: Element,
  hear: (height: number) => void
): () => void {
  watcher ??= new ResizeObserver(entries => {
    for (const { target, borderBoxSize, contentRect } of entries)
      watched.get(target)?.(borderBoxSize?.[0]?.blockSize ?? contentRect.height)
  })
  watched.set(node, hear)
  watcher.observe(node, { box: 'border-box' })
  return () => {
    watched.delete(node)
    watcher?.unobserve(node)
    if (watched.size > 0) return
    watcher?.disconnect()
    watcher = undefined
  }
}
