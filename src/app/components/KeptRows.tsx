import React, { useEffect, useRef } from 'react'
import { View } from 'react-native'

import { Expanding, MOST_EASED, useKept } from './Expanding'
import { outOfReach } from './leavingCopy'
import { StateCrossFade } from './StateCrossFade'
import { ENTER_MS } from './stateMotion'

/**
 * Rows drawn straight into a page, each child one row by its `key`, that move
 * as the list changes (`ui-state-animation`): a row that leaves keeps its
 * place while it closes and fades, the rows below following it through the
 * layout, and a new one opens where it belongs. The first rows open, and the
 * last ones close, as one view; those there when the screen opens draw at
 * once.
 *
 * A row that stays but changes its place among the others closes where it was
 * and opens where it goes; the fewest that explain the new order do (`useMoves`),
 * and the others stay mounted. When more than `MOST_EASED` come, go or move at
 * once and most of the rows are new or move, the whole list cross-fades
 * instead, its height easing. Where most stay, as in an answer that only
 * narrows the last, they stay mounted and the first ones to change ease. So
 * they do while the list still fades in: a fade begun anew for each answer to
 * what is typed would keep it out of sight.
 *
 * Its parent's `gap` is `gap`, which each row takes with it, so an empty list
 * leaves none. Past its first `EASED_ROWS`, out of sight until the page is
 * scrolled far down, a row comes and goes at once. Drawn again with the same
 * children it draws no row again: hold them in a `useMemo` where its screen
 * is drawn for each letter typed.
 */
export const KeptRows = React.memo(function KeptRows({
  gap = 0,
  testID,
  children
}: {
  /** The gap its parent leaves between children, and it between its rows. */
  gap?: number
  testID?: string
  children?: React.ReactNode
}): React.ReactElement {
  const rows = React.Children.toArray(children)
  const { names, bulk } = useMoves(
    rows.map(row => (React.isValidElement(row) ? String(row.key) : ''))
  )
  const open = rows.length > 0
  // Only the list opening, closing or cross-fading eases its height: rows
  // that come and go move it themselves, on every frame, and an ease after
  // them would cut off the last ones.
  return (
    <View
      testID={testID}
      {...outOfReach(!open)}
      style={[{ marginTop: -gap }, !open && { pointerEvents: 'none' }]}
    >
      <Expanding open={open} resize resizeOn={String(bulk)} gentleClose>
        <StateCrossFade id={String(bulk)}>
          <Rows gap={gap} rows={rows.map((row, at) => [names[at], row])} />
        </StateCrossFade>
      </Expanding>
    </View>
  )
})

/** How many rows ease: no answer to a search has more. */
export const EASED_ROWS = 50

/** How long a list drawn anew takes to lay out and fade in. */
const FADE_IN_MS = ENTER_MS + 50

function Rows({
  gap,
  rows
}: {
  gap: number
  /** Each with its name, which is another once it has moved. */
  rows: ReadonlyArray<readonly [name: string, row: React.ReactNode]>
}): React.ReactElement {
  const kept = useKept(rows, ([name]) => name)
  // Those leaving do not count: a row that stays would be mounted again as
  // they push it past the last that eases, and again as they go.
  let standing = 0
  return (
    <>
      {kept.map(({ key, item: [, item], open, appear }) => {
        const at = open ? standing++ : standing
        const row =
          gap === 0 ? item : <View style={{ paddingTop: gap }}>{item}</View>
        if (at >= EASED_ROWS)
          return open && <React.Fragment key={key}>{row}</React.Fragment>
        return (
          <View
            key={key}
            {...outOfReach(!open)}
            style={!open && { pointerEvents: 'none' }}
          >
            <Expanding open={open} appear={appear} gentleClose>
              {row}
            </Expanding>
          </View>
        )
      })}
    </>
  )
}

/**
 * Names the rows of a list by `keys`, so that one that has changed its place
 * among those that stay gets a new name, and is another row to `useKept`. Of
 * these it names as few as it can. Counts in `bulk` the changes of more than
 * `MOST_EASED` rows that leave fewer in place than they bring or move, which
 * move none of them: the list is then drawn anew. One that comes while the
 * list drawn anew still fades in does not count.
 */
function useMoves(keys: readonly string[]): { names: string[]; bulk: number } {
  const held = useRef({ keys, moves: new Map<string, number>(), bulk: 0 })
  const fading = useRef(false)
  const was = held.current
  if (was.keys.join('\n') !== keys.join('\n')) {
    const before = new Map(was.keys.map((key, at) => [key, at]))
    const stayed = keys.filter(key => before.has(key))
    const still = inOrder(stayed.map(key => before.get(key)!))
    const moved = stayed.filter((_, at) => !still.has(at))
    const drawn = keys.length - still.size
    const changed = drawn + was.keys.length - still.size
    const anew = changed > MOST_EASED && drawn > still.size && !fading.current
    const moves = new Map(was.moves)
    if (!anew)
      for (const key of moved) moves.set(key, (moves.get(key) ?? 0) + 1)
    held.current = { keys, moves, bulk: was.bulk + (anew ? 1 : 0) }
  }
  const { moves, bulk } = held.current
  useEffect(() => {
    if (bulk === 0) return
    fading.current = true
    const timer = setTimeout(() => {
      fading.current = false
    }, FADE_IN_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [bulk])
  return { names: keys.map(key => `${key} ${moves.get(key) ?? 0}`), bulk }
}

/** Where the most of `places` lie that rise from one to the next. */
function inOrder(places: readonly number[]): Set<number> {
  // By how long a run is, where the one that ends lowest ends.
  const ends: number[] = []
  const previous: Array<number | undefined> = []
  places.forEach((place, at) => {
    let low = 0
    let high = ends.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (places[ends[middle]] < place) low = middle + 1
      else high = middle
    }
    previous[at] = ends[low - 1]
    ends[low] = at
  })
  const found = new Set<number>()
  for (let at = ends.at(-1); at !== undefined; at = previous[at]) found.add(at)
  return found
}
