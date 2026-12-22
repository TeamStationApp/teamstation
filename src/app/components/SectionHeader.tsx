import React, { useEffect, useRef } from 'react'
import { Pressable, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import { pillPadding } from '../theme/pill'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { CrossFade } from './CrossFade'
import { type HeaderAction, HeaderPill } from './HeaderPill'
import { FADE_IN, FADE_OUT } from './presenceMotion'

export type { HeaderAction }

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
    noteActions = [],
    titleLines = 1,
    uppercase = true
  } = props
  const styles = getStyles(useTheme())
  // The pills on the header's first draw stand there at once, so a screen
  // looks and measures as it loads; one that joins later fades in, and one
  // that leaves fades out where it stood.
  const drawn = useRef(false)
  useEffect(() => {
    drawn.current = true
  }, [])
  const hadActions = useRef(false)
  if (actions.length > 0) hadActions.current = true
  const notePill = (action: HeaderAction): React.ReactElement => (
    <Animated.View
      key={pillKey(action)}
      entering={drawn.current ? FADE_IN : undefined}
      exiting={FADE_OUT}
    >
      <HeaderPill action={action} from="note" />
    </Animated.View>
  )

  return (
    // Once it has held pills, as tall as they are while it has none (a save
    // under way), so the section below does not jump up and back.
    <View style={[styles.row, hadActions.current && styles.held]}>
      <Text
        style={[styles.title, !uppercase && styles.asWritten]}
        numberOfLines={titleLines}
      >
        {uppercase ? title.toUpperCase() : title}
      </Text>
      <View style={styles.right}>
        {noteActions.map(notePill)}
        {note != null && (
          <View testID="settings-pill-count" style={styles.note}>
            <Text style={styles.noteLabel}>{note}</Text>
          </View>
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
          // so nothing beside them moves while they cross. A pill whose label
          // changes under one `id` is the same pill, and stays.
          <CrossFade
            id={actions.map(pillKey).join('\n')}
            anchor="end"
            appear={drawn.current}
          >
            {/* As tall as the row when it is empty too, so the pills that
                leave fade out where they stood. */}
            <View style={[styles.right, styles.held]}>
              {actions.map(action => (
                <HeaderPill key={pillKey(action)} action={action} />
              ))}
            </View>
          </CrossFade>
        )}
      </View>
    </View>
  )
}

const pillKey = (action: HeaderAction): string => action.id ?? action.label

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
  target: { minHeight: 48, justifyContent: 'center' as const },
  pressed: {
    opacity: 0.6
  }
}))
