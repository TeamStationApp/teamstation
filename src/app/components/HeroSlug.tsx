import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'

import { announceChatArrival } from '../chat/chatAnnouncements'
import { copyChatText } from '../chat/chatClipboard'
import { lstrings, sprintf } from '../locales/strings'
import { PLAN_CELL_FONT_FAMILY } from '../scoring/plan/planLayout'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ButtonIcon } from './ButtonIcon'
import { Expanding } from './Expanding'
import { StateCrossFade } from './StateCrossFade'

export interface HeroSlugProps {
  /**
   * Whose slug it is, which gives its side of the card: a group's stands at
   * the right with its copy button after it, a person's at the left with the
   * button before it.
   */
  of: 'group' | 'person'
  /** Their name, for the button's label. */
  name: string
  slug?: string
  /**
   * Keeps the line's height and a person's slug's width while there is no
   * slug, for a card drawn before the read that brings it: the slug then
   * fades in where it stands, and nothing moves. Without it the line opens
   * once there is a slug, and closes when there is none.
   */
  room?: boolean
  /** The gap its card leaves between its children. */
  gap?: number
}

/** The button's icon, which grows with the text on a phone. */
const ICON_REM = 1.25

/** How long the button says what became of a press. */
const TOLD_MS = 2000

/** A person's slug is always this long. */
const EMPTY = '\u00a0'.repeat(13)

/**
 * The last line of a group's or a person's hero card: their slug, whole, in a
 * fixed-width font, and the button that copies it. The button's icon becomes
 * a check, or a cross when nothing could be copied, for two seconds.
 */
export function HeroSlug({
  of,
  name,
  slug,
  room = false,
  gap = 0
}: HeroSlugProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [told, setTold] = useState<'copied' | 'failed'>()
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      clearTimeout(timer.current)
    }
  }, [])
  const tell = useCallback((outcome: 'copied' | 'failed'): void => {
    if (!mounted.current) return
    clearTimeout(timer.current)
    setTold(outcome)
    announceChatArrival(TOLD[outcome])
    timer.current = setTimeout(() => {
      setTold(undefined)
    }, TOLD_MS)
  }, [])

  const button = (
    <StateCrossFade id={slug == null ? '' : 'copy'}>
      {slug == null ? (
        <View aria-hidden style={[styles.copy, styles.unseen]}>
          <ButtonIcon name="content_copy" size={ICON_REM} />
        </View>
      ) : (
        <Pressable
          testID="hero-slug-copy"
          accessibilityRole="button"
          accessibilityLabel={
            name === ''
              ? lstrings.slug_copy
              : sprintf(lstrings.slug_copy_named, name)
          }
          hitSlop={theme.rem(0.25)}
          onPress={() => {
            copyChatText(slug).then(
              () => {
                tell('copied')
              },
              () => {
                tell('failed')
              }
            )
          }}
          style={styles.copy}
        >
          <StateCrossFade id={told ?? 'copy'}>
            <ButtonIcon
              name={
                told === 'copied'
                  ? 'check'
                  : told === 'failed'
                    ? 'close'
                    : 'content_copy'
              }
              size={ICON_REM}
              color={
                told === 'failed' ? theme.dangerColor : theme.secondaryTextColor
              }
            />
          </StateCrossFade>
        </Pressable>
      )}
    </StateCrossFade>
  )
  return (
    <Expanding
      testID="hero-slug-line"
      open={slug != null || room}
      // A group's slug can wrap, and its card may have kept one line for it.
      resize
      gap={gap}
      style={of === 'group' ? styles.group : styles.person}
    >
      <View style={[styles.line, of === 'group' && styles.lineAtRight]}>
        {of === 'person' && button}
        <StateCrossFade id={slug ?? ''} style={styles.words}>
          {slug == null ? (
            <Text aria-hidden style={styles.slug}>
              {EMPTY}
            </Text>
          ) : (
            <Text
              testID="hero-slug"
              selectable
              style={[styles.slug, of === 'group' && styles.slugAtRight]}
            >
              {slug}
            </Text>
          )}
        </StateCrossFade>
        {of === 'group' && button}
        <Text accessibilityLiveRegion="polite" style={styles.told}>
          {told == null ? '' : TOLD[told]}
        </Text>
      </View>
    </Expanding>
  )
}

const TOLD = {
  copied: lstrings.slug_copied,
  failed: lstrings.slug_copy_failed
}

const getStyles = cacheStyles((theme: Theme) => ({
  // The button is larger than its icon by this much on each side. It lies over
  // the card's padding, at the side and below (`copy`), so that the icon lines
  // up with what the card holds.
  group: { marginRight: -theme.rem(0.625) },
  person: { marginLeft: -theme.rem(0.625), maxWidth: '100%' as const },
  line: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    minHeight: theme.rem(1.875)
  },
  lineAtRight: { justifyContent: 'flex-end' as const },
  // Around the icon, at whatever size the text makes it. With its `hitSlop`,
  // a target of 48 points at the least.
  copy: { padding: theme.rem(0.625), marginBottom: -theme.rem(0.625) },
  // It keeps the button's room until there is a slug to copy.
  unseen: { opacity: 0 },
  // As the button does, so that they are level with its icon, and two rows
  // need no more room than one.
  words: { flexShrink: 1, marginBottom: -theme.rem(0.625) },
  slug: {
    fontFamily: PLAN_CELL_FONT_FAMILY,
    fontSize: theme.rem(0.8125),
    color: theme.secondaryTextColor
  },
  slugAtRight: { textAlign: 'right' as const },
  // Read out, never seen.
  told: {
    position: 'absolute' as const,
    width: 1,
    height: 1,
    overflow: 'hidden' as const
  }
}))
