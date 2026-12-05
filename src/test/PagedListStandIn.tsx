import React, { memo, useEffect, useRef } from 'react'
import { View } from 'react-native'

import type { PagedListProps } from '../app/components/pagedListProps'
import { usePageScroll } from '../app/components/pageScroll'
import { usePageActive } from '../app/components/TabPages'

export type { PagedListProps }

interface StandingList {
  props: PagedListProps<never>
  active: boolean
}

/** The lists on the page, last mounted last. */
const standing: StandingList[] = []

function onShow(): StandingList {
  const list = standing.findLast(entry => entry.active)
  if (list == null) throw new Error('No PagedList is on show')
  return list
}

/** What Legend List does when the reader comes near a list's end. */
export function reachEnd(): void {
  onShow().props.onEndReached?.()
}

/** What Legend List does when the reader comes near a list's top. */
export function reachStart(): void {
  onShow().props.onStartReached?.(async () => undefined)
}

/** What a list reports when its anchored row settles at `y`. */
export function reportAnchor(y: number): void {
  onShow().props.onAnchorPosition?.(y)
}

/** What a list on show was given, for a suite to check. */
export function listProps(): PagedListProps<never> {
  return onShow().props
}

function part(content: PagedListProps<never>['header']): React.ReactNode {
  if (content == null || React.isValidElement(content)) return content
  return React.createElement(content)
}

interface RowProps<T> {
  item: T
  index: number
  extraData: unknown
  render: (item: T, index: number) => React.ReactElement | null
}

/** As in Legend List, a mounted row is drawn again only for these. */
function sameRow(a: RowProps<never>, b: RowProps<never>): boolean {
  return a.item === b.item && a.index === b.index && a.extraData === b.extraData
}

/** How many times any row has been drawn, for a suite to count. */
let drawn = 0

/** Rows drawn so far, on every list: a suite compares two counts. */
export function rowsDrawn(): number {
  return drawn
}

function DrawnRow(props: RowProps<never>): React.ReactElement | null {
  const { item, index, render } = props
  drawn++
  return render(item, index)
}

const Row = memo(DrawnRow, sameRow) as unknown as <T>(
  props: RowProps<T>
) => React.ReactElement | null

/**
 * The bundled tests' `PagedList`, which `scripts/pagedListStandInPlugin.mjs`
 * swaps in. The test DOM has no layout, so the real one would draw no rows.
 * This draws every row, and needs a scroller above it as the real one does.
 * A suite plays Legend List's part with `reachEnd`, `reachStart` and
 * `reportAnchor`.
 */
export function PagedList<T>(props: PagedListProps<T>): React.ReactElement {
  const { data, keyOf, renderItem, extraData, header, footer, empty } = props
  const Separator = props.separator
  // Where the rows' last line starts: one row in a list, a line in a grid.
  const columns = props.numColumns ?? 1
  const lastLine =
    data.length -
    (data.length % columns === 0 ? columns : data.length % columns)
  usePageScroll()
  const active = usePageActive()
  const entry = useRef<StandingList>({
    props: props as unknown as PagedListProps<never>,
    active
  })
  entry.current.props = props as unknown as PagedListProps<never>
  entry.current.active = active
  useEffect(() => {
    const mine = entry.current
    standing.push(mine)
    return () => {
      standing.splice(standing.indexOf(mine), 1)
    }
  }, [])
  return (
    <View>
      {part(header)}
      {data.length === 0
        ? part(empty)
        : data.map((item, index) => (
            <React.Fragment key={keyOf(item)}>
              <Row
                item={item}
                index={index}
                extraData={extraData}
                render={renderItem}
              />
              {/* As PagedList: between a list's rows, never after the last;
                  in a grid, under every cell above its last line. */}
              {Separator != null && index < lastLine && (
                <Separator leadingItem={item} />
              )}
            </React.Fragment>
          ))}
      {part(footer)}
    </View>
  )
}
