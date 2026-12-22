import React from 'react'
import { Pressable, Text, View } from 'react-native'
import Animated, { type BaseAnimationBuilder } from 'react-native-reanimated'

import {
  cacheStyles,
  ScopedThemeProvider,
  type Theme,
  useTheme
} from '../theme/ThemeContext'
import { ButtonIcon } from './ButtonIcon'
import { CardDivider } from './Card'
import { CrossFade } from './CrossFade'
import { ListCard } from './ListCard'
import { CarriedFade, useWordsAfterMove } from './Moved'
import { Reveal } from './Reveal'
import { useMotionPreference } from './useMotionPreference'

/** A relationship's identity and its independent right-hand action. */
export function ActionRow({
  title,
  detail,
  leading,
  end,
  onOpen,
  openLabel,
  extra,
  separateEndAction = false,
  fades = false,
  layout
}: {
  title: string
  detail?: string
  leading?: React.ReactNode
  end?: React.ReactNode
  onOpen?: () => void
  openLabel?: string
  separateEndAction?: boolean
  /** A second line of actions in the title's column, outside the open target. */
  extra?: React.ReactNode
  /**
   * New words take the old ones' place through a fade, and a detail that
   * comes or goes grows in or shrinks out; `end` stays as it is throughout.
   */
  fades?: boolean
  /**
   * With `fades`, `end`'s own move, when the detail comes or goes in one
   * render (`useMovedAround`).
   */
  layout?: BaseAnimationBuilder
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const reduced = useMotionPreference(true)
  const detailed = detail != null && detail !== ''
  const words =
    fades && !reduced ? (
      <FadingWords title={title} detail={detail} />
    ) : (
      <>
        <Text style={styles.name}>{title}</Text>
        {detailed && <Text style={styles.detail}>{detail}</Text>}
      </>
    )
  const chevron = onOpen != null && !separateEndAction && (
    <ButtonIcon name="chevron_right" />
  )
  return (
    <View style={styles.row} testID="relationship-action-row">
      <View style={styles.left}>
        {extra != null ? (
          // A second line of its own actions sits in the title's column, as a
          // detail would. The open target lies under the whole identity, so
          // those actions are never nested inside it.
          <View style={styles.identity}>
            {onOpen != null && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={openLabel ?? `Open ${title}`}
                onPress={onOpen}
                style={styles.underlay}
              />
            )}
            <View pointerEvents="none">{leading}</View>
            <View style={styles.words} pointerEvents="box-none">
              <View pointerEvents="none" style={styles.wordsTop}>
                {words}
              </View>
              {extra}
            </View>
            <View pointerEvents="none">{chevron}</View>
          </View>
        ) : onOpen == null ? (
          <Fading id={`${title}\n${detail ?? ''}`} on={fades && reduced}>
            <View style={styles.identity}>
              {leading}
              <View style={styles.words}>{words}</View>
            </View>
          </Fading>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={openLabel ?? `Open ${title}`}
            onPress={onOpen}
            style={styles.identity}
          >
            {leading}
            <View style={styles.words}>{words}</View>
            {chevron}
          </Pressable>
        )}
      </View>
      {separateEndAction && end != null ? (
        <View style={styles.endAction}>
          <View
            testID="relationship-action-divider"
            style={styles.endDivider}
          />
          {end}
        </View>
      ) : fades && end != null && end !== false ? (
        <Animated.View layout={layout} style={styles.end}>
          {end}
        </Animated.View>
      ) : (
        end
      )}
    </View>
  )
}

/** A row's words with motion on: each new one takes the old one's place. */
function FadingWords(props: {
  title: string
  detail?: string
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const title = useWordsAfterMove(props.title)
  const detail = useWordsAfterMove(props.detail)
  return (
    <>
      <Reveal resizes>
        <CrossFade id={title} hold>
          <Text style={styles.name}>{title}</Text>
        </CrossFade>
      </Reveal>
      <Reveal
        resizes
        shown={detail != null && detail !== ''}
        gapBefore={theme.rem(0.25)}
      >
        <CrossFade id={detail ?? ''} hold>
          <Text style={styles.detail}>{detail}</Text>
        </CrossFade>
      </Reveal>
    </>
  )
}

/**
 * With Reduce Motion on, all of a row's words fade at once, the old ones at
 * the height they had in the row, and none has an exit of its own (a
 * `Reveal`'s would play apart from that of a card that goes with it).
 */
function Fading({
  id,
  on,
  children
}: {
  id: string
  on: boolean
  children: React.ReactElement
}): React.ReactElement {
  return on ? (
    <CarriedFade id={id} hold>
      {children}
    </CarriedFade>
  ) : (
    children
  )
}

const cardThemes = new WeakMap<Theme, Theme>()

const sameColor = (a: string, b: string): boolean =>
  a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * Some themes use a light card surface with light canvas text. Their card
 * tokens (`cardDangerColor`, `cardSuccessColor`, `cardDetailColor`), and their
 * `secondaryTextColor`, `tertiaryTextColor` and `clearButtonColor`, must read
 * on that light card.
 */
function cardThemeOf(theme: Theme): Theme {
  if (!sameColor(theme.primaryTextColor, theme.cardBackgroundColor))
    return theme
  let cardTheme = cardThemes.get(theme)
  if (cardTheme == null) {
    cardTheme = {
      ...theme,
      // A light surface: its own dark variants, and links set apart from titles.
      isDark: false,
      primaryTextColor: theme.secondaryTextColor,
      secondaryTextColor: theme.cardDetailColor,
      activeColor: theme.tertiaryTextColor,
      textButtonPressedColor: theme.clearButtonColor,
      dangerColor: theme.cardDangerColor,
      successColor: theme.cardSuccessColor
    }
    cardThemes.set(theme, cardTheme)
  }
  return cardTheme
}

/** A shared card's contents, in colours that read on the card. */
export function CardThemeScope({
  children
}: {
  children: React.ReactNode
}): React.ReactElement {
  return (
    <ScopedThemeProvider theme={cardThemeOf(useTheme())}>
      {children}
    </ScopedThemeProvider>
  )
}

/** A bounded list's rows share one card; an unbounded list has none. */
export function ActionList({
  children,
  bounded = false,
  testID
}: {
  children: React.ReactNode
  bounded?: boolean
  testID?: string
}): React.ReactElement {
  if (bounded)
    return (
      <CardThemeScope>
        <ListCard testID={testID}>{children}</ListCard>
      </CardThemeScope>
    )
  return (
    <View testID={testID}>
      {React.Children.toArray(children).map((child, index) => (
        <React.Fragment key={React.isValidElement(child) ? child.key : index}>
          {index > 0 && <CardDivider />}
          {child}
        </React.Fragment>
      ))}
    </View>
  )
}
const getStyles = cacheStyles((theme: Theme) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(0.5),
    padding: theme.rem(theme.cardContentInsetRem),
    minHeight: 64
  },
  // Where a word that can be pressed stands by itself: at the row's top.
  end: { alignSelf: 'flex-start' },
  endAction: {
    alignSelf: 'stretch',
    justifyContent: 'center',
    paddingLeft: theme.rem(0.75),
    marginVertical: -theme.rem(theme.cardContentInsetRem)
  },
  endDivider: {
    position: 'absolute',
    left: 0,
    top: '10%',
    bottom: '10%',
    width: 1,
    backgroundColor: theme.defaultBorderColor
  },
  left: { flex: 1, minWidth: 0 },
  identity: {
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(0.75),
    minHeight: 48
  },
  words: { flex: 1, minWidth: 0, gap: theme.rem(0.25) },
  wordsTop: { gap: theme.rem(0.25) },
  underlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0
  },
  name: {
    fontFamily: theme.semiBoldTextFont,
    fontWeight: '600',
    fontSize: theme.rem(1.0625),
    color: theme.primaryTextColor
  },
  detail: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  }
}))
