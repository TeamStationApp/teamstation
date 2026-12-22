import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Pressable,
  type StyleProp,
  Text,
  View,
  type ViewStyle
} from 'react-native'

import type {
  ChatConversation,
  MessageReach,
  TeamStationClient
} from '../../common/api'
import { ButtonIcon } from '../components/ButtonIcon'
import { Reveal } from '../components/Reveal'
import { useSceneShown } from '../components/sceneShown'
import { useBreakpoint } from '../components/useBreakpoint'
import { useMotionPreference } from '../components/useMotionPreference'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { lstrings, sprintf } from '../locales/strings'
import { pillPadding, pillShadow } from '../theme/pill'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { useChatAge, useChatAgeAsk } from './AgeGate'
import { getChatStyles } from './chatStyles'
import { reasonOf } from './engine/links'
import { GuardianPickerModal } from './GuardianPickerModal'
import { IncludeAdultSheet } from './IncludeAdultSheet'

export interface PersonMessageButtonProps {
  client: TeamStationClient
  userId: string
  /** The person's name, for the button's label and the picker. */
  name: string
  onOpenChat: (chat: { id: string; title: string }) => void | Promise<void>
  /**
   * The row its card gives it: the row's look, and the gap the card leaves
   * before it. The row comes and goes with what it draws, and eases as its
   * lines do.
   */
  row: { gapBefore: number; style: StyleProp<ViewStyle> }
  /** Told whether it has anything to draw, as that changes. */
  onDrawn?: (drawn: boolean) => void
  /** Whether the row may show what it has; on by default. */
  shown?: boolean
  /** Told whether the DM it last started failed, as that changes. */
  onFailed?: (failed: boolean) => void
  /**
   * Whether its failure's line shows: as soon as it fails, unless given. A
   * card that must fade out before the line grows it gives it.
   */
  failureShown?: boolean
}

/**
 * The Message pill: a chat icon and "Message" at the size of a people row's
 * role badge (`Badge`, e.g. "League admin"), raised so it reads as a button,
 * with a 44-point target; on a phone, the icon alone. A person the
 * viewer may message gets a DM with them; a player who cannot sign in opens
 * the picker of whom to message for them instead. Who that is comes from the
 * DM rules alone, never profile visibility. Somebody with no age on file can
 * read no reach, so until they answer the button shows on everybody's page
 * but their own and asks for the age first; the reach is read once it is
 * given.
 */
export function PersonMessageButton(
  props: PersonMessageButtonProps
): React.ReactElement {
  const { client, userId, name, row } = props
  const { access, userId: viewerId } = useChatAge()
  /** No reach can be read for somebody with no age on file. */
  const unread = access === 'ask'
  const askAge = useChatAgeAsk()
  const asking = useRef<(() => void) | undefined>(undefined)
  const theme = useTheme()
  const styles = getStyles(theme)
  const iconOnly = useBreakpoint() === 'phone'
  const [read, setRead] = useState<MessageReach | null>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  /** A press made while the age answer was pending: who it was for. */
  const [waiting, setWaiting] = useState<string>()
  const [players, setPlayers] = useState<string[]>()
  /** Whom the include-an-adult sheet starts the DM with. */
  const [recipient, setRecipient] = useState<string>()
  const [picking, setPicking] = useState(false)
  /** An answer came, and this person is nobody the viewer may message. */
  const [refused, setRefused] = useState(false)
  /**
   * The reach was refused, as the server does until the viewer's age is on
   * file: read again once chat is allowed (an iPhone's age arriving).
   */
  const [missed, setMissed] = useState(false)
  const reading = useLatestRequest()
  const writing = useLatestRequest()
  const pending = useRef(false)
  const opened = useRef(props.onOpenChat)
  opened.current = props.onOpenChat
  const shownUser = useRef(userId)
  shownUser.current = userId
  useEffect(() => {
    const current = reading()
    writing()
    pending.current = false
    setRead(undefined)
    setPlayers(undefined)
    setPicking(false)
    setFailed(false)
    setBusy(false)
    setRefused(false)
    setMissed(false)
    if (unread) return
    client
      .dmReach(userId)
      .then(found => {
        if (current()) setRead(found)
      })
      .catch(() => {
        if (current()) setMissed(true)
      })
  }, [client, userId, reading, writing, unread])
  useEffect(() => {
    if (!missed || access !== 'allowed') return
    setMissed(false)
    const current = reading()
    client
      .dmReach(userId)
      .then(found => {
        if (current()) setRead(found)
      })
      .catch(() => undefined)
  }, [missed, access, client, userId, reading])
  // A sheet asked for by this button goes with it.
  useEffect(
    () => () => {
      asking.current?.()
    },
    []
  )

  const start = async (
    target: string,
    adults: string[] = []
  ): Promise<void> => {
    if (pending.current) return
    pending.current = true
    const current = writing()
    setBusy(true)
    setFailed(false)
    setRecipient(target)
    try {
      const chat: ChatConversation = await client.createDm([target, ...adults])
      if (!current()) return
      setPlayers(undefined)
      await opened.current({ id: chat.id, title: chat.title ?? '' })
    } catch (error) {
      if (!current()) return
      setPlayers(undefined)
      if (reasonOf(error) === 'adultRequired') {
        const ids = (error as { details?: { playerIds?: unknown } }).details
          ?.playerIds
        if (
          Array.isArray(ids) &&
          ids.every(id => typeof id === 'string') &&
          ids.length > 0
        )
          setPlayers(ids)
        else setFailed(true)
      } else setFailed(true)
    } finally {
      if (current()) {
        pending.current = false
        setBusy(false)
      }
    }
  }

  /**
   * After an age answer, with no reach read before it: this person's reach,
   * then the DM, the picker, or the line that they are nobody to message.
   */
  const afterAnswer = async (): Promise<void> => {
    // The answer opens chat, which reads the reach again on its own (above);
    // this read is for the press, so only the person shown counts.
    const asked = userId
    const found = await client.dmReach(asked)
    if (shownUser.current !== asked) return
    setRead(found)
    if (found === 'direct') await start(asked)
    else if (found === 'proxies') setPicking(true)
    else setRefused(true)
  }

  /** The DM with `target`, or, until chat is unlocked, the age sheet first. */
  const message = (target: string): void => {
    if (access === 'allowed') {
      start(target).catch(() => undefined)
      return
    }
    // No DM is made until the age sheet is agreed to.
    asking.current?.()
    asking.current = askAge({
      onDecline: () => {
        asking.current = undefined
      },
      onAgreed: () => {
        asking.current = undefined
        const going =
          read == null && target === userId ? afterAnswer() : start(target)
        going.catch(() => {
          setFailed(true)
        })
      }
    })
  }
  /** Before the age answer is in, the press waits for it (below). */
  const press = (target: string): void => {
    if (access === 'pending') setWaiting(target)
    else message(target)
  }
  const latestMessage = useRef(message)
  latestMessage.current = message
  // A held press is for the screen on show: covered or left, it is dropped.
  const shown = useSceneShown()
  useEffect(() => {
    if (!shown) setWaiting(undefined)
  }, [shown])
  useEffect(() => {
    if (waiting == null || !shown || access === 'pending') return
    setWaiting(undefined)
    latestMessage.current(waiting)
  }, [access, waiting, shown])

  const reduced = useMotionPreference(true)
  const drawn = refused || read != null || (unread && userId !== viewerId)
  const told = useRef(props.onDrawn)
  told.current = props.onDrawn
  // Before the paint, so its card moves in the frame its row comes in.
  useLayoutEffect(() => {
    told.current?.(drawn)
  }, [drawn])
  const toldFailed = useRef(props.onFailed)
  toldFailed.current = props.onFailed
  useLayoutEffect(() => {
    toldFailed.current?.(failed)
  }, [failed])
  const failureShown = props.failureShown ?? failed
  const content = !drawn ? null : refused ? (
    <Text accessibilityRole="alert" style={getChatStyles(theme).error}>
      {lstrings.chat_age_not_candidate}
    </Text>
  ) : (
    <View style={styles.column}>
      <Pressable
        testID="person-message"
        accessibilityRole="button"
        accessibilityLabel={
          name === ''
            ? lstrings.chat_message
            : sprintf(lstrings.chat_message_named, name)
        }
        accessibilityState={{ disabled: busy || waiting != null }}
        disabled={busy || waiting != null}
        hitSlop={
          iconOnly
            ? { top: 10, bottom: 10, left: 10, right: 10 }
            : { top: 10, bottom: 10, left: 4, right: 4 }
        }
        onPress={() => {
          if (read === 'proxies') setPicking(true)
          else press(userId)
        }}
        style={({ pressed }) => [
          styles.pill,
          pressed && styles.pressed,
          iconOnly && styles.iconOnly,
          (busy || waiting != null) && styles.disabled
        ]}
      >
        <ButtonIcon
          name="chat"
          size={0.875}
          color={theme.neutralBadgeTextColor}
        />
        {!iconOnly && (
          <Text selectable={false} numberOfLines={1} style={styles.label}>
            {lstrings.chat_message}
          </Text>
        )}
      </Pressable>
      {/* Fades where it stands, in the row that eases to and from its height. */}
      <Reveal
        key={reduced ? String(failureShown) : 'moving'}
        still
        shown={failureShown}
        boxStyle={styles.failure}
      >
        <Text
          accessibilityRole="alert"
          style={[getChatStyles(theme).error, { textAlign: 'right' }]}
        >
          {lstrings.chat_new_failed}
        </Text>
      </Reveal>
      {/* Kept while hidden, so each leaves along the path it came by. */}
      <GuardianPickerModal
        visible={picking}
        client={client}
        userId={userId}
        name={name}
        onChoose={target => {
          setPicking(false)
          press(target)
        }}
        onClose={() => {
          setPicking(false)
        }}
      />
      <IncludeAdultSheet
        visible={players != null && recipient != null}
        client={client}
        playerIds={players ?? NO_PLAYERS}
        busy={busy}
        onSubmit={adults => {
          if (recipient != null) start(recipient, adults).catch(() => undefined)
        }}
        onClose={() => {
          if (!pending.current) setPlayers(undefined)
        }}
      />
    </View>
  )
  const shownRow = drawn && props.shown !== false
  return (
    <Reveal
      // With Reduce Motion on its card is faded out as it comes or goes, so
      // each is a new one, which stands at once.
      key={reduced ? String(shownRow) : 'moving'}
      resizes
      shown={shownRow}
      gapBefore={row.gapBefore}
    >
      <View style={[row.style, styles.row]}>{content}</View>
    </Reveal>
  )
}

const NO_PLAYERS: string[] = []

const getStyles = cacheStyles((theme: Theme) => ({
  // As wide as its card, whatever the card's look for it, with what it holds
  // at the right: a failure's line fades out where it stood, measured from a
  // left edge that must not move as the line leaves.
  row: { alignSelf: 'stretch', alignItems: 'flex-end' },
  column: {
    alignSelf: 'stretch',
    alignItems: 'flex-end',
    gap: theme.rem(theme.spaceSmRem)
  },
  failure: { maxWidth: theme.rem(16) },
  // The role badge's shell and label (`Badge`), on the same neutral colours.
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(0.25),
    height: theme.rem(1.5),
    minHeight: theme.rem(1.5),
    paddingHorizontal: pillPadding(theme.rem(1.5)),
    borderRadius: theme.radiusPill,
    backgroundColor: theme.neutralBadgeBackground,
    ...pillShadow(theme)
  },
  label: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.8125),
    fontWeight: '600',
    color: theme.neutralBadgeTextColor
  },
  // A circle around the icon, the badge's height across.
  iconOnly: {
    width: theme.rem(1.5),
    paddingHorizontal: 0,
    justifyContent: 'center'
  },
  pressed: { opacity: 0.85 },
  disabled: { opacity: 0.5 }
}))
