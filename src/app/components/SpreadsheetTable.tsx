import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  Keyboard,
  type KeyboardTypeOptions,
  type LayoutChangeEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  type StyleProp,
  Text,
  TextInput,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  type BaseAnimationBuilder,
  interpolateColor,
  makeMutable,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { copyChatText } from '../chat/chatClipboard'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { CardThemeScope } from './ActionRow'
import { askForKeyboard } from './askForKeyboard'
import { selectAllAfterFocus, useHeldOpenCell } from './GridNumberCell'
import { InPlaceFade } from './InPlaceFade'
import { useMovedAround, useNudge } from './Moved'
import { EASE_OUT, useReorderedRows, withPacedTiming } from './presenceMotion'
import { Reveal, useLeaving } from './Reveal'
import { revealAboveKeyboard } from './revealAboveKeyboard'
import { useBreakpoint } from './useBreakpoint'
import { useMotionPreference } from './useMotionPreference'
import { useTextRem } from './useTextRem'
import { WideTable, type WideTableSpan } from './WideTable'
import {
  TITLE_CLIP,
  type TitleSpan,
  useSameSpans,
  WideTableTitle,
  widthOf
} from './WideTableTitle'

type Input = React.ComponentRef<typeof TextInput>
type Button = React.ComponentRef<typeof View>

/** How much of a cell, header or name is drawn while it is pressed. */
const PRESSED_OPACITY = 0.6

/**
 * The page a browser draws the table in, as far as the table asks of it: no
 * phone has one, so its types are not the compiler's here.
 */
interface WebNode {
  parentElement: WebNode | null
}
interface WebField extends WebNode {
  value: string
  selectionStart: number | null
  selectionEnd: number | null
}
interface WebClipboardEvent {
  clipboardData: { getData: (format: string) => string } | null
  preventDefault: () => void
}
type WebClipboardListen = (
  type: 'copy' | 'paste',
  listener: (event: WebClipboardEvent) => void
) => void
const webPage = globalThis as unknown as {
  document: {
    activeElement: WebNode | null
    addEventListener: WebClipboardListen
    removeEventListener: WebClipboardListen
  }
}

/** A body row's height, its rule included, at the normal text size. */
export const SPREADSHEET_ROW_REM = 4

/**
 * The names' width on a phone, the same in the division grids and Group
 * divisions, so that those of tables under one another line up. In a division
 * grid a division's own row leaves its name 63 px less, for its check box and
 * the room around both; `Intermediate`, the longest word of the usual names,
 * is about 99 px at 1 rem, so the next quarter rem up.
 */
export const PHONE_NAMES_REM = 10.25
/** The same where the page is wider. */
export const WIDE_NAMES_REM = 12

/** Colour and opacity only, so Reduce Motion keeps them. */
const EASE_IN_MS = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const EASE_OUT_MS = { ...EASE_IN_MS, duration: 120 }

/** A column going, as a row that goes does (`Reveal`), and one coming back. */
const COLUMN_GOES = { ...EASE_IN_MS, duration: 220 }
const COLUMN_COMES = EASE_IN_MS

/** A cell of the table, by its row's and its column's id. */
export interface CellPosition {
  rowId: string
  columnId: string
}

/** Where a committed cell sends the cursor. */
export type CellMove = 'down' | 'up' | 'right' | 'left' | 'stay'

/**
 * The one open cell of a table. `move` opens the next cell that way that can
 * be opened, down and up its column or along its row, and closes the open one
 * at the edge.
 */
export function useCellCursor(
  rowIds: readonly string[],
  columnIds: readonly string[],
  canOpen: (position: CellPosition) => boolean
): {
  isOpen: (rowId: string, columnId: string) => boolean
  open: (position: CellPosition) => void
  close: () => void
  move: (from: CellPosition, how: CellMove) => void
} {
  const [at, setAt] = useState<CellPosition>()
  return {
    isOpen: (rowId, columnId) =>
      at?.rowId === rowId && at.columnId === columnId,
    open: setAt,
    close: () => {
      setAt(undefined)
    },
    move: (from, how) => {
      const step = how === 'down' || how === 'right' ? 1 : -1
      const vertical = how === 'down' || how === 'up'
      const line = vertical ? rowIds : columnIds
      let next: CellPosition | undefined
      if (how !== 'stay')
        for (
          let index =
            line.indexOf(vertical ? from.rowId : from.columnId) + step;
          index >= 0 && index < line.length;
          index += step
        ) {
          const candidate = vertical
            ? { ...from, rowId: line[index] }
            : { ...from, columnId: line[index] }
          if (!canOpen(candidate)) continue
          next = candidate
          break
        }
      setAt(next)
    }
  }
}

/** The open cell's field, as the rest of the table reaches it. */
interface OpenCell {
  /** Commits its text where it stands, and says whether it was taken. */
  commit: () => boolean
  /** Lets its text go: something else has given the cell its value. */
  drop: () => void
}

interface TableActions {
  /** Says why the open cell's text was refused, or takes that away. */
  say: (message: string) => void
  field: React.RefObject<OpenCell | undefined>
  /** Pastes into the cell a field is open in; false for the field to take it. */
  paste: (at: CellPosition, text: string) => boolean
  scrollToKeyboard?: (input: Input, gap: number) => void
}

const TableContext = createContext<TableActions>({
  say: () => undefined,
  field: { current: undefined },
  paste: () => false
})
/** The cell of the table something is drawn in, and its place along it. */
const BodyCellContext = createContext<
  | { at: CellPosition; span: React.RefObject<WideTableSpan | undefined> }
  | undefined
>(undefined)

/** What a screen can ask of a table. */
export interface SpreadsheetHandle {
  /** Takes the open cell's text, if any: false when it is refused. */
  commit: () => boolean
}

/**
 * Cells drawn outside a table, as names in a grid of their own: `onRefusal`
 * hears why a text was refused, and an empty one once that is over.
 */
export function SpreadsheetCells({
  onRefusal,
  scrollToKeyboard,
  children
}: {
  onRefusal: (message: string) => void
  /** Scrolls the screen so an open cell sits `gap` above the keyboard. */
  scrollToKeyboard?: (input: Input, gap: number) => void
  children: React.ReactNode
}): React.ReactElement {
  const field = useRef<OpenCell | undefined>(undefined)
  const latest = useRef({ onRefusal, scrollToKeyboard })
  latest.current = { onRefusal, scrollToKeyboard }
  const [actions] = useState<TableActions>(() => ({
    say: message => {
      latest.current.onRefusal(message)
    },
    field,
    paste: () => false,
    scrollToKeyboard: (input, gap) => {
      latest.current.scrollToKeyboard?.(input, gap)
    }
  }))
  return (
    <TableContext.Provider value={actions}>{children}</TableContext.Provider>
  )
}

/**
 * Focuses what has just been drawn, on the web: while a view fades in
 * (`InPlaceFade`), the browser hides it until its first frame and it takes no
 * focus. It stops trying once it is no longer `wanted`, or by the function
 * returned.
 */
export function focusWhenShown(
  node: Input | Button | null,
  wanted: () => boolean
): () => void {
  let frame: number | undefined
  let tries = 0
  const attempt = (): void => {
    if (!wanted()) return
    node?.focus()
    tries++
    if (
      Platform.OS === 'web' &&
      node != null &&
      webPage.document.activeElement !== (node as unknown) &&
      tries < 10
    )
      frame = requestAnimationFrame(attempt)
  }
  attempt()
  return () => {
    if (frame != null) cancelAnimationFrame(frame)
  }
}

export interface SpreadsheetCellProps {
  /** Which cell it is, for a screen reader, which its value follows. */
  label: string
  /** The value as drawn, with a line break where it takes two lines. */
  text: string
  /** The value as read out; `text` when left out. */
  spoken?: string
  /** What the field holds as the cell opens; `text` when left out. */
  entry?: string
  open: boolean
  /** The cell's own box, in points. */
  width: number
  height?: number
  /** A field of two lines, where Enter on the first goes to the second. */
  twoLines?: boolean
  /** Its text size, in rem. */
  fontRem?: number
  align?: 'left' | 'center'
  /** Drawn in a text field's box of its host's: in such a field's colour. */
  boxed?: boolean
  /** Its value in disabled text, though it still opens. */
  muted?: boolean
  /** It can't be opened. */
  disabled?: boolean
  keyboardType?: KeyboardTypeOptions
  /**
   * Its keys only leave it: Tab, Enter and a phone's Return keep what was
   * typed and open no other cell.
   */
  leaves?: boolean
  /** Its button takes the focus as it is first drawn, on the web. */
  takesFocus?: boolean
  testID?: string
  /** False for a text no key may make, which is left as it was. */
  accepts?: (text: string) => boolean
  onOpen: () => void
  /**
   * Takes the text and moves the cursor, or says why it can't: the cell then
   * stays open.
   */
  onCommit: (text: string, move: CellMove) => string | undefined
  onCancel: () => void
}

/**
 * The `InPlaceFade` id of a cell's open field. Each opening has a field of its
 * own: one that is still fading out as the cell opens again has given its
 * text, and takes no more.
 */
export function useOpening(open: boolean): string {
  const openings = useRef({ open: false, count: 0 })
  if (openings.current.open !== open)
    openings.current = {
      open,
      count: openings.current.count + (open ? 1 : 0)
    }
  return `open:${openings.current.count}`
}

/**
 * A value that turns into a text field with it selected when tapped. Enter
 * commits and moves down, Shift+Enter up, Tab right and Shift+Tab left; Esc
 * leaves it as it was. One that `leaves` only closes, whichever key it is.
 * Leaving the field commits it. A refused text keeps the cell open, the table
 * saying why.
 */
export function SpreadsheetCell(
  props: SpreadsheetCellProps
): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const textRem = useTextRem()
  const {
    label,
    text,
    spoken = text,
    entry = text,
    open,
    width,
    height = textRem(SPREADSHEET_ROW_REM) - 1,
    fontRem = 0.9375,
    align = 'left',
    boxed = false,
    muted = false,
    disabled = false,
    takesFocus = false,
    testID
  } = props
  const { field } = useContext(TableContext)
  const { onLayout, openStyle } = useHeldOpenCell(
    open,
    useContext(BodyCellContext)?.span
  )
  const button = useRef<Button>(null)
  // A key closed the field: the focus goes back to the cell, unless the
  // cursor opened another.
  const keyed = useRef(false)
  useEffect(() => {
    if (open || !keyed.current) return
    keyed.current = false
    if (Platform.OS !== 'web') return
    return focusWhenShown(button.current, () => field.current == null)
  }, [open, field])
  const takes = useRef(takesFocus)
  useEffect(() => {
    if (!takes.current || Platform.OS !== 'web') return
    return focusWhenShown(button.current, () => field.current == null)
  }, [field])
  const shade = useSharedValue(muted ? 1 : 0)
  useEffect(() => {
    shade.value = withTiming(muted ? 1 : 0, muted ? EASE_OUT_MS : EASE_IN_MS)
  }, [muted, shade])
  const plain = boxed
    ? theme.inputTextColor
    : disabled
      ? theme.primaryTextColor
      : theme.linkTextColor
  const faint = theme.tertiaryTextColor
  const press = useSharedValue(0)
  const pressing = useRef(false)
  const look = useAnimatedStyle(() => ({
    color: interpolateColor(shade.value, [0, 1], [plain, faint]),
    opacity: press.value === 1 ? PRESSED_OPACITY : 1
  }))
  const pressTo = (down: boolean): void => {
    pressing.current = down
    press.value = down ? 1 : 0
  }
  // A cell that opens, or can't be, never hears its press end.
  useEffect(() => {
    if (!pressing.current) return
    pressing.current = false
    press.value = 0
  }, [open, disabled, press])
  const opening = useOpening(open)
  const box = { width, height }
  const font = { fontSize: theme.rem(fontRem), textAlign: align }
  return (
    <View
      style={[openStyle, align === 'left' && styles.cell, box]}
      onLayout={onLayout}
    >
      <InPlaceFade id={open ? opening : `value:${text}`}>
        {open ? (
          <OpenField
            {...props}
            entry={entry}
            keyed={keyed}
            style={font}
            height={height - 2 * openStyle.paddingVertical}
          />
        ) : (
          <Pressable
            ref={button}
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={`${label}: ${spoken}`}
            accessibilityState={{ disabled }}
            disabled={disabled}
            // Not by `pressed`, which draws the cell again: that lands as a
            // finger starts to slide the table, and on the phones puts a
            // title that follows it (`WideTableTitle`) back for a frame.
            style={[
              styles.button,
              { height: height - 2 * openStyle.paddingVertical }
            ]}
            onPressIn={() => {
              pressTo(true)
            }}
            onPressOut={() => {
              pressTo(false)
            }}
            onPress={() => {
              // On a phone the field still has the focus: its text goes first.
              if (field.current?.commit() === false) return
              props.onOpen()
            }}
          >
            <Animated.Text numberOfLines={2} style={[styles.value, font, look]}>
              {text}
            </Animated.Text>
          </Pressable>
        )}
      </InPlaceFade>
    </View>
  )
}

/** Where the caret is, on the web: the line of a two-line field. */
function caretOnFirstLine(input: Input | null, text: string): boolean {
  const caret =
    (input as unknown as WebField | null)?.selectionStart ?? text.length
  return !text.slice(0, caret).includes('\n')
}

/** Selects a two-line field's second line. */
function selectSecondLine(input: Input | null, text: string): void {
  const node = input as unknown as {
    setSelectionRange?: (start: number, end: number) => void
    setSelection?: (start: number, end: number) => void
  } | null
  const from = text.indexOf('\n') + 1
  if (node?.setSelectionRange != null) node.setSelectionRange(from, text.length)
  else node?.setSelection?.(from, text.length)
}

/** An open cell's text field, which holds its draft itself. */
function OpenField({
  label,
  entry,
  twoLines = false,
  leaves = false,
  keyboardType,
  testID,
  accepts,
  onCommit,
  onCancel,
  keyed,
  height,
  style
}: SpreadsheetCellProps & {
  entry: string
  keyed: React.RefObject<boolean>
  height: number
  style: { fontSize: number; textAlign: 'left' | 'center' }
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const table = useContext(TableContext)
  const [draft, setDraft] = useState(entry)
  const input = useRef<Input>(null)
  const done = useRef(false)
  const own = useRef<OpenCell | undefined>(undefined)
  const at = useContext(BodyCellContext)?.at
  // Its border, from the focused colour (0) to the refused one (1).
  const refusal = useSharedValue(0)
  const focused = theme.inputFocusBorderColor
  const refused = theme.dangerColor
  const border = useAnimatedStyle(() => ({
    borderColor: interpolateColor(refusal.value, [0, 1], [focused, refused])
  }))
  const { field, scrollToKeyboard } = table
  /** The field is over: nothing it still hears commits it again. */
  const finish = (): void => {
    done.current = true
    if (field.current === own.current) field.current = undefined
  }
  const commit = (move: CellMove, text = draft): boolean => {
    if (done.current) return true
    const why = onCommit(text, move)
    if (why == null) finish()
    table.say(why ?? '')
    if (why != null) refusal.value = withTiming(1, EASE_IN_MS)
    return why == null
  }
  /** A key's commit: a refused text stays, selected, to be typed over. */
  const commitByKey = (move: CellMove, text?: string): void => {
    keyed.current = true
    if (commit(leaves ? 'stay' : move, text)) return
    keyed.current = false
    selectAllAfterFocus(input.current, () => draft.length)
  }
  const latest = useRef({ commit, finish })
  latest.current = { commit, finish }
  useEffect(() => {
    const cell: OpenCell = {
      commit: () => latest.current.commit('stay'),
      drop: () => {
        keyed.current = true
        latest.current.finish()
      }
    }
    own.current = cell
    field.current = cell
    const stop = focusWhenShown(input.current, () => !done.current)
    return () => {
      stop()
      // The screen goes with the cell still open: what was typed is kept.
      if (!done.current) latest.current.commit('stay')
      if (field.current === cell) field.current = undefined
    }
  }, [field, keyed])
  useEffect(() => askForKeyboard(input.current), [])
  // An iPhone's keyboard covers the bottom of the screen; the field there
  // scrolls up above it once it is up, or at once when it already is. On
  // Android the page does it for every field (`usePageKeyboard`).
  useEffect(() => {
    if (Platform.OS !== 'ios' || scrollToKeyboard == null) return
    const reveal = (): void => {
      // The input is as tall as its text: its border is the box around it.
      revealAboveKeyboard(input.current, scrollToKeyboard, { box: height })
    }
    const shown = Keyboard.addListener('keyboardDidShow', reveal)
    if (Keyboard.isVisible()) reveal()
    return () => {
      shown.remove()
    }
  }, [scrollToKeyboard, height])
  const change = (next: string): void => {
    if (done.current) return
    // A phone's own Paste types a copied block of cells into the field.
    if (next.includes('\t') && at != null && table.paste(at, next)) return
    const parts = next.split('\n')
    if (twoLines && Platform.OS !== 'web' && next !== draft) {
      // A phone's Enter comes as the line break it typed.
      const last = parts.length - 1
      if (parts.length > 2 && parts[last] === '') {
        commitByKey('down', parts.slice(0, last).join('\n'))
        return
      }
      if (next === '\n' || (parts.length === 3 && draft.includes('\n'))) {
        // Typed on the first line: the draft, which React Native puts back,
        // stands, and its second line is selected.
        setTimeout(() => {
          selectSecondLine(input.current, draft)
        }, 0)
        return
      }
    }
    if (accepts?.(next) === false) {
      refusal.value = withSequence(
        ReduceMotion.Never,
        withTiming(1, EASE_IN_MS),
        withTiming(0, EASE_OUT_MS)
      )
      return
    }
    refusal.value = withTiming(0, EASE_OUT_MS)
    table.say('')
    setDraft(next)
  }
  const webKey = (event: NativeSyntheticEvent<unknown>): void => {
    const key = event.nativeEvent as {
      key: string
      shiftKey?: boolean
      isComposing?: boolean
      keyCode?: number
    }
    if (key.isComposing === true || key.keyCode === 229) return
    if (!['Enter', 'Tab', 'Escape'].includes(key.key)) return
    event.stopPropagation()
    if (
      key.key === 'Enter' &&
      key.shiftKey !== true &&
      twoLines &&
      caretOnFirstLine(input.current, draft)
    ) {
      // With no second line yet, the key's own line break starts it.
      if (!draft.includes('\n')) return
      event.preventDefault()
      selectSecondLine(input.current, draft)
      return
    }
    event.preventDefault()
    if (key.key === 'Escape') {
      finish()
      keyed.current = true
      table.say('')
      onCancel()
    } else if (key.key === 'Enter')
      commitByKey(key.shiftKey === true ? 'up' : 'down')
    else commitByKey(key.shiftKey === true ? 'left' : 'right')
  }
  return (
    <Animated.View style={[styles.field, { height }, border]}>
      <TextInput
        ref={input}
        testID={testID == null ? undefined : `${testID}-input`}
        accessibilityLabel={`Edit ${label}`}
        // Android gives a new field `focus()` before it is on the screen, when
        // no keyboard comes for it. This asks as it gets there.
        autoFocus={Platform.OS === 'android'}
        value={draft}
        multiline={twoLines}
        autoCorrect={false}
        autoCapitalize="none"
        selectTextOnFocus
        keyboardType={keyboardType}
        returnKeyType={twoLines ? 'default' : leaves ? 'done' : 'next'}
        submitBehavior={twoLines ? 'newline' : 'submit'}
        onFocus={() => {
          // A tick later too, so typing replaces the text on every platform.
          selectAllAfterFocus(input.current, () => draft.length)
        }}
        onChangeText={change}
        onSubmitEditing={() => {
          if (Platform.OS === 'web' || twoLines) return
          commitByKey('down')
          // The keyboard stays for a refused text, and for a cell that opens.
          if (leaves && done.current) input.current?.blur()
        }}
        onBlur={() => {
          commit('stay')
        }}
        {...(Platform.OS === 'web' ? { onKeyPress: webKey } : {})}
        style={[styles.input, style]}
      />
    </Animated.View>
  )
}

export interface SpreadsheetRow {
  id: string
  name: string
  /** A colour its name is filled with, under white letters. */
  tint?: string
}

export interface SpreadsheetColumn {
  id: string
  title: string
  widthRem: number
  /** The title as read out, when the drawn one is short. */
  spoken?: string
  /** Its title is pressed, for its rows in order. */
  onPress?: () => void
  /** The heading it stands under with the columns beside it of the same one. */
  band?: SpreadsheetBand
}

/** A heading over neighbouring columns, filled with its colour. */
export interface SpreadsheetBand {
  id: string
  title: string
  tint: string
}

/** What stands in a table's last row, under one of its bands. */
export interface SpreadsheetFoot {
  bandId: string
  /** What decides its height. */
  size: string
  content: React.ReactNode
}

export interface SpreadsheetTableProps<R extends SpreadsheetRow> {
  nameTitle: string
  /** Kept between renders: a new list is news to `useLeaving`. */
  rows: readonly R[]
  columns: readonly SpreadsheetColumn[]
  cell: (row: R, column: SpreadsheetColumn) => React.ReactNode
  /** The head's height, in points; room for a title of two lines if left out. */
  headerHeight?: number
  /**
   * A row's height, in points, its rule included, where rows differ: its name
   * and its cells then stand at its top.
   */
  rowHeight?: (row: R) => number
  /** A picture before a row's name. */
  picture?: (row: R) => React.ReactNode
  /**
   * A last row, which grows in and shrinks out, for something of one band's:
   * under its columns, or on a phone, whose columns scroll, across the card.
   * It moves the same with Reduce Motion on, so a page's arrangement leaves it
   * out.
   * Undefined without one; left out by a table that never has any.
   */
  foot?: SpreadsheetFoot
  /**
   * What a copy of a cell gives, or undefined for the browser's own. `typed`
   * is the whole text selected in its field, when that is open.
   */
  copyText?: (at: CellPosition, typed?: string) => string | undefined
  /**
   * Takes text pasted on a cell, and says whether it did: with the cell's
   * field open (`typing`), text it leaves is typed into the field.
   */
  onPaste?: (at: CellPosition, text: string, typing: boolean) => boolean
  /** Scrolls the screen so an open cell sits `gap` above the keyboard. */
  scrollToKeyboard?: (input: Input, gap: number) => void
  /** A row's name is pressed, for its columns in order. */
  onPressRow?: (row: R) => void
  /**
   * Names which of its lines a table shows, and their order where it changes,
   * when its columns come, go and change places. A column that goes narrows
   * to nothing as it fades, and one that comes widens; with Reduce Motion on,
   * a new name cross-fades the table whole, unless it `eases`.
   */
  view?: string
  /**
   * Its rows, columns and lines come, go and change places the same with
   * Reduce Motion on.
   */
  eases?: boolean
  testID?: string
  handle?: React.Ref<SpreadsheetHandle>
}

const rowKey = (row: { id: string }): string => row.id

/** How much of a column is drawn: 0 none of it, 1 all of its width. */
type ColumnShare = SharedValue<number>

/**
 * A table's columns as drawn: those given, and each one no longer given until
 * it has narrowed to nothing, with the share of its width every cell of it
 * reads.
 */
function useColumns(
  columns: readonly SpreadsheetColumn[],
  eases: boolean
): Array<{
  key: string
  column: SpreadsheetColumn
  shown: boolean
  share: ColumnShare
}> {
  const reduced = useMotionPreference(true) && !eases
  const { entries, gone } = useLeaving(columns, rowKey)
  const [shares] = useState(
    () => new Map<string, { share: ColumnShare; to: number }>()
  )
  const drawn = entries.map(({ key, item, shown, fresh }) => {
    let at = shares.get(key)
    if (at == null) {
      const to = fresh && !reduced ? 0 : 1
      at = { share: makeMutable(to), to }
      shares.set(key, at)
    }
    return { key, column: item, shown, share: at.share }
  })
  // After the cells' own effects, by which a new one follows its share.
  useEffect(() => {
    const keys = new Set(entries.map(({ key }) => key))
    for (const key of shares.keys()) if (!keys.has(key)) shares.delete(key)
    for (const { key, shown } of entries) {
      const at = shares.get(key)!
      const to = shown ? 1 : 0
      if (at.to === to) continue
      at.to = to
      if (reduced) {
        // One that goes keeps its width: the copy of the table that fades out
        // still draws it.
        if (shown) at.share.value = 1
        else gone(key)
      } else
        at.share.value = withPacedTiming(
          to,
          shown ? COLUMN_COMES : COLUMN_GOES,
          done => {
            // Said here: the worklets plugin prepares only a callback given to
            // `withTiming` by name, and the phones run this on the UI thread.
            'worklet'
            if (done === true && to === 0) scheduleOnRN(gone, key)
          }
        )
    }
  }, [entries, gone, reduced, shares])
  return drawn
}

/** One cell of a column that can come and go, at its share of its width. */
function ColumnBox({
  share,
  shown,
  width,
  uncut = false,
  layout,
  children
}: {
  share: ColumnShare
  shown: boolean
  width: number
  /**
   * Cuts only while its column comes or goes, so that a line that leaves the
   * cell is seen until its row has closed over it.
   */
  uncut?: boolean
  layout: BaseAnimationBuilder | undefined
  children: React.ReactNode
}): React.ReactElement {
  const eased = useAnimatedStyle(() => ({
    width: width * share.value,
    opacity: share.value,
    overflow: uncut && share.value === 1 ? 'visible' : 'hidden'
  }))
  return (
    <Animated.View
      layout={shown ? layout : undefined}
      aria-hidden={!shown}
      style={[CLIPPED, !shown && INERT, eased]}
    >
      <View style={{ width }}>{children}</View>
    </Animated.View>
  )
}

const CLIPPED = { overflow: 'hidden' as const }
const INERT = { pointerEvents: 'none' as const }

type DrawnColumns = Readonly<ReturnType<typeof useColumns>>

/** The columns drawn that stand under one band, in order. */
interface DrawnBand {
  /** Undefined for columns under none. */
  band: SpreadsheetBand | undefined
  columns: DrawnColumns
}

function bandsOf(columns: DrawnColumns): DrawnBand[] {
  const bands: DrawnBand[] = []
  for (const drawn of columns) {
    const { band } = drawn.column
    const last = bands.at(-1)
    if (last != null && last.band?.id === band?.id)
      last.columns = [...last.columns, drawn]
    else bands.push({ band, columns: [drawn] })
  }
  return bands
}

/**
 * A box as wide as a band's columns are drawn, which comes and goes with them.
 */
function BandBox({
  columns,
  layout,
  children
}: {
  columns: DrawnColumns
  layout: BaseAnimationBuilder | undefined
  children: React.ReactNode
}): React.ReactElement {
  const textRem = useTextRem()
  const shown = columns.some(column => column.shown)
  const spans = useSameSpans(
    columns.map(({ column, share }) => ({
      width: textRem(column.widthRem),
      share
    }))
  )
  const eased = useAnimatedStyle(() => ({
    width: widthOf(spans),
    opacity: Math.max(...spans.map(({ share }) => share.value))
  }))
  const whole = spans.reduce((sum, { width }) => sum + width, 0)
  return (
    <Animated.View
      layout={shown ? layout : undefined}
      aria-hidden={!shown}
      style={[TITLE_CLIP, !shown && INERT, eased]}
    >
      <View style={{ width: whole }}>{children}</View>
    </Animated.View>
  )
}

/** The whole of a title its cell may cut, under a browser's pointer. */
function hoverTitle(title: string | undefined): (node: unknown) => void {
  return node => {
    if (Platform.OS === 'web' && node != null && title != null)
      (node as { title: string }).title = title
  }
}

/**
 * A column's cell in one row, whose place along the table its field holds.
 * Exported for its test, which counts its draws.
 */
export function BodyCell({
  rowId,
  columnId,
  width,
  x,
  nodes,
  children
}: CellPosition & {
  width: number
  /** Its left edge along the row, when a box of its own holds it. */
  x?: number
  /** Where each cell is drawn, for the cell that has the focus. */
  nodes: Map<unknown, CellPosition>
  children: React.ReactNode
}): React.ReactElement {
  const box = useRef<Button>(null)
  const span = useRef<WideTableSpan | undefined>(undefined)
  const within = useMemo(
    () => ({ at: { rowId, columnId }, span }),
    [rowId, columnId]
  )
  useEffect(() => {
    const node = box.current
    nodes.set(node, within.at)
    return () => {
      nodes.delete(node)
    }
  }, [nodes, within])
  return (
    <View
      ref={box}
      style={{ width }}
      onLayout={(event: LayoutChangeEvent) => {
        const { layout } = event.nativeEvent
        span.current = { x: x ?? layout.x, width: layout.width }
      }}
    >
      <BodyCellContext.Provider value={within}>
        {children}
      </BodyCellContext.Provider>
    </View>
  )
}

/** What the cell box around it draws. */
const CellNode = createContext<React.ReactNode>(null)

/**
 * A cell's contents. They come by context, past the cell's memoized box, so
 * that a new cell draws none of the box around it.
 */
function CellContents(): React.ReactElement {
  return <>{useContext(CellNode)}</>
}

/**
 * The box round a cell, one of its column's where the column can go. Memoized:
 * an open cell moves with every key, and draws no box again.
 */
const CellBox = React.memo(function CellBox({
  share,
  shown,
  uncut,
  layout,
  ...at
}: Omit<Parameters<typeof BodyCell>[0], 'children'> & {
  /** How much of the column is drawn, where it can come and go. */
  share: ColumnShare | undefined
  shown: boolean
  uncut: boolean
  layout: BaseAnimationBuilder | undefined
}): React.ReactElement {
  const body = (
    <BodyCell {...at}>
      <CellContents />
    </BodyCell>
  )
  return share == null ? (
    body
  ) : (
    <ColumnBox
      share={share}
      shown={shown}
      width={at.width}
      uncut={uncut}
      layout={layout}
    >
      {body}
    </ColumnBox>
  )
})

/**
 * A table typed in place, in the division grid's frame: the rows' names stay
 * put while their cells scroll sideways beside them. `cell` draws each one,
 * with `SpreadsheetCell` for a value that is typed. A row that comes grows in,
 * one that goes shrinks out, and a new order slides each to its place. A
 * refused text's reason is said under the table. On the web a copy or a paste
 * goes to the cell that has the focus.
 */
export function SpreadsheetTable<R extends SpreadsheetRow>(
  props: SpreadsheetTableProps<R>
): React.ReactElement {
  return (
    <CardThemeScope>
      <TableFrame {...props} />
    </CardThemeScope>
  )
}

/** The table, in the colours that read on its card. */
function TableFrame<R extends SpreadsheetRow>({
  nameTitle,
  rows,
  columns,
  cell,
  headerHeight,
  rowHeight,
  picture,
  foot,
  copyText,
  onPaste,
  scrollToKeyboard,
  onPressRow,
  view,
  eases = false,
  testID,
  handle
}: SpreadsheetTableProps<R>): React.ReactElement {
  const theme = useTheme()
  const textRem = useTextRem()
  const styles = getStyles(theme)
  const phone = useBreakpoint() === 'phone'
  const [why, setWhy] = useState('')
  const nudge = useNudge()
  const said = useRef('')
  const field = useRef<OpenCell | undefined>(undefined)
  useImperativeHandle(handle, () => ({
    commit: () => field.current?.commit() !== false
  }))
  const [nodes] = useState(() => new Map<unknown, CellPosition>())
  const clipboard = useRef({ copyText, onPaste })
  clipboard.current = { copyText, onPaste }
  const say = useCallback(
    (message: string): void => {
      if (message === said.current) return
      said.current = message
      setWhy(message)
      nudge()
    },
    [nudge]
  )
  const paste = useCallback(
    (at: CellPosition, text: string): boolean => {
      const typing = field.current != null
      if (clipboard.current.onPaste?.(at, text, typing) !== true) return false
      field.current?.drop()
      say('')
      return true
    },
    [say]
  )
  const actions = useMemo<TableActions>(
    () => ({ say, field, paste, scrollToKeyboard }),
    [say, paste, scrollToKeyboard]
  )
  const copies = copyText != null || onPaste != null
  // Heard on the page: with nothing selected, Chromium aims a copy or a paste
  // at the page's body rather than at the button that has the focus.
  useEffect(() => {
    if (Platform.OS !== 'web' || !copies) return
    const focusedCell = (): CellPosition | undefined => {
      for (
        let node = webPage.document.activeElement;
        node != null;
        node = node.parentElement
      ) {
        const at = nodes.get(node)
        if (at != null) return at
      }
      return undefined
    }
    const onCopy = (event: WebClipboardEvent): void => {
      const at = focusedCell()
      if (at == null) return
      let typed: string | undefined
      if (field.current != null) {
        const input = webPage.document.activeElement as WebField
        // Part of a field's text is copied as it stands.
        if (
          input.selectionStart !== 0 ||
          input.selectionEnd !== input.value.length
        )
          return
        typed = input.value
      }
      const text = clipboard.current.copyText?.(at, typed)
      if (text == null) return
      event.preventDefault()
      copyChatText(text).catch(() => {
        say('That could not be copied.')
      })
    }
    const onPasted = (event: WebClipboardEvent): void => {
      const at = focusedCell()
      const text = event.clipboardData?.getData('text') ?? ''
      if (at == null || text === '') return
      if (paste(at, text)) event.preventDefault()
    }
    webPage.document.addEventListener('copy', onCopy)
    webPage.document.addEventListener('paste', onPasted)
    return () => {
      webPage.document.removeEventListener('copy', onCopy)
      webPage.document.removeEventListener('paste', onPasted)
    }
  }, [copies, nodes, paste, say])
  const drawn = useLeaving(rows, rowKey)
  // Nothing here is dragged.
  const dropped = useRef(false)
  const { rows: drawnRows, layout: reordered } = useReorderedRows(
    drawn.entries,
    dropped,
    eases
  )
  const reduced = useMotionPreference(true) && !eases
  const { rows: drawnColumns, layout: columnsReordered } = useReorderedRows(
    useColumns(columns, eases),
    dropped,
    eases
  )
  // With Reduce Motion on, what moves the table cross-fades it whole, except
  // in a render that changes its own height. One that `eases` to its new height
  // is still at its old one in that render, so a browser moves it all the same.
  // The phones would begin the cross-fade again at each height on the way.
  const heights = rowHeight == null ? '' : rows.map(rowHeight).join(' ')
  const { moved, resized } = useMovedAround(
    new Map([
      [
        TABLE,
        `${why} ${rows.map(rowKey).join(' ')} ${heights} ${foot?.size ?? ''}`
      ]
    ])
  )
  const carried = eases && Platform.OS === 'web'
  const head = [
    styles.row,
    { height: headerHeight ?? textRem(HEADER_HEIGHT_REM) }
  ]
  const bands = bandsOf(drawnColumns)
  const spansOf = (columns: DrawnColumns): TitleSpan[] =>
    columns.map(({ column, share }) => ({
      width: textRem(column.widthRem),
      share
    }))
  const banded = bands.some(({ band }) => band != null)
  const bandHead = [styles.row, { height: textRem(HEADER_HEIGHT_REM) }]
  const body = (row: R): StyleProp<ViewStyle> => [
    styles.row,
    rowHeight != null && styles.atTop,
    { height: rowHeight?.(row) ?? textRem(SPREADSHEET_ROW_REM) }
  ]
  /** One half of each row, which comes, goes and moves with its other half. */
  const half = (
    draw: (row: R) => React.ReactNode,
    onGone?: (key: string) => void
  ): React.ReactElement[] =>
    drawnRows.map(({ key, item, shown, fresh }) => (
      <Reveal
        key={key}
        shown={shown}
        // With Reduce Motion on, a named view cross-fades whole.
        appear={fresh && (view == null || !reduced)}
        fadesOut={view == null}
        paced
        eases={eases}
        resizes={rowHeight != null}
        layout={shown ? reordered : undefined}
        onGone={() => {
          onGone?.(key)
        }}
      >
        {shown && draw(item)}
      </Reveal>
    ))
  /** Each column's left edge once the ones going have gone. */
  const edges = new Map<string, number>()
  let edge = 0
  for (const column of columns) {
    edges.set(column.id, edge)
    edge += textRem(column.widthRem)
  }
  /** A column's head, in a box of its own where the column can go. */
  const inColumn = (
    { column, shown, share }: (typeof drawnColumns)[number],
    child: React.ReactElement
  ): React.ReactElement =>
    view == null ? (
      <React.Fragment key={column.id}>{child}</React.Fragment>
    ) : (
      <ColumnBox
        key={column.id}
        share={share}
        shown={shown}
        width={textRem(column.widthRem)}
        layout={columnsReordered}
      >
        {child}
      </ColumnBox>
    )
  /** A header's or a name's press, once an open cell's text is taken. */
  const pressed = (then: () => void) => (): void => {
    if (field.current?.commit() !== false) then()
  }
  const headTitle = (column: SpreadsheetColumn): React.ReactElement => {
    const width = { width: textRem(column.widthRem) }
    return column.onPress == null ? (
      <Text
        accessibilityLabel={column.spoken}
        style={[styles.headCell, styles.headText, width]}
      >
        {column.title}
      </Text>
    ) : (
      <Pressable
        ref={hoverTitle(column.spoken)}
        accessibilityRole="button"
        accessibilityLabel={column.spoken ?? column.title}
        style={state => [
          styles.headCell,
          styles.headButton,
          width,
          state.pressed && styles.pressed
        ]}
        onPress={pressed(column.onPress)}
      >
        <Text numberOfLines={3} style={[styles.headText, styles.link]}>
          {column.title}
        </Text>
      </Pressable>
    )
  }
  const table = (
    <View style={styles.table}>
      <View
        style={[
          styles.names,
          { width: textRem(phone ? PHONE_NAMES_REM : WIDE_NAMES_REM) }
        ]}
      >
        {banded && <View style={bandHead} />}
        <View style={head}>
          <Text style={[styles.name, styles.headText]}>{nameTitle}</Text>
        </View>
        {half(row => (
          <View
            style={[
              body(row),
              row.tint != null && { backgroundColor: row.tint }
            ]}
          >
            {picture != null ? (
              <View
                style={[
                  styles.pictured,
                  { height: textRem(SPREADSHEET_ROW_REM) - 1 }
                ]}
              >
                {picture(row)}
                <Text numberOfLines={2} style={[styles.rowName, styles.grows]}>
                  {row.name}
                </Text>
              </View>
            ) : onPressRow == null ? (
              <Text
                numberOfLines={2}
                style={[
                  styles.name,
                  styles.rowName,
                  row.tint != null && styles.onTint
                ]}
              >
                {row.name}
              </Text>
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={row.name}
                style={state => [
                  styles.name,
                  styles.nameButton,
                  state.pressed && styles.pressed
                ]}
                onPress={pressed(() => {
                  onPressRow(row)
                })}
              >
                <Text numberOfLines={2} style={[styles.rowName, styles.link]}>
                  {row.name}
                </Text>
              </Pressable>
            )}
          </View>
        ))}
      </View>
      <View style={styles.cells}>
        <WideTable titled={banded}>
          {banded && (
            <View style={bandHead}>
              {bands.map(({ band, columns }) => (
                <BandBox
                  key={band?.id ?? columns[0].key}
                  columns={columns}
                  layout={columnsReordered}
                >
                  {band != null && (
                    <View
                      style={[
                        styles.band,
                        {
                          height: textRem(HEADER_HEIGHT_REM) - 1,
                          backgroundColor: band.tint
                        }
                      ]}
                    >
                      <WideTableTitle
                        before={spansOf(
                          drawnColumns.slice(
                            0,
                            drawnColumns.indexOf(columns[0])
                          )
                        )}
                        over={spansOf(columns)}
                      >
                        <Text
                          testID={`spreadsheet-band-${band.id}`}
                          numberOfLines={2}
                          style={[styles.rowName, styles.onTint, styles.cell]}
                        >
                          {band.title}
                        </Text>
                      </WideTableTitle>
                    </View>
                  )}
                </BandBox>
              ))}
            </View>
          )}
          <View style={head}>
            {drawnColumns.map(at => inColumn(at, headTitle(at.column)))}
          </View>
          {half(
            row => (
              <View style={body(row)}>
                {drawnColumns.map(({ column, shown, share }) => (
                  <CellNode.Provider key={column.id} value={cell(row, column)}>
                    <CellBox
                      rowId={row.id}
                      columnId={column.id}
                      nodes={nodes}
                      width={textRem(column.widthRem)}
                      x={view == null ? undefined : edges.get(column.id)}
                      share={view == null ? undefined : share}
                      shown={shown}
                      uncut={eases}
                      layout={columnsReordered}
                    />
                  </CellNode.Provider>
                ))}
              </View>
            ),
            drawn.gone
          )}
          {!phone && (
            <Reveal
              eases
              resizes
              shown={foot != null}
              appear
              testID="spreadsheet-foot"
            >
              <View style={styles.foot}>
                {bands.map(({ band, columns }) => (
                  <BandBox
                    key={band?.id ?? columns[0].key}
                    columns={columns}
                    layout={columnsReordered}
                  >
                    <InPlaceFade
                      id={foot?.bandId === band?.id ? 'foot' : 'none'}
                    >
                      {foot?.bandId === band?.id && (
                        <View style={styles.footCell}>{foot?.content}</View>
                      )}
                    </InPlaceFade>
                  </BandBox>
                ))}
              </View>
            </Reveal>
          )}
        </WideTable>
      </View>
    </View>
  )
  const card = (
    <Animated.View
      layout={resized.has(TABLE) && !carried ? undefined : moved}
      style={styles.card}
      testID={testID}
    >
      {table}
      {phone && (
        <Reveal
          eases
          resizes
          shown={foot != null}
          appear
          testID="spreadsheet-foot"
        >
          <InPlaceFade id={foot?.bandId ?? 'none'}>
            <View style={[styles.footCell, styles.footAcross]}>
              {foot?.content}
            </View>
          </InPlaceFade>
        </Reveal>
      )}
      <Reveal eases={eases} resizes shown={why !== ''}>
        <InPlaceFade id={why} hold>
          <Text accessibilityRole="alert" style={styles.error}>
            {why}
          </Text>
        </InPlaceFade>
      </Reveal>
    </Animated.View>
  )
  return (
    <TableContext.Provider value={actions}>
      {view == null ? (
        card
      ) : (
        <InPlaceFade id={reduced ? view : 'moving'}>{card}</InPlaceFade>
      )}
    </TableContext.Provider>
  )
}

/** The table's own key for `useMovedAround`. */
const TABLE = 'table'

/** Room for a head of two lines, as the division grid's. */
const HEADER_HEIGHT_REM = 3.25

const getStyles = cacheStyles((theme: Theme) => ({
  card: {
    backgroundColor: theme.cardBackgroundColor,
    borderRadius: theme.rem(0.75),
    paddingVertical: theme.rem(0.25),
    overflow: 'hidden' as const
  },
  table: { flexDirection: 'row' as const },
  // A rule down the names' side, where the cells slide under. However large
  // the text, the cells keep room to be read in beside the names.
  names: {
    flexShrink: 0,
    maxWidth: '60%' as const,
    borderRightWidth: 1,
    borderRightColor: theme.defaultBorderColor
  },
  // As wide as the cells, or the rest of the card, scrolling within it.
  cells: { flexGrow: 1, flexShrink: 1 },
  row: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    borderBottomWidth: 1,
    borderBottomColor: theme.defaultBorderColor
  },
  headText: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.75),
    color: theme.secondaryTextColor,
    textTransform: 'uppercase' as const
  },
  headCell: { paddingHorizontal: theme.rem(0.375) },
  headButton: { paddingVertical: theme.rem(0.5) },
  link: { color: theme.linkTextColor },
  name: { flex: 1, paddingHorizontal: theme.rem(1) },
  nameButton: {
    alignSelf: 'stretch' as const,
    justifyContent: 'center' as const
  },
  rowName: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    color: theme.primaryTextColor
  },
  onTint: { color: '#FFFFFF' },
  // A row that takes on a second line keeps its first where it was.
  atTop: { alignItems: 'flex-start' as const },
  pictured: {
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.rem(0.5),
    paddingLeft: theme.rem(1),
    paddingRight: theme.rem(0.375)
  },
  grows: { flex: 1 },
  band: { justifyContent: 'center' as const },
  foot: {
    flexDirection: 'row' as const,
    alignItems: 'flex-start' as const
  },
  footCell: {
    paddingHorizontal: theme.rem(0.375),
    paddingVertical: theme.rem(0.5)
  },
  footAcross: { paddingHorizontal: theme.rem(1) },
  cell: { paddingHorizontal: theme.rem(0.375) },
  button: { justifyContent: 'center' as const },
  value: { fontFamily: theme.regularTextFont },
  field: { borderWidth: 1, justifyContent: 'center' as const },
  input: {
    width: '100%' as const,
    padding: 0,
    fontFamily: theme.regularTextFont,
    color: theme.inputTextColor
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.dangerColor,
    paddingHorizontal: theme.rem(0.75),
    paddingVertical: theme.rem(0.5)
  },
  pressed: { opacity: PRESSED_OPACITY }
}))
