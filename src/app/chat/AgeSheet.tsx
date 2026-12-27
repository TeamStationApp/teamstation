import React, { useState } from 'react'
import { ScrollView, Text } from 'react-native'
import Animated from 'react-native-reanimated'

import { Button } from '../components/Button'
import { CancelAction } from '../components/CancelAction'
import { InPlaceFade } from '../components/InPlaceFade'
import { useMovedTransition } from '../components/presenceMotion'
import { Reveal } from '../components/Reveal'
import { Sheet } from '../components/Sheet'
import { useMotionPreference } from '../components/useMotionPreference'
import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { AgeEntry } from './AgeEntry'
import type { AgeAnswer } from './AgeGate'
import type { AppleAge } from './declaredAge'

/**
 * The age modal, or the under-13 notice. The modal asks somebody with no age
 * on file for one: their year and month of birth, or that they are 18 or
 * older, which it leaves out when Apple said 13 to 17. The chat rules sit
 * under its buttons, as the age they give accepts them. Closing it, by its
 * close control or the dimmed page, declines for now.
 */
export function AgeSheet(props: {
  /** Whether it is up; on by default. Hidden, it slides away as it last was. */
  visible?: boolean
  /** Which opening this is: another one starts at the choice again. */
  opening?: number
  mode: 'ask' | 'notice'
  apple: AppleAge
  busy?: boolean
  failed?: boolean
  onAnswer: (body: AgeAnswer) => void
  onDecline: () => void
}): React.ReactElement {
  const {
    visible = true,
    opening = 0,
    mode,
    apple,
    busy = false,
    failed = false,
    onAnswer,
    onDecline
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(theme.spaceMdRem)
  const notice = mode === 'notice'
  const [entering, setEntering] = useState(false)
  const [moves, setMoves] = useState(0)
  const reduced = useMotionPreference(true)
  const [opened, setOpened] = useState(opening)
  /** Turns between the choice and the birth entry. */
  const turnTo = (birth: boolean): void => {
    setEntering(birth)
    setMoves(count => count + 1)
  }
  if (opened !== opening) {
    setOpened(opening)
    if (entering) turnTo(false)
  }
  // Asked again after the notice, it starts at the choice too.
  if (notice && entering) setEntering(false)
  const appleMinor = typeof apple !== 'string' && apple.kind === 'minor'
  const step = notice ? 'notice' : entering ? 'birth' : 'choice'
  // The sheet stands on the page's bottom, so all that comes and goes moves
  // its words: with Reduce Motion they cross-fade to their new place.
  const moved = useMovedTransition(JSON.stringify([step, failed, moves]))
  // The scroller cuts off what fades outside it, so it moves whole, except
  // when what it holds changes its height: then each part of it moves.
  const scrollerMoved = useMovedTransition(String(moves))
  const partMoved = useMovedTransition(JSON.stringify([notice, failed]))
  /** The title or the body, the notice's taking the place of the question's. */
  const words = (
    layout: typeof moved,
    draw: (text: string) => React.ReactNode,
    asked: string,
    told: string
  ): React.ReactElement =>
    reduced ? (
      <>
        <Reveal shown={!notice} layout={layout}>
          {draw(asked)}
        </Reveal>
        <Reveal shown={notice} layout={layout}>
          {draw(told)}
        </Reveal>
      </>
    ) : (
      <InPlaceFade id={notice ? told : asked} hold>
        {draw(notice ? told : asked)}
      </InPlaceFade>
    )
  /**
   * One of its steps, growing in as the one before collapses out: gently, as
   * a phone draws the birth step's wheels while it grows.
   */
  const stepped = (
    name: typeof step,
    content: React.ReactNode
  ): React.ReactElement => (
    <Reveal shown={step === name} gentle gapBefore={gap} style={styles.step}>
      {content}
    </Reveal>
  )
  return (
    <Sheet
      visible={visible}
      onClose={onDecline}
      closeLabel={
        notice ? lstrings.chat_age_under13_ok : lstrings.chat_age_close
      }
      style={styles.sheet}
      testID="chat-age-sheet"
    >
      {words(
        moved,
        text => (
          <Text style={styles.title} accessibilityRole="header">
            {text}
          </Text>
        ),
        lstrings.chat_age_title,
        lstrings.chat_age_under13_title
      )}
      {/* At large text sizes the words scroll; the buttons stay in reach. */}
      <Animated.View layout={scrollerMoved} style={styles.scroller}>
        <ScrollView style={styles.content}>
          <Reveal resizes>
            {words(
              partMoved,
              text => (
                <Text style={styles.body}>{text}</Text>
              ),
              appleMinor
                ? lstrings.chat_age_body_minor
                : lstrings.chat_age_body,
              lstrings.chat_age_under13_body
            )}
          </Reveal>
          <Reveal
            shown={failed}
            gapBefore={0}
            layout={partMoved}
            style={styles.paragraph}
          >
            <Text style={styles.failed} accessibilityRole="alert">
              {lstrings.chat_age_failed}
            </Text>
          </Reveal>
        </ScrollView>
      </Animated.View>
      {stepped(
        'notice',
        <Button
          label={lstrings.chat_age_under13_ok}
          block
          testID="chat-age-ok"
          onPress={onDecline}
        />
      )}
      {stepped(
        'birth',
        <AgeEntry
          apple={apple}
          busy={busy}
          onSave={birth => {
            onAnswer(birth)
          }}
          onBack={() => {
            turnTo(false)
          }}
          onMoves={() => {
            setMoves(count => count + 1)
          }}
        />
      )}
      {stepped(
        'choice',
        <>
          <Button
            label={lstrings.chat_age_enter}
            block
            disabled={busy}
            testID="chat-age-enter"
            onPress={() => {
              turnTo(true)
            }}
          />
          {!appleMinor && (
            <Button
              label={lstrings.chat_age_adult}
              kind="secondary"
              block
              busy={busy}
              disabled={busy}
              testID="chat-age-adult"
              onPress={() => {
                onAnswer({ adult: true })
              }}
            />
          )}
          <Text style={styles.rules}>{lstrings.chat_age_rules}</Text>
          {/* Never disabled: closing withdraws an answer still saving. */}
          <CancelAction
            label={lstrings.chat_age_close}
            testID="chat-age-close"
            onPress={onDecline}
          />
        </>
      )}
    </Sheet>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  sheet: {
    backgroundColor: theme.cardBackgroundColor,
    borderWidth: 1,
    borderColor: theme.defaultBorderColor,
    maxHeight: '85%',
    padding: theme.rem(theme.spaceLgRem),
    gap: theme.rem(theme.spaceMdRem)
  },
  step: { gap: theme.rem(theme.spaceMdRem) },
  scroller: { flexShrink: 1 },
  content: { flexGrow: 0 },
  paragraph: { paddingTop: theme.rem(theme.spaceMdRem) },
  title: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.125),
    fontWeight: '700',
    color: theme.primaryTextColor
  },
  body: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    lineHeight: theme.rem(1.375),
    color: theme.primaryTextColor
  },
  rules: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    lineHeight: theme.rem(1.2),
    color: theme.secondaryTextColor
  },
  failed: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    color: theme.dangerColor
  }
}))
