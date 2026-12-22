import React, { useEffect, useMemo, useRef } from 'react'
import { Pressable, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import { pillPadding } from '../theme/pill'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { InPlaceFade } from './InPlaceFade'
import { CarriedFade } from './Moved'
import { FADE_IN, FADE_OUT } from './presenceMotion'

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
    titleLines = 1,
    uppercase = true,
    crosses = false
  } = props
  const styles = getStyles(useTheme())
  // The pills and the note on the header's first draw stand there at once, so
  // a screen looks and measures as it loads; one that joins later fades in,
  // and one that leaves fades out where it stood.
  const drawn = useRef(false)
  useEffect(() => {
    drawn.current = true
  }, [])
  const hadActions = useRef(false)
  if (actions.length > 0) hadActions.current = true
  const pill =
    (from: 'note' | 'end') =>
    (action: HeaderAction): React.ReactElement => (
      <Animated.View
        key={`${from}:${action.label}`}
        entering={drawn.current ? FADE_IN : undefined}
        exiting={FADE_OUT}
      >
        {pillBody(from, action)}
      </Animated.View>
    )
  const endPill = (action: HeaderAction): React.ReactElement => (
    <React.Fragment key={action.label}>
      {pillBody('end', action)}
    </React.Fragment>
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
      style={[styles.row, (awaitsActions || hadActions.current) && styles.held]}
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
        {noteActions.map(pill('note'))}
        {note != null && (
          // Each count in a pill of its own width, the old one leaving from
          // the same right edge: one pill would change its width in a frame.
          <Animated.View
            entering={drawn.current ? FADE_IN : undefined}
            exiting={FADE_OUT}
          >
            <CarriedFade id={note} anchor="end" hold>
              {count}
            </CarriedFade>
          </Animated.View>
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
        {(actions.length > 0 || hadActions.current) && (
          // The end pills as one group: a new set (Sort and Add for Cancel
          // and Done) fades in where the old one fades out, drawn over it,
          // so nothing beside them moves while they cross. As tall with none
          // (a save under way), so the old ones fade where they stood.
          <InPlaceFade
            id={actions.map(action => action.label).join('\n')}
            // Pills that join a header already drawn fade in too.
            appear={drawn.current}
            anchor="end"
            style={styles.held}
          >
            <View style={styles.right}>{actions.map(endPill)}</View>
          </InPlaceFade>
        )}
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
