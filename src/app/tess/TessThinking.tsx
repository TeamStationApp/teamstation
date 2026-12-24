import React, { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'

import { ButtonIcon } from '../components/ButtonIcon'
import { CrossFade } from '../components/CrossFade'
import { Icon } from '../components/Icon'
import { Reveal } from '../components/Reveal'
import { lstrings, sprintf } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { useChatTitles } from './chatCards'
import type { TessStep, TessStepStatus } from './tessTypes'
import { TurningChevron, useTurn } from './TurningChevron'

/**
 * What Tess did for a reply, above its text: one row, "Thinking" with a
 * spinner while she works, "Thought for 12s" once she is done (just
 * "Thinking" for a reply read from history, whose time is not kept), that
 * opens to the summary of her thinking and her steps, each with a spinner,
 * a check or a cross. Open while she works, and closes as she is done; a tap
 * on the row opens or closes it. Each step grows in as it starts. A step that
 * read a chat names it, once the app knows its title; it never starts chat
 * only for that. Drawn again only as something of its own changes, and not
 * for each word of the reply under it.
 */
export const TessThinking = React.memo(function TessThinking({
  thinking = '',
  steps = [],
  live = false,
  seconds
}: {
  thinking?: string
  steps?: readonly TessStep[]
  /** She is still working on this reply. */
  live?: boolean
  /** How long she thought, when the chat saw her do it. */
  seconds?: number
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [open, setOpen] = useState(live)
  const [working, setWorking] = useState(live)
  if (working !== live) {
    setWorking(live)
    setOpen(live)
  }
  const turn = useTurn(open)
  const chats = useChatTitles(steps.map(step => step.conversationId))
  const title =
    !live && seconds != null
      ? sprintf(lstrings.tess_thought_for, String(seconds))
      : lstrings.tess_thinking_live
  const shown = open && (thinking !== '' || steps.length > 0)
  // What is there as the body opens comes as part of it; only what joins a
  // body already open grows in on its own.
  const wasShown = useRef(false)
  // Her summary grows only while she tells it: one from history stands.
  const told = useRef(live)
  useEffect(() => {
    wasShown.current = shown
  })
  const gap = theme.rem(theme.spaceXsRem)
  return (
    <View testID="Tess thought" style={styles.thought}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        aria-expanded={open}
        onPress={() => {
          setOpen(shown => !shown)
        }}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      >
        <View style={styles.sign}>
          <CrossFade of={live ? 'working' : 'done'}>
            {live ? (
              <ActivityIndicator
                size="small"
                color={theme.secondaryTextColor}
              />
            ) : (
              <ButtonIcon
                name="auto_awesome"
                size={1}
                color={theme.secondaryTextColor}
              />
            )}
          </CrossFade>
        </View>
        {/* The chevron stands at the title's end, so it comes with a title
            of another width, still turning. */}
        <CrossFade of={title} style={styles.heading}>
          <Text numberOfLines={1} style={styles.title}>
            {title}
          </Text>
          <TurningChevron open={open} turn={turn} />
        </CrossFade>
      </Pressable>
      <Reveal shown={shown}>
        <View testID="Tess thought body" style={styles.body}>
          <Reveal
            shown={thinking !== ''}
            appear={wasShown.current}
            resizes={told.current}
            gapAfter={gap}
          >
            <Text
              selectable
              testID="Tess thought summary"
              style={styles.summary}
            >
              {thinking}
            </Text>
          </Reveal>
          {steps.map((step, at) => (
            <StepRow
              key={at}
              step={step}
              chat={chats[at]}
              appear={wasShown.current}
              gap={gap}
            />
          ))}
        </View>
      </Reveal>
    </View>
  )
})

/** A step's row, drawn again only as its own step changes. */
const StepRow = React.memo(function StepRow({
  step,
  chat,
  appear,
  gap
}: {
  step: TessStep
  chat: string | undefined
  /** It joins steps already on show. */
  appear: boolean
  gap: number
}): React.ReactElement {
  return (
    <Reveal appear={appear} gapBefore={gap}>
      <Step step={step} chat={chat} />
    </Reveal>
  )
})

/** One step: its mark and its words, or the chat it read, by its title. */
function Step({
  step,
  chat
}: {
  step: TessStep
  chat: string | undefined
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const reading =
    chat == null ? undefined : sprintf(lstrings.tess_step_reading_chat, chat)
  return (
    <View
      testID="Tess step"
      accessible
      accessibilityLabel={stepLabel(step, reading)}
      style={styles.step}
    >
      <View style={styles.mark}>
        <CrossFade of={step.status}>
          <StepMark status={step.status} />
        </CrossFade>
      </View>
      <View style={styles.stepWords}>
        {/* A title learnt late takes the place of the server's words, one
            fading in as the other fades out. */}
        <Reveal still shown={reading == null}>
          <Text style={styles.stepText}>{step.label}</Text>
        </Reveal>
        <Reveal still shown={reading != null}>
          <Text testID="Tess step chat" style={styles.stepText}>
            {reading}
          </Text>
        </Reveal>
      </View>
    </View>
  )
}

function stepLabel(step: TessStep, words = step.label): string {
  return sprintf(
    step.status === 'running'
      ? lstrings.tess_step_running
      : step.status === 'done'
        ? lstrings.tess_step_done
        : lstrings.tess_step_failed,
    words
  )
}

/** A spinner while a step runs, then a check, or a cross when it failed. */
function StepMark({ status }: { status: TessStepStatus }): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  if (status === 'running')
    return <ActivityIndicator size="small" color={theme.secondaryTextColor} />
  if (status === 'failed')
    return (
      <View testID="Tess step failed">
        <Icon name="close" size={1} color={theme.dangerColor} />
      </View>
    )
  // Drawn, since the phone's icon font carries no check.
  return <View testID="Tess step done" style={styles.check} />
}

const getStyles = cacheStyles((theme: Theme) => ({
  thought: { alignSelf: 'stretch' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: theme.rem(theme.spaceXsRem),
    minHeight: theme.rem(2)
  },
  pressed: { opacity: 0.6 },
  title: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  // As wide as the icon of a reply that is done: the spinner, a little
  // larger, stands over its edges, and the title keeps its place.
  sign: {
    width: theme.rem(1),
    minHeight: theme.rem(1),
    alignItems: 'center',
    justifyContent: 'center'
  },
  heading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceXsRem)
  },
  body: {
    gap: theme.rem(theme.spaceXsRem),
    marginLeft: theme.rem(0.5),
    paddingLeft: theme.rem(theme.spaceSmRem),
    borderLeftWidth: 2,
    borderLeftColor: theme.defaultBorderColor
  },
  summary: {
    fontFamily: theme.regularTextFont,
    fontStyle: 'italic',
    fontSize: theme.rem(0.8125),
    lineHeight: theme.rem(1.1875),
    color: theme.secondaryTextColor
  },
  step: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceSmRem),
    minHeight: theme.rem(1.5)
  },
  mark: {
    width: theme.rem(1.25),
    alignItems: 'center',
    justifyContent: 'center'
  },
  check: {
    width: theme.rem(0.375),
    height: theme.rem(0.75),
    marginBottom: theme.rem(0.125),
    borderRightWidth: 2,
    borderBottomWidth: 2,
    borderColor: theme.successColor,
    transform: [{ rotate: '45deg' }]
  },
  stepWords: { flexShrink: 1 },
  stepText: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.primaryTextColor
  }
}))
