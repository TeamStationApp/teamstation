import React, { useEffect, useMemo, useRef } from 'react'
import { Pressable, Text, View } from 'react-native'

import { pillPadding } from '../theme/pill'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { InPlaceFade } from './InPlaceFade'
import { CarriedFade } from './Moved'
import { Reveal } from './Reveal'

export interface SectionHeaderProps {
  title: string
  /** A count or a note, set quietly to the right of the title. */
  note?: string
  /** An optional action at the far right, e.g. "Full Schedule →". */
  actionLabel?: string
  onAction?: () => void
  actionPill?: boolean
  /**
   * Small pills at the far right, e.g. `Add` and `Create`. Each names its
   * section in its accessible label, since several headers carry the same
   * words on one page.
   */
  actions?: HeaderAction[]
  /**
   * `actions` may join once the screen has loaded: it is as tall as they are
   * from its first draw, so nothing below it moves when they do.
   */
  awaitsActions?: boolean
  /**
   * Small pills drawn immediately before the `note`, the same as `actions`:
   * an add beside the count of what it adds to.
   */
  noteActions?: HeaderAction[]
  /**
   * Eases to the height of its `noteActions` when the first joins a header
   * already drawn, moving what is below it; it is as tall as its count until
   * then, and stays as tall as they are after. Not with `actions`.
   */
  easesHeight?: boolean
  /**
   * The lines the title may take before it is cut short: more than one for
   * a long title beside several actions on a phone.
   */
  titleLines?: number
  /**
   * Draws the title in tracked capitals; false draws it as it is written, in
   * the same size and weight with no tracking (`StepHeader`).
   */
  uppercase?: boolean
  /** Its title crosses to a new one where it stands, as its count always does. */
  crosses?: boolean
}

/** A small header pill, naming its section in its accessible label. */
export interface HeaderAction {
  label: string
  accessibilityLabel?: string
  testID?: string
  onPress: () => void
}

/**
 * `GAME VIDEO LIBRARY   9 Total Replays` — the small caps rule that separates
 * the stacked sections of a screen.
 *
 * Uppercase with wide tracking, which is the one place the designs were
 * consistent, and it earns its keep: it reads as furniture rather than as
 * content, so a section title is never mistaken for a team name.
 */
export function SectionHeader(props: SectionHeaderProps): React.ReactElement {
  const {
    title,
    note,
    actionLabel,
    onAction,
    actionPill = false,
    actions = [],
    awaitsActions = false,
    noteActions = [],
    easesHeight = false,
    titleLines = 1,
    uppercase = true,
    crosses = false
  } = props
  const styles = getStyles(useTheme())
  // The pills and the note on the header's first draw stand there at once, so
  // a screen looks and measures as it loads; one that joins later fades in,
  // and one that leaves fades out where it stood. One that goes with its
  // header has no fade of its own: an `exiting` would play once the part that
  // holds the header had faded, and bring it back.
  const drawn = useRef(false)
  useEffect(() => {
    drawn.current = true
  }, [])
  const had = useRef({ note: false, noteActions: false, actions: false })
  if (note != null) had.current.note = true
  if (noteActions.length > 0) had.current.noteActions = true
  if (actions.length > 0) had.current.actions = true
  /**
   * The pills at one place as one group: a new set (Sort and Add for Cancel
   * and Done) fades in where the old one fades out, drawn over it, so nothing
   * beside them moves while they cross. As tall with none (a save under way),
   * so the old ones fade where they stood.
   */
  const pills = (
    from: 'note' | 'end',
    set: HeaderAction[]
  ): React.ReactElement => (
    <InPlaceFade
      id={set.map(action => action.label).join('\n')}
      // Pills that join a header already drawn fade in too.
      appear={drawn.current}
      anchor="end"
      style={[styles.held, easesHeight && styles.asCount]}
    >
      <View style={styles.right}>
        {set.map(action => (
          <React.Fragment key={action.label}>
            {pillBody(from, action)}
          </React.Fragment>
        ))}
      </View>
    </InPlaceFade>
  )
  function pillBody(
    from: 'note' | 'end',
    action: HeaderAction
  ): React.ReactElement {
    return (
      <Pressable
        testID={action.testID}
        accessibilityRole="button"
        accessibilityLabel={action.accessibilityLabel ?? action.label}
        onPress={() => {
          action.onPress()
        }}
        hitSlop={8}
        style={({ pressed }) => [styles.target, pressed && styles.pressed]}
      >
        <View
          testID={
            from === 'note'
              ? 'settings-pill-note-action'
              : 'settings-pill-header-action'
          }
          style={styles.smallPill}
        >
          <Text style={styles.smallPillText}>{action.label}</Text>
        </View>
      </Pressable>
    )
  }

  // The same elements while they read the same, so an `InPlaceFade` has nothing
  // new to draw as the header's host draws again.
  const words = useMemo(
    () => (
      <Text
        style={[
          styles.title,
          !uppercase && styles.asWritten,
          crosses && styles.ownWidth
        ]}
        numberOfLines={titleLines}
      >
        {uppercase ? title.toUpperCase() : title}
      </Text>
    ),
    [title, titleLines, uppercase, crosses, styles]
  )
  const count = useMemo(
    () =>
      note != null && (
        <View testID="settings-pill-count" style={styles.note}>
          <Text style={styles.noteLabel} numberOfLines={1}>
            {note}
          </Text>
        </View>
      ),
    [note, styles]
  )

  return (
    // Once it has held pills, or while it awaits them, as tall as they are
    // while it has none (a save under way), so the section below does not jump
    // up and back.
    <View
      style={[
        styles.row,
        (awaitsActions || had.current.actions) && styles.held
      ]}
    >
      {crosses ? (
        // As wide as the header leaves it, so an old title longer than the
        // new one keeps its line as it fades out.
        <InPlaceFade id={title} style={styles.words}>
          {words}
        </InPlaceFade>
      ) : (
        words
      )}
      <View style={styles.right}>
        {easesHeight && (
          // Alone in giving the header its height, on every frame: the title,
          // the count and the pills keep to its middle as it grows, and none
          // is cut.
          <View testID="section-header-strut" style={styles.strut}>
            <Reveal resizes leavesAtOnce>
              <View
                style={had.current.noteActions ? styles.tall : styles.low}
              />
            </Reveal>
          </View>
        )}
        {had.current.noteActions && pills('note', noteActions)}
        {had.current.note && (
          // Each count in a pill of its own width, the old one leaving from
          // the same right edge: one pill would change its width in a frame.
          <CarriedFade
            id={note ?? ''}
            appear={drawn.current}
            anchor="end"
            hold
            style={styles.count}
          >
            {count}
          </CarriedFade>
        )}
        {actionLabel != null && onAction != null && (
          <Pressable
            accessibilityRole="button"
            onPress={onAction}
            style={({ pressed }) => [styles.target, pressed && styles.pressed]}
          >
            <View
              testID={actionPill ? 'settings-pill-header-action' : undefined}
              style={actionPill && styles.actionPill}
            >
              <Text style={styles.action}>{actionLabel}</Text>
            </View>
          </Pressable>
        )}
        {had.current.actions && pills('end', actions)}
      </View>
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.rem(theme.spaceSmRem)
  },
  title: {
    flexShrink: 1,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.8125),
    fontWeight: '700',
    letterSpacing: theme.rem(0.0625),
    color: theme.secondaryTextColor
  },
  asWritten: { letterSpacing: 0 },
  words: { flex: 1 },
  // So a count that grows beside it moves no edge of it.
  ownWidth: { alignSelf: 'flex-start' as const },
  held: { minHeight: 48 },
  // Pills that take the count's height of the header, drawn and pressed over
  // all of their own.
  asCount: { marginVertical: Math.min(0, (theme.rem(1.5) - 48) / 2) },
  // No width, and no gap after it.
  strut: { width: 0, marginRight: -theme.rem(theme.spaceSmRem) },
  low: { height: theme.rem(1.5) },
  tall: { height: 48 },
  // As tall with no count, which fades out where it stood.
  count: { minHeight: theme.rem(1.5) },
  right: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceSmRem)
  },
  note: {
    height: theme.rem(1.5),
    minHeight: theme.rem(1.5),
    justifyContent: 'center' as const,
    backgroundColor: theme.containerBackgroundColor,
    paddingHorizontal: pillPadding(theme.rem(1.5)),
    borderRadius: theme.radiusPill,
    overflow: 'hidden' as const
  },
  noteLabel: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.secondaryTextColor
  },
  action: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    fontWeight: '600',
    color: theme.activeColor
  },
  actionPill: {
    backgroundColor: theme.containerBackgroundColor,
    borderRadius: theme.radiusPill,
    paddingHorizontal: pillPadding(theme.rem(2.75)),
    height: theme.rem(2.75),
    minHeight: theme.rem(2.75),
    justifyContent: 'center' as const
  },
  smallPill: {
    backgroundColor: theme.containerBackgroundColor,
    borderRadius: theme.radiusPill,
    paddingHorizontal: pillPadding(theme.rem(1.75)),
    height: theme.rem(1.75),
    minHeight: theme.rem(1.75),
    justifyContent: 'center' as const
  },
  target: { minHeight: 48, justifyContent: 'center' as const },
  smallPillText: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.8125),
    fontWeight: '600',
    color: theme.activeColor
  },
  pressed: {
    opacity: 0.6
  }
}))
