import { LegendList, type LegendListRef } from '@legendapp/list/react-native'
import React, { useLayoutEffect, useMemo, useRef } from 'react'
import { View } from 'react-native'

import type { PagedListProps } from './pagedListProps'
import { usePageScroll } from './pageScroll'
import { holdScrollAnchoring } from './scrollAnchoring'
import { usePagedFollow } from './usePagedFollow'

export type { PagedListProps }

/**
 * Legend List sorts its rows' containers into reading order, by moving them
 * with `moveBefore` where the browser has it, which keeps the focus. Where it
 * has not, a move takes the focus from a field in the row (a note being
 * typed). Given this, a row holding the focus stays where it is until the
 * focus leaves it, and the next sort puts it in its place.
 */
function keepFocusWhileSorting(box: HTMLElement): boolean {
  const parent = box.querySelector<HTMLElement>(
    '.legend-list-content-container > div'
  )
  if (parent == null) return false
  if ('moveBefore' in parent) return true
  Object.defineProperty(parent, 'moveBefore', {
    configurable: true,
    value(node: Node, before: Node | null): void {
      if (node.contains(document.activeElement)) return
      parent.insertBefore(node, before)
    }
  })
  return true
}

/** Watches a row's container until what it answers is called. */
type WatchRow = (container: HTMLElement, key: string) => () => void

/**
 * Tells Legend List of a row that shrank in the frame it did. Its browser
 * build measures a shrink of more than a pixel again in the next frame, and
 * misses the one that frame brings, so a row that collapses would move those
 * below it on every second frame. Growth, and a row's first height, it
 * applies at once itself.
 */
function shrinksOf(list: React.RefObject<LegendListRef | null>): WatchRow {
  const rows = new Map<Element, { key: string; height?: number }>()
  let observer: ResizeObserver | undefined
  return (container, key) => {
    observer ??= new ResizeObserver(entries => {
      for (const { target } of entries) {
        const row = rows.get(target)
        if (row == null) continue
        const { width, height } = target.getBoundingClientRect()
        const last = row.height
        row.height = height
        if (last != null && height < last - 1)
          list.current?.setItemSize(row.key, { width, height })
      }
    })
    rows.set(container, { key })
    observer.observe(container)
    return () => {
      rows.delete(container)
      observer?.unobserve(container)
    }
  }
}

/** A row whose container, its parent, is watched while it is drawn. */
function CollapsingRow({
  id,
  watch,
  children
}: {
  id: string
  watch: WatchRow
  children: React.ReactElement
}): React.ReactElement {
  const box = useRef<React.ComponentRef<typeof View>>(null)
  useLayoutEffect(() => {
    const container = (box.current as unknown as HTMLElement | null)
      ?.parentElement
    return container == null ? undefined : watch(container, id)
  }, [id, watch])
  return <View ref={box}>{children}</View>
}

/**
 * A list that is a block in its page: as tall as all its rows, drawing only
 * those near the screen, following the page's scroller. The browser's half;
 * Legend List follows a node it is given and allows for what is above it.
 */
export function PagedList<T>(props: PagedListProps<T>): React.ReactElement {
  const { width, onStartReached, rowsCollapse = false, keyOf } = props
  const source = usePageScroll()
  const { element } = source
  const box = useRef<React.ComponentRef<typeof View>>(null)
  const follow = usePagedFollow(
    props,
    source,
    () => {
      const node = box.current as unknown as HTMLElement | null
      if (node?.parentElement == null) return undefined
      return (
        node.getBoundingClientRect().top -
        node.parentElement.getBoundingClientRect().top
      )
      // The list mounts with the node, and until then has no rows to report.
    },
    element
  )
  const hasStart = onStartReached != null
  // The browser would correct a shift above the reader as well as the position
  // keeper, and move the page twice.
  useLayoutEffect(() => {
    if (element == null || !hasStart) return
    return holdScrollAnchoring(element as unknown as HTMLElement)
  }, [element, hasStart])
  // Legend List draws its rows' parent after this list mounts.
  useLayoutEffect(() => {
    const node = box.current as unknown as HTMLElement | null
    if (node == null || keepFocusWhileSorting(node)) return
    const watch = new MutationObserver(() => {
      if (keepFocusWhileSorting(node)) watch.disconnect()
    })
    watch.observe(node, { childList: true, subtree: true })
    return () => {
      watch.disconnect()
    }
  }, [element])
  const { legend } = follow
  const watch = useMemo(() => shrinksOf(legend.ref), [legend.ref])
  const drawCollapsing: typeof legend.renderItem = ({ item, index }) => {
    const row = legend.renderItem({ item, index })
    return row == null ? null : (
      <CollapsingRow id={keyOf(item)} watch={watch}>
        {row}
      </CollapsingRow>
    )
  }
  // Typed for the phone, where the option does not exist.
  const scroller: object = { scrollElement: element }
  return (
    <View ref={box} style={width == null ? undefined : { width }}>
      {element == null ? null : (
        <LegendList
          {...legend}
          renderItem={rowsCollapse ? drawCollapsing : legend.renderItem}
          {...scroller}
        />
      )}
    </View>
  )
}
