import React, { useRef } from 'react'
import { Text, View } from 'react-native'

import { Icon } from '../components/Icon'
import { Reveal } from '../components/Reveal'
import { lstrings, sprintf } from '../locales/strings'
import { pillPadding } from '../theme/pill'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ChangeBatch } from './ChangeBatch'
import { TessMarkdown } from './TessMarkdown'
import { TessThinking } from './TessThinking'
import type {
  TessAttachmentRef,
  TessChange,
  TessMessage as Message,
  TessStep
} from './tessTypes'
import type { TessLive } from './useTess'

/** The user's words, in a bubble on the right, with the files they attached. */
export function TessUserMessage({
  message
}: {
  message: Message
}): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <View testID="Tess user message" style={styles.user}>
      {message.attachments.length > 0 && (
        <View style={styles.chips}>
          {message.attachments.map(attachment => (
            <AttachmentChip key={attachment.id} attachment={attachment} />
          ))}
        </View>
      )}
      {message.text !== '' && (
        <View style={styles.bubble}>
          <Text selectable style={styles.userText}>
            {message.text}
          </Text>
        </View>
      )}
    </View>
  )
}

const NO_STEPS: readonly TessStep[] = []

/**
 * Tess's reply, on the left, under a row for her thinking and her steps when
 * she took any. While she works on it (`live`) that row is open and her text
 * is drawn as Markdown each time it grows; the stored reply then takes the
 * live one's place in the same view, and what differs changes from there. The
 * last reply of a turn shows the changes every reply of that turn proposed,
 * as one batch (`ChangeBatch`). A reply the person stopped ends with
 * "Stopped", in italics, and so does one whose words were not kept, because
 * she had read a chat, with a note of that. Each of these grows in as it
 * comes to a reply already on show, and shrinks away as it goes.
 */
export function TessReply({
  message,
  live,
  changes = [],
  retryAt,
  onNavigate,
  onConfirmAll,
  holdDisabled = false,
  thoughtSeconds
}: {
  /** The stored reply; none while she still works on it. */
  message?: Message
  /** The reply as far as she has told it. */
  live?: TessLive
  /** The turn's changes, on its last reply; none on any other. */
  changes?: TessChange[]
  retryAt?: ReadonlyMap<string, number>
  onNavigate: (path: string) => void
  onConfirmAll: (changeIds: string[]) => void
  /** Tess is answering: the batch takes no hold until she has. */
  holdDisabled?: boolean
  /** How long she thought on this reply, when the chat saw her do it. */
  thoughtSeconds?: number
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const working = live != null
  // Her text grows only while she tells it: a reply from history stands. The
  // stored reply that takes the live one's place keeps its view.
  const told = useRef(working)
  const { thinking, steps = NO_STEPS, text = '' } = live ?? message ?? {}
  const gap = theme.rem(theme.spaceSmRem)
  return (
    <View
      testID={working ? 'Tess live reply' : 'Tess reply'}
      style={styles.reply}
    >
      <Reveal
        shown={working || thinking != null || steps.length > 0}
        gapAfter={gap}
      >
        <TessThinking
          live={working}
          thinking={thinking}
          steps={steps}
          seconds={thoughtSeconds}
        />
      </Reveal>
      <Reveal shown={text.trim() !== ''} resizes={told.current} gapBefore={gap}>
        <View testID={working ? 'Tess live text' : undefined}>
          <TessMarkdown text={text} onNavigate={onNavigate} />
        </View>
      </Reveal>
      <Reveal shown={changes.length > 0} gapBefore={gap}>
        <ChangeBatch
          changes={changes}
          retryAt={retryAt}
          onConfirmAll={onConfirmAll}
          holdDisabled={holdDisabled}
          onNavigate={onNavigate}
        />
      </Reveal>
      <Reveal shown={message?.notKept === true} gapBefore={gap}>
        <Text testID="Tess not kept" style={styles.stopped}>
          {lstrings.tess_not_kept}
        </Text>
      </Reveal>
      <Reveal shown={message?.stopped === true} gapBefore={gap}>
        <Text testID="Tess stopped" style={styles.stopped}>
          {lstrings.tess_stopped}
        </Text>
      </Reveal>
    </View>
  )
}

/** A file on a message, by name; one whose bytes are gone says so. */
export function AttachmentChip({
  attachment,
  children
}: {
  attachment: Pick<TessAttachmentRef, 'name'> & {
    described?: boolean
    undescribed?: boolean
  }
  /** A remove button, in the composer. */
  children?: React.ReactNode
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  return (
    <View testID="Tess attachment" style={styles.chip}>
      <Icon name="attach_file" size={1} color={theme.secondaryTextColor} />
      <Text numberOfLines={1} style={styles.chipText}>
        {attachment.described === true
          ? sprintf(lstrings.tess_attach_described, attachment.name)
          : attachment.undescribed === true
            ? sprintf(lstrings.tess_attach_undescribed, attachment.name)
            : attachment.name}
      </Text>
      {children}
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => {
  const chipHeight = theme.rem(2)
  return {
    user: {
      alignSelf: 'flex-end',
      alignItems: 'flex-end',
      maxWidth: '85%',
      gap: theme.rem(theme.spaceXsRem)
    },
    bubble: {
      paddingHorizontal: theme.rem(theme.spaceMdRem),
      paddingVertical: theme.rem(theme.spaceSmRem),
      borderRadius: theme.rem(theme.radiusLargeRem),
      borderBottomRightRadius: theme.rem(theme.radiusSmallRem),
      backgroundColor: theme.primaryButtonColor
    },
    userText: {
      fontFamily: theme.regularTextFont,
      fontSize: theme.rem(0.9375),
      lineHeight: theme.rem(1.375),
      color: theme.buttonTextColor
    },
    reply: {
      alignSelf: 'stretch',
      gap: theme.rem(theme.spaceSmRem)
    },
    stopped: {
      fontFamily: theme.regularTextFont,
      fontSize: theme.rem(0.9375),
      fontStyle: 'italic',
      color: theme.secondaryTextColor
    },
    chips: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'flex-end',
      gap: theme.rem(theme.spaceXsRem)
    },
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.rem(theme.spaceXsRem),
      maxWidth: theme.rem(16),
      height: chipHeight,
      borderRadius: chipHeight / 2,
      paddingHorizontal: pillPadding(chipHeight),
      borderWidth: 1,
      borderColor: theme.defaultBorderColor,
      backgroundColor: theme.cardBackgroundColor
    },
    chipText: {
      flexShrink: 1,
      fontFamily: theme.regularTextFont,
      fontSize: theme.rem(0.8125),
      color: theme.primaryTextColor
    }
  } as const
})
