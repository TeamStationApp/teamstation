import React, { useEffect, useRef } from 'react'
import { Platform, Pressable, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type { ParentPreview } from '../../common/groupLinks'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Button } from './Button'
import { EasedHolds } from './EasedHolds'
import { InPlaceFade } from './InPlaceFade'
import { Modal } from './Modal'
import { useMovedTransition } from './presenceMotion'
import { Reveal } from './Reveal'
import { SheetPanel } from './SheetPanel'
import { useMotionPreference } from './useMotionPreference'

export interface BreakParentSheetProps {
  preview: ParentPreview
  busy?: boolean
  error?: string
  onBreak: () => void
  onKeep: () => void
  title?: string
  warning?: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
}

/**
 * The review that slides up before a parent link is broken, or, with Reduce
 * Motion on, fades in.
 *
 * The preview's first lines are the links that will go, one per effect, and
 * those lead in bold: they are what the person is deciding. What stays the
 * same and the divisions' time frames follow in the quieter style.
 */
export function BreakParentSheet(
  props: BreakParentSheetProps
): React.ReactElement {
  const {
    preview,
    busy = false,
    error = '',
    onBreak,
    onKeep,
    title = 'Review relationship changes',
    warning,
    confirmLabel = 'Break relationship',
    cancelLabel,
    danger = false
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const reduced = useMotionPreference(true)
  const refused = error !== ''
  // The button now on show: one replaces the other as the write starts and ends.
  const button = useRef<React.ComponentRef<typeof Pressable>>(null)
  const hadFocus = useRef(false)
  // In a browser the one pressed took the keyboard's focus with it. Once the
  // write is refused, the one that asks again has it, if nothing else took it.
  useEffect(() => {
    if (busy || !hadFocus.current) return
    hadFocus.current = false
    const { activeElement, body } = document
    if (activeElement == null || activeElement === body)
      (button.current as unknown as HTMLElement).focus({ preventScroll: true })
  }, [busy])
  // With Reduce Motion on, a refusal under them fades them to their new place.
  const words = useMovedTransition(String(refused))
  const changes = preview.explanation.slice(0, preview.effects.length)
  const notes = preview.explanation.slice(preview.effects.length)
  return (
    // Its buttons go faint and come back by easing, as its write starts and ends.
    <EasedHolds>
      <Modal
        transparent
        animationType={reduced ? 'fade' : 'slide'}
        visible
        onRequestClose={() => {
          if (!busy) onKeep()
        }}
      >
        <View style={styles.scrim}>
          <Pressable
            accessibilityLabel="Keep relationship"
            style={styles.behind}
            disabled={busy}
            onPress={onKeep}
          />
          <View
            accessibilityRole="none"
            accessibilityLabel="Review relationship changes"
            style={styles.sheet}
          >
            <SheetPanel refused={refused} style={styles.panel} />
            <Animated.View layout={words} style={styles.words}>
              <View style={styles.grip} />
              {changes.map((line, index) => (
                <Text key={`change:${index}`} style={styles.change}>
                  {line}
                </Text>
              ))}
              <Text style={styles.title}>{title}</Text>
              {warning != null && <Text style={styles.note}>{warning}</Text>}
              {notes.map((line, index) => (
                <Text key={`note:${index}`} style={styles.note}>
                  {line}
                </Text>
              ))}
            </Animated.View>
            <Reveal shown={refused} gapBefore={theme.rem(theme.spaceSmRem)}>
              <Text accessibilityRole="alert" style={styles.error}>
                {error}
              </Text>
            </Reveal>
            <InPlaceFade id={busy ? 'busy' : 'ready'}>
              <Button
                label={confirmLabel}
                color={danger ? theme.dangerColor : undefined}
                busy={busy}
                pressRef={node => {
                  // Null comes from the one that has faded out.
                  if (node != null) button.current = node
                }}
                onPress={() => {
                  if (
                    Platform.OS === 'web' &&
                    document.activeElement ===
                      (button.current as unknown as Element)
                  )
                    hadFocus.current = true
                  onBreak()
                }}
              />
            </InPlaceFade>
            {cancelLabel == null ? (
              <Button
                label="Keep relationship"
                kind="secondary"
                disabled={busy}
                onPress={onKeep}
              />
            ) : (
              <Button
                label={cancelLabel}
                accessibilityLabel={cancelLabel}
                kind="text"
                textColor={theme.linkTextColor}
                style={styles.cancel}
                disabled={busy}
                onPress={onKeep}
              />
            )}
          </View>
        </View>
      </Modal>
    </EasedHolds>
  )
}

/** The width of the line round the sheet, in px. */
const PANEL_EDGE = 1

const getStyles = cacheStyles((theme: Theme) => ({
  cancel: { alignSelf: 'center' },
  scrim: { flex: 1, justifyContent: 'flex-end' },
  behind: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: theme.overlayBackgroundColor
  },
  sheet: {
    width: '100%',
    maxWidth: theme.rem(36),
    alignSelf: 'center',
    // The panel behind draws its edge inside these.
    padding: theme.rem(theme.spaceLgRem) + PANEL_EDGE,
    paddingBottom: theme.rem(2) + PANEL_EDGE,
    gap: theme.rem(theme.spaceSmRem)
  },
  panel: {
    backgroundColor: theme.cardBackgroundColor,
    borderTopLeftRadius: theme.rem(theme.radiusLargeRem),
    borderTopRightRadius: theme.rem(theme.radiusLargeRem),
    borderWidth: PANEL_EDGE,
    borderColor: theme.defaultBorderColor
  },
  words: { gap: theme.rem(theme.spaceSmRem) },
  grip: {
    alignSelf: 'center',
    width: theme.rem(2.5),
    height: theme.rem(0.25),
    borderRadius: theme.radiusPill,
    backgroundColor: theme.defaultBorderColor,
    marginBottom: theme.rem(theme.spaceSmRem)
  },
  change: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.0625),
    fontWeight: '700',
    color: theme.primaryTextColor
  },
  title: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.9375),
    fontWeight: '600',
    color: theme.primaryTextColor,
    marginTop: theme.rem(theme.spaceSmRem)
  },
  note: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    lineHeight: theme.rem(1.35),
    color: theme.secondaryTextColor
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.dangerColor
  }
}))
