import React, { useId, useLayoutEffect, useRef } from 'react'
import { Platform, Pressable, ScrollView, Text, View } from 'react-native'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { CancelAction } from './CancelAction'
import { InPlaceFade } from './InPlaceFade'
import { RadioMark } from './RadioMark'
import { Reveal, useLeaving } from './Reveal'
import { Sheet } from './Sheet'

export interface ChoiceSheetProps {
  title: string
  choices: Choice[]
  /** Cancel stays in the link colour, as it does under a destructive choice. */
  linkCancel?: boolean
  scrollable?: boolean
  /**
   * Whether it is up; on by default. A host that keeps it drawn while
   * hidden lets it leave along the path it came by.
   */
  visible?: boolean
  onClose: () => void
}

interface Choice {
  label: string
  /**
   * What tells it from a choice with the same label, such as the id of the
   * group it names; its label when none is given.
   */
  id?: string
  /** A line under the label, which a screen reader says after it. */
  detail?: string
  /** Takes something away: its label in the danger colour. */
  destructive?: boolean
  /** Label in the link colour, in the same outline as the other choices. */
  link?: boolean
  /** The one a setting holds now: a mark at its right. */
  selected?: boolean
  /**
   * It opens another modal. iOS drops one presented while this sheet is still
   * being dismissed, so there `onPress` waits until the sheet has gone;
   * elsewhere it runs at once. Only for a host that hides the sheet with
   * `visible` and keeps it drawn: one unmounted never says it has gone.
   */
  opensModal?: boolean
  onPress: () => void
}

const choiceKey = (choice: Choice): string => choice.id ?? choice.label

/**
 * A short list of choices that slides up, e.g. what `Create` should make.
 * Choices that arrive after it is drawn (read once it is up) grow in, those
 * taken away collapse out, and a new title takes the old one's place through
 * a fade.
 */
export function ChoiceSheet(props: ChoiceSheetProps): React.ReactElement {
  const {
    title,
    choices,
    linkCancel,
    scrollable = false,
    visible,
    onClose
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  /** What a choice pressed waits to do until the sheet has gone. */
  const afterGone = useRef<(() => void) | undefined>(undefined)
  const choose = (choice: Choice): void => {
    onClose()
    if (choice.opensModal === true && Platform.OS === 'ios')
      afterGone.current = choice.onPress
    else choice.onPress()
  }
  const rows = (
    <ChoiceRows
      choices={choices}
      scrollable={scrollable}
      closing={visible === false}
      onChoose={choose}
    />
  )
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      onDismiss={() => {
        const next = afterGone.current
        afterGone.current = undefined
        next?.()
      }}
      closeLabel="Close"
      bottom={theme.rem(2)}
      style={[styles.sheet, scrollable && styles.limited]}
    >
      {/* The title drawn first stands; a later one fades in in its place. */}
      <InPlaceFade id={title} hold>
        <Text style={styles.title}>{title}</Text>
      </InPlaceFade>
      {scrollable ? (
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.choices}
        >
          {rows}
        </ScrollView>
      ) : (
        rows
      )}
      <CancelAction
        destructivePrimary={
          linkCancel === true ||
          (choices.length === 1 && choices[0].destructive === true)
        }
        label="Cancel"
        onPress={onClose}
      />
    </Sheet>
  )
}

/**
 * The sheet's choices, drawn anew each time it opens. Closing, it keeps the
 * ones it had: the choice made may be one no more, and leaves with the sheet.
 * One choice is made an opening: once it is, or the sheet is closing, a press
 * does nothing.
 */
function ChoiceRows(props: {
  choices: Choice[]
  scrollable: boolean
  closing: boolean
  onChoose: (choice: Choice) => void
}): React.ReactElement {
  const { choices, scrollable, closing, onChoose } = props
  const theme = useTheme()
  const gap = theme.rem(theme.spaceSmRem)
  const kept = useRef(choices)
  if (!closing) kept.current = choices
  const made = useRef(closing)
  useLayoutEffect(() => {
    made.current = closing
  })
  const { entries, gone } = useLeaving(kept.current, choiceKey)
  return (
    <>
      {entries.map(({ key, item, shown, fresh }, index) => (
        <Reveal
          key={key}
          shown={shown}
          appear={fresh}
          // In the sheet, the title comes before every choice; in the
          // scroller, the first choice has nothing before it.
          gapBefore={scrollable && index === 0 ? 0 : gap}
          onGone={() => {
            gone(key)
          }}
        >
          <ChoiceRow
            choice={item}
            onChoose={() => {
              if (made.current) return
              made.current = true
              onChoose(item)
            }}
          />
        </Reveal>
      ))}
    </>
  )
}

/**
 * One choice, named by its label alone. Its detail may be all that tells it
 * from a choice named alike, so a screen reader says it too: as a hint on a
 * phone, and on the web, where a label replaces the row's text, tied on by
 * its id, as `HeaderMenu` does.
 */
function ChoiceRow(props: {
  choice: Choice
  onChoose: () => void
}): React.ReactElement {
  const { choice, onChoose } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const describedBy = useId()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={choice.label}
      accessibilityHint={choice.detail}
      accessibilityState={
        choice.selected == null ? undefined : { selected: choice.selected }
      }
      aria-selected={choice.selected}
      aria-describedby={choice.detail == null ? undefined : describedBy}
      onPress={onChoose}
      style={({ pressed }) => [
        styles.choice,
        choice.selected != null && styles.marked,
        pressed && styles.pressed
      ]}
    >
      <View style={styles.words}>
        <Text
          style={[
            styles.label,
            choice.link === true && styles.link,
            choice.destructive === true && styles.destructive
          ]}
        >
          {choice.label}
        </Text>
        {choice.detail != null && (
          <Text id={describedBy} style={styles.detail}>
            {choice.detail}
          </Text>
        )}
      </View>
      {choice.selected != null && <RadioMark on={choice.selected} />}
    </Pressable>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  sheet: {
    backgroundColor: theme.cardBackgroundColor,
    borderWidth: 1,
    borderColor: theme.defaultBorderColor,
    padding: theme.rem(theme.spaceLgRem),
    gap: theme.rem(theme.spaceSmRem)
  },
  limited: { maxHeight: '95%' as const },
  scroll: { flexShrink: 1, flexGrow: 0 },
  choices: { gap: theme.rem(theme.spaceSmRem) },
  title: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.125),
    fontWeight: '700',
    color: theme.primaryTextColor
  },
  choice: {
    padding: theme.rem(theme.spaceMdRem),
    borderRadius: theme.rem(theme.radiusRem),
    borderWidth: 1,
    borderColor: theme.defaultBorderColor,
    gap: theme.rem(theme.spaceXsRem)
  },
  marked: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceMdRem)
  },
  words: { flexShrink: 1, flexGrow: 1, gap: theme.rem(theme.spaceXsRem) },
  label: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    fontWeight: '600',
    color: theme.primaryTextColor
  },
  destructive: { color: theme.dangerColor },
  link: { color: theme.linkTextColor },
  detail: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.secondaryTextColor
  },
  pressed: { opacity: 0.6 }
}))
