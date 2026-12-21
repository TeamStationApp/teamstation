/**
 * UI MOCKUP ONLY: the Auto-Scheduler's tables, laid out as the division grid
 * is (`DivisionScheduleGrid`): a frozen name column and cells that scroll
 * sideways in `WideTable`, with spreadsheet cells typed in place.
 */
import React, { useEffect, useRef, useState } from 'react'
import {
  Platform,
  Pressable,
  type StyleProp,
  Text,
  TextInput,
  type TextStyle,
  View,
  type ViewStyle
} from 'react-native'

import Animated, { Easing, LinearTransition } from 'react-native-reanimated'

import { useBreakpoint, WideTable } from '../../components'
import { FADE_IN, FADE_OUT } from '../../components/presenceMotion'
import { selectAllAfterFocus } from '../../components/GridNumberCell'
import { cacheStyles, type Theme, useTheme } from '../../theme/ThemeContext'

/** How rows and columns slide when a table re-sorts or one comes or goes. */
const MOVE = LinearTransition.duration(220).easing(Easing.out(Easing.cubic))

export interface CellPos {
  row: number
  col: number
}

export type Move = 'down' | 'up' | 'right' | 'left' | 'stay'

/** One open cell at a time, which Enter, Tab and the arrows move. */
export function useCellCursor(
  rows: number,
  cols: number,
  editable: (pos: CellPos) => boolean
): {
  editing: CellPos | undefined
  open: (pos: CellPos) => void
  close: () => void
  move: (from: CellPos, how: Move) => void
} {
  const [editing, setEditing] = useState<CellPos>()
  const move = (from: CellPos, how: Move): void => {
    if (how === 'stay') {
      setEditing(undefined)
      return
    }
    let { row, col } = from
    for (let i = 0; i < rows * cols; i++) {
      if (how === 'down') row += 1
      if (how === 'up') row -= 1
      if (how === 'right') col += 1
      if (how === 'left') col -= 1
      if (row < 0 || row >= rows || col < 0 || col >= cols) {
        setEditing(undefined)
        return
      }
      if (editable({ row, col })) {
        setEditing({ row, col })
        return
      }
    }
    setEditing(undefined)
  }
  return {
    editing,
    open: setEditing,
    close: () => {
      setEditing(undefined)
    },
    move
  }
}

/**
 * A cell typed in place: its value, or, while open, a text field with the
 * value selected. Enter commits and moves down, Shift+Enter up, Tab right,
 * Shift+Tab left, Esc cancels (web); a phone's Enter commits and moves down.
 * A refused text keeps the cell open with a red border.
 */
export function EditableCell({
  label,
  text,
  open,
  width,
  muted = false,
  disabled = false,
  rounded = false,
  fill = false,
  keyboard = 'decimal-pad',
  align = 'left',
  textStyle,
  onOpen,
  onCommit,
  onCancel
}: {
  label: string
  text: string
  open: boolean
  width: number
  muted?: boolean
  disabled?: boolean
  /** A rounded text field, as a name cell's. */
  rounded?: boolean
  /**
   * Fills its cell's height, drawn as a text field box the whole cell
   * opens, as a group's name is.
   */
  fill?: boolean
  keyboard?: 'decimal-pad' | 'number-pad' | 'default'
  align?: 'left' | 'center'
  textStyle?: StyleProp<TextStyle>
  onOpen: () => void
  /** True when the text is taken; false keeps the cell open. */
  onCommit: (text: string, move: Move) => boolean
  onCancel: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [draft, setDraft] = useState(text)
  const [refused, setRefused] = useState(false)
  const input = useRef<React.ComponentRef<typeof TextInput>>(null)
  const done = useRef(false)
  useEffect(() => {
    if (open) {
      setDraft(text)
      setRefused(false)
      done.current = false
      input.current?.focus()
      selectAllAfterFocus(input.current, () => text.length)
    }
    // Opening reads the text as it is then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  const commit = (move: Move): void => {
    if (done.current) return
    const taken = onCommit(draft, move)
    if (taken) done.current = true
    else {
      setRefused(true)
      selectAllAfterFocus(input.current, () => draft.length)
    }
  }
  const cellStyle: StyleProp<ViewStyle> = [
    styles.cell,
    { width: theme.rem(width) },
    align === 'center' && styles.centered,
    fill && styles.fill
  ]
  if (open)
    return (
      <View style={[cellStyle, styles.openCell]}>
        <TextInput
          ref={input}
          accessibilityLabel={`Edit ${label}`}
          value={draft}
          keyboardType={keyboard}
          returnKeyType="next"
          blurOnSubmit={false}
          onChangeText={next => {
            setRefused(false)
            setDraft(next)
          }}
          onSubmitEditing={() => {
            commit('down')
          }}
          onKeyPress={event => {
            if (Platform.OS !== 'web') return
            const native = event.nativeEvent as unknown as {
              key: string
              shiftKey?: boolean
            }
            const prevent = (): void => {
              ;(event as unknown as { preventDefault?: () => void }).preventDefault?.()
            }
            if (native.key === 'Enter') {
              prevent()
              commit(native.shiftKey === true ? 'up' : 'down')
            } else if (native.key === 'Tab') {
              prevent()
              commit(native.shiftKey === true ? 'left' : 'right')
            } else if (native.key === 'Escape') {
              prevent()
              done.current = true
              onCancel()
            }
          }}
          onBlur={() => {
            commit('stay')
          }}
          style={[
            styles.value,
            textStyle,
            styles.input,
            rounded && styles.rounded,
            refused && styles.refused,
            align === 'center' && styles.centerText
          ]}
        />
      </View>
    )
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${text}`}
      disabled={disabled}
      style={({ pressed }) => [cellStyle, pressed && styles.pressed]}
      onPress={onOpen}
    >
      <View style={fill && styles.fillBox}>
        <Text
          numberOfLines={2}
          style={[
            styles.value,
            disabled ? styles.fixed : styles.link,
            muted && styles.muted,
            textStyle,
            align === 'center' && styles.centerText
          ]}
        >
          {text}
        </Text>
      </View>
    </Pressable>
  )
}

export interface TableRow {
  id: string
  /** Drawn before the name: a check box. */
  leading?: React.ReactNode
  name: string
  onPressName?: () => void
  /** A filled row: a group's colour, with white text. */
  tint?: string
  /** A fill for a selected row. */
  highlighted?: boolean
}

export interface TableColumn {
  id: string
  title: string
  widthRem: number
  /** Header text that presses, as a focusable field. */
  onPressTitle?: () => void
  titleLink?: boolean
}

/**
 * The grid's frame: a frozen name column headed `nameTitle`, and cells that
 * scroll sideways beside it. `cell` draws each body cell.
 */
export function MockTable({
  nameTitle,
  nameIcon,
  rows,
  columns,
  cell,
  testID,
  nameWidthRem
}: {
  nameTitle: string
  /** Drawn before the name column's title: a league's emblem. */
  nameIcon?: React.ReactNode
  rows: TableRow[]
  columns: TableColumn[]
  cell: (row: TableRow, column: TableColumn, rowIndex: number, colIndex: number) => React.ReactNode
  testID?: string
  nameWidthRem?: number
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const phone = useBreakpoint() === 'phone'
  const head = [styles.row, styles.head]
  const body = [styles.row, styles.body]
  return (
    <View style={styles.card} testID={testID}>
      <View style={styles.table}>
        <View
          style={[
            styles.names,
            { width: theme.rem(nameWidthRem ?? (phone ? 10 : 12)) }
          ]}
        >
          <View style={[head, nameIcon != null && styles.headWithIcon]}>
            {nameIcon}
            <Text
              numberOfLines={2}
              style={[
                nameIcon == null ? styles.name : styles.nameBesideIcon,
                styles.headText
              ]}
            >
              {nameTitle}
            </Text>
          </View>
          {rows.map(row => (
            <Animated.View
              key={row.id}
              entering={FADE_IN}
              exiting={FADE_OUT}
              layout={MOVE}
              style={[
                body,
                styles.nameRow,
                row.tint != null && { backgroundColor: row.tint },
                row.highlighted === true && styles.highlighted
              ]}
            >
              {row.leading}
              <Pressable
                accessibilityRole={row.onPressName == null ? undefined : 'link'}
                disabled={row.onPressName == null}
                style={({ pressed }) => [styles.nameLink, pressed && styles.pressed]}
                onPress={row.onPressName}
              >
                <Text
                  numberOfLines={2}
                  style={[
                    styles.rowName,
                    row.onPressName != null && styles.link,
                    row.tint != null && styles.onTint
                  ]}
                >
                  {row.name}
                </Text>
              </Pressable>
            </Animated.View>
          ))}
        </View>
        <View style={styles.cells}>
          <WideTable>
            <View style={head}>
              {columns.map(column => (
                <Animated.View
                  key={column.id}
                  entering={FADE_IN}
                  exiting={FADE_OUT}
                  layout={MOVE}
                  style={styles.headCell}
                >
                {column.onPressTitle == null ? (
                  <Text
                    numberOfLines={3}
                    style={[
                      styles.cell,
                      styles.headText,
                      { width: theme.rem(column.widthRem) }
                    ]}
                  >
                    {column.title}
                  </Text>
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Focus ${column.title}`}
                    style={({ pressed }) => [
                      styles.cell,
                      { width: theme.rem(column.widthRem) },
                      pressed && styles.pressed
                    ]}
                    onPress={column.onPressTitle}
                  >
                    <Text
                      numberOfLines={3}
                      style={[styles.headText, column.titleLink === true && styles.headLink]}
                    >
                      {column.title}
                    </Text>
                  </Pressable>
                )}
                </Animated.View>
              ))}
            </View>
            {rows.map((row, rowIndex) => (
              <Animated.View
                key={row.id}
                entering={FADE_IN}
                exiting={FADE_OUT}
                layout={MOVE}
                style={[body, row.highlighted === true && styles.highlighted]}
              >
                {columns.map((column, colIndex) => (
                  <Animated.View
                    key={column.id}
                    entering={FADE_IN}
                    exiting={FADE_OUT}
                    layout={MOVE}
                    style={styles.bodyCell}
                  >
                    {cell(row, column, rowIndex, colIndex)}
                  </Animated.View>
                ))}
              </Animated.View>
            ))}
          </WideTable>
        </View>
      </View>
    </View>
  )
}

/** A cell that only shows a value. */
export function ValueCell({
  text,
  widthRem,
  fixed = true,
  onTint = false,
  dash = false
}: {
  text: string
  widthRem: number
  fixed?: boolean
  onTint?: boolean
  dash?: boolean
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  return (
    <View style={[styles.cell, { width: theme.rem(widthRem) }]}>
      <Text
        style={[
          styles.value,
          fixed ? styles.fixed : styles.link,
          dash && styles.muted,
          onTint && styles.onTint
        ]}
      >
        {text}
      </Text>
    </View>
  )
}

export const getStyles = cacheStyles((theme: Theme) => ({
  card: {
    backgroundColor: theme.cardBackgroundColor,
    borderRadius: theme.rem(0.75),
    paddingVertical: theme.rem(0.25),
    overflow: 'hidden' as const
  },
  table: { flexDirection: 'row' as const },
  names: {
    flexShrink: 0,
    borderRightWidth: 1,
    borderRightColor: theme.defaultBorderColor
  },
  cells: { flexGrow: 1, flexShrink: 1 },
  row: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    borderBottomWidth: 1,
    borderBottomColor: theme.defaultBorderColor
  },
  head: { height: theme.rem(3.25) },
  body: { height: theme.rem(4) },
  headText: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.75),
    color: theme.secondaryTextColor,
    textTransform: 'uppercase' as const
  },
  headLink: { color: theme.linkTextColor },
  nameRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    paddingLeft: theme.rem(1)
  },
  nameLink: {
    flex: 1,
    minHeight: theme.rem(3),
    justifyContent: 'center' as const,
    paddingHorizontal: theme.rem(0.75)
  },
  rowName: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    color: theme.primaryTextColor
  },
  name: { paddingHorizontal: theme.rem(1) },
  headCell: { alignSelf: 'stretch' as const, flexDirection: 'row' as const },
  bodyCell: { alignSelf: 'stretch' as const, flexDirection: 'row' as const },
  headWithIcon: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.rem(0.5),
    paddingLeft: theme.rem(1)
  },
  nameBesideIcon: { flex: 1, paddingRight: theme.rem(0.5) },
  cell: {
    alignSelf: 'stretch' as const,
    paddingHorizontal: theme.rem(0.375),
    paddingVertical: theme.rem(0.5),
    justifyContent: 'center' as const
  },
  centered: { alignItems: 'center' as const },
  openCell: { paddingVertical: 4 },
  value: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.primaryTextColor
  },
  input: {
    width: '100%' as const,
    flex: 1,
    paddingHorizontal: 4,
    paddingVertical: 0,
    borderWidth: 1,
    borderColor: '#1565C0'
  },
  rounded: { borderRadius: theme.rem(0.5), paddingHorizontal: theme.rem(0.5) },
  fill: { flex: 1 },
  fillBox: {
    flex: 1,
    justifyContent: 'center' as const,
    borderWidth: 1,
    borderColor: theme.inputBorderColor,
    borderRadius: theme.rem(0.5),
    paddingHorizontal: theme.rem(0.5),
    backgroundColor: theme.inputBackgroundColor
  },
  refused: { borderColor: theme.dangerColor, borderWidth: 2 },
  centerText: { textAlign: 'center' as const },
  link: { color: theme.linkTextColor },
  fixed: { color: theme.primaryTextColor },
  muted: { color: theme.tertiaryTextColor },
  onTint: { color: '#FFFFFF' },
  highlighted: { backgroundColor: theme.highlightRowActiveBackground },
  pressed: { opacity: 0.6 }
}))
