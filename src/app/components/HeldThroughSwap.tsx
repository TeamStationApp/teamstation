import React from 'react'
import { Platform, View } from 'react-native'

interface HeldThroughSwapProps {
  /** What it shows, as a key: a change of it swaps what it holds. */
  shows: string
  children: React.ReactNode
}

/**
 * Holds its height on the web while what it holds is swapped for another
 * drawing (`shows` changes and its child takes a new key).
 *
 * On the web Reanimated plays a view's `exiting` from React's unmount: it takes
 * the view out of the page's flow and reads where its parent is. React takes
 * the old view away before it puts the new one in, so that read lays out a
 * page without either, shorter than where it is scrolled to, and the browser
 * pulls the page's scroll back for good (to its top, on a player's Stats
 * scrolled under its pinned pills). The page is as tall as before by the
 * next frame, so nothing that watches for a shrink ever sees one.
 *
 * One that grows is held as well: what fades out below it in the same commit
 * is placed by where its own parent stands then, and would be drawn as far
 * off as this one grew.
 *
 * So, read before React changes anything, the box is held at the height it
 * stands at until the commit is in, and let go of then, before a `Reveal`
 * around it measures the change and eases it. `Reveal`'s own `swaps` is too
 * late for this: it holds its box in an insertion effect, which React 19 runs
 * only after it has taken the children away (and it stands down with Reduce
 * Motion), while `getSnapshotBeforeUpdate` runs before React changes anything.
 */
export class HeldThroughSwap extends React.Component<HeldThroughSwapProps> {
  private readonly ref = React.createRef<HTMLElement>()

  getSnapshotBeforeUpdate(previous: HeldThroughSwapProps): boolean {
    const node = this.ref.current
    if (
      Platform.OS !== 'web' ||
      previous.shows === this.props.shows ||
      node == null
    )
      return false
    const height = `${node.getBoundingClientRect().height}px`
    node.style.minHeight = height
    node.style.maxHeight = height
    return true
  }

  componentDidUpdate(
    previous: HeldThroughSwapProps,
    state: unknown,
    held: boolean
  ): void {
    if (!held || this.ref.current == null) return
    this.ref.current.style.minHeight = ''
    this.ref.current.style.maxHeight = ''
  }

  render(): React.ReactElement {
    return <View ref={this.ref as never}>{this.props.children}</View>
  }
}
