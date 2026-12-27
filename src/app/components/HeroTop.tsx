import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Platform,
  type StyleProp,
  Text,
  type TextStyle,
  useWindowDimensions,
  View
} from 'react-native'

import { pictureFileKey } from '../sync/imageCacheRule'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { InPlaceFade } from './InPlaceFade'
import { Reveal } from './Reveal'
import { usePaneWidth } from './useBreakpoint'

/**
 * How much further right the box beside the controls reaches while the name
 * is below them, for the name leaving it to fade out whole.
 */
const REACH_REM = 10

export interface HeroTopProps {
  /** The group's tile, first in the row. */
  tile: React.ReactNode
  name: string
  nameStyle: StyleProp<TextStyle>
  /** A line under the name that comes, goes and changes: a team's record. */
  second?: { words?: string; style: StyleProp<TextStyle> }
  /** The pills and the gear, at the row's end (`HeroControls`). */
  controls: React.ReactNode
  /** The gap before the name and after it, in rem. */
  gapRem: number
  /** Whether the name goes below the controls on a card this wide, whatever it is. */
  goesBelow?: (width: number) => boolean
  /** On what is around the name, for a header that takes it over (`useHandoff`). */
  nameRef?: React.Ref<React.ComponentRef<typeof View>>
  /** On the box of the name's place: beside the controls, or below them. */
  testID?: string
}

/** What decides where the name goes, as laid out. */
interface Sizes {
  row: number
  /** The tile's height, the least the row has. */
  tile: number
  /** What the name has beside the controls. */
  room: number
  /** The name's widest word, and the name and text size it was measured at. */
  word: number
  wordOf: string
}

/**
 * The top of a hero card: its tile, its name and its controls in one row, the
 * name going below them where beside them it would break inside a word.
 *
 * A name that changes, moves or takes another number of lines eases: its two
 * places are a `Reveal` each, one of them empty, so what is under the card
 * moves once. It is laid out at its settled width in the render that starts
 * the change, and one that leaves keeps the width and the lines it had.
 */
export function HeroTop({
  tile,
  name,
  nameStyle,
  second,
  controls,
  gapRem,
  goesBelow,
  nameRef,
  testID
}: HeroTopProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const pane = usePaneWidth()
  const { fontScale } = useWindowDimensions()
  const wordOf = `${fontScale}\n${name}`
  const gap = theme.rem(gapRem)
  const [sizes, setSizes] = useState<Sizes>()
  // Where the last commit put it.
  const wasBelow = useRef(false)
  const below =
    goesBelow?.(sizes?.row ?? pane) === true ||
    // A width can be rounded down to a whole point. The room is read off
    // another box in each place, which can round the other way: to come back
    // beside takes a point more than to stay there, or the name could go back
    // and forth between the two without end.
    (sizes != null && sizes.word + (wasBelow.current ? 2 : 1) > sizes.room)
  // Where it stands, and how tall the tile beside it is, are known only once
  // the row is laid out, in the commit that first draws it: its places are then
  // drawn anew there, with no move and no ease to the tile's height.
  const places = sizes == null ? 'unmeasured' : 'measured'

  const row = useRef<React.ComponentRef<typeof View>>(null)
  const tileBox = useRef<React.ComponentRef<typeof View>>(null)
  const beside = useRef<React.ComponentRef<typeof View>>(null)
  const widest = useRef<React.ComponentRef<typeof View>>(null)
  const measure = (): void => {
    const next = {
      row: sizeNow(row.current).width,
      tile: sizeNow(tileBox.current).height,
      room: sizeNow(beside.current).width - (below ? gap : 0),
      word:
        widest.current == null ? sizes?.word : sizeNow(widest.current).width,
      wordOf
    }
    const { word } = next
    if (next.row <= 0 || word == null || word <= 0) return
    if (
      sizes?.row !== next.row ||
      sizes.tile !== next.tile ||
      sizes.room !== next.room ||
      sizes.word !== word ||
      sizes.wordOf !== wordOf
    )
      setSizes({ ...next, word })
  }
  // Before the frame is painted, so a change is drawn once, in its new place.
  useLayoutEffect(() => {
    wasBelow.current = below
    measure()
  })
  // In a browser the name can be drawn before its font has come, in another
  // whose words are not as wide: they are measured again once it has.
  useEffect(() => {
    const fonts = webFonts()
    const again = (): void => {
      setSizes(was => (was == null ? was : { ...was, wordOf: '' }))
    }
    fonts?.addEventListener('loadingdone', again)
    return () => {
      fonts?.removeEventListener('loadingdone', again)
    }
  }, [])

  const nameAt = (here: boolean, gapAbove?: number): React.ReactElement => (
    // Both lines in one, so that they leave a place as they stood in it, and a
    // new name with more lines takes the second along rather than moving it.
    <InPlaceFade id={here ? name : ''} anchor="start">
      {here && (
        <>
          <View style={{ paddingTop: gapAbove }}>
            <Text style={nameStyle}>{name}</Text>
          </View>
          {second != null && (
            <InPlaceFade id={second.words ?? ''} hold anchor="start">
              {second.words != null && (
                <View style={styles.second}>
                  <Text style={second.style}>{second.words}</Text>
                </View>
              )}
            </InPlaceFade>
          )}
        </>
      )}
    </InPlaceFade>
  )
  const reach = theme.rem(REACH_REM)
  return (
    <View>
      <View ref={row} style={styles.row} onLayout={measure}>
        <View ref={tileBox} collapsable={false}>
          {tile}
        </View>
        <View
          ref={beside}
          style={[
            styles.beside,
            { marginLeft: gap, marginRight: below ? 0 : gap }
          ]}
          onLayout={measure}
        >
          <View ref={below ? undefined : nameRef} collapsable={false}>
            <Reveal
              key={places}
              resizes
              trades
              waits
              boxStyle={below && { marginRight: -reach }}
              style={below && { paddingRight: reach }}
              testID={below ? undefined : testID}
            >
              {/* No shorter than the tile, so the row and the name below it change height as one. */}
              <View style={{ minHeight: sizes?.tile }}>{nameAt(!below)}</View>
            </Reveal>
          </View>
        </View>
        {controls}
        {/* The name's words, one to a line: as wide as the widest. Gone, once measured, before a frame is painted. */}
        {sizes?.wordOf !== wordOf && (
          <View
            ref={widest}
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            aria-hidden
            style={styles.widest}
            onLayout={measure}
          >
            <Text style={nameStyle}>{wordLines(name)}</Text>
          </View>
        )}
      </View>
      <View ref={below ? nameRef : undefined} collapsable={false}>
        <Reveal
          key={places}
          resizes
          trades
          waits
          testID={below ? testID : undefined}
        >
          {nameAt(below, theme.rem(theme.spaceMdRem))}
        </Reveal>
      </View>
    </View>
  )
}

/**
 * What a hero's tile fades on: the group's name, and its picture by its file.
 * A picture the server signs has a new address each time it is read, and is
 * still the same picture.
 */
export function heroTileId(name: string, uri?: string | null): string {
  return `${name}\n${pictureFileKey(uri ?? '')}`
}

/** The page's fonts, in a browser that tells of them. */
function webFonts():
  Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | undefined {
  return Platform.OS === 'web'
    ? (globalThis as { document?: { fonts?: EventTarget } }).document?.fonts
    : undefined
}

/**
 * A name with a line for each part that a line may end with: a space, but for
 * those that hold two words together, a dash, a hyphen but for one before a
 * digit ("2025-2026"), and any character of Chinese, Japanese or Korean.
 */
function wordLines(name: string): string {
  return `${name
    .trim()
    .replace(/[^\S\u00a0\u2007\u202f\ufeff]+/g, '\n')
    .replace(
      /(-(?!\d)|[–—\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af])/g,
      '$1\n'
    )}\n`
}

/** A view's size as just laid out, read in the commit that drew it; none for one not laid out. */
function sizeNow(view: React.ComponentRef<typeof View> | null): {
  width: number
  height: number
} {
  const node = view as unknown as HTMLElement | null
  if (node?.offsetParent == null) return { width: 0, height: 0 }
  return Platform.OS === 'web'
    ? { width: node.offsetWidth, height: node.offsetHeight }
    : node.getBoundingClientRect()
}

const getStyles = cacheStyles((theme: Theme) => ({
  row: { flexDirection: 'row', alignItems: 'flex-start' },
  beside: { flex: 1, minWidth: 0 },
  second: { paddingTop: theme.rem(0.125) },
  widest: { position: 'absolute', top: 0, left: 0, opacity: 0 }
}))
