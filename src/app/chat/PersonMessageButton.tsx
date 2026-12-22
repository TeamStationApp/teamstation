import React, {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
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
import { ContentEase } from '../components/contentEase'
import { CrossFade } from '../components/CrossFade'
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

/** What the Message row draws: the button, or that there is no messaging them. */
export type MessageRow = 'none' | 'button' | 'refusal'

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
  /**
   * With Reduce Motion on, told what it has to draw, as that changes, for
   * `shown`; nothing with motion on, when its card has nothing to wait for.
   */
  onDrawn?: (drawn: MessageRow | undefined) => void
  /**
   * What the row shows: what it has, unless given. A card that must fade out
   * before the row changes gives it, and the row goes on drawing what it did:
   * `none` for a card already on show, until `onDrawn` has told it something.
   */
  shown?: MessageRow
  /** Told, as `onDrawn` is, whether the DM it last started failed. */
  onFailed?: (failed: boolean | undefined) => void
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
 * given, and the button stays where it is until that says what it does.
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
  /**
   * A press that waits for the age answer, then for the reach: whom it is to
   * message, and on whose page it was made.
   */
  const [waiting, setWaiting] = useState<{ target: string; on: string }>()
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
  /** The button stands before any reach is read: everybody's but their own. */
  const unasked = unread && userId !== viewerId
  /** The viewer and person it stood so for: it stays until the reach is read. */
  const [held, setHeld] = useState<string>()
  const pair = `${viewerId ?? ''} ${userId}`
  if (unasked && held !== pair) setHeld(pair)
  const holding = held === pair
  const reading = useLatestRequest()
  const writing = useLatestRequest()
  const pending = useRef(false)
  const opened = useRef(props.onOpenChat)
  opened.current = props.onOpenChat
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
        if (!current()) return
        setRead(found)
        setHeld(undefined)
      })
      .catch(() => {
        if (current()) setMissed(true)
      })
  }, [client, userId, reading, writing, unread])
  useEffect(() => {
    if (!missed) return
    if (access === 'blocked') setHeld(undefined)
    if (access !== 'allowed') return
    setMissed(false)
    const current = reading()
    client
      .dmReach(userId)
      .then(found => {
        if (current()) setRead(found)
      })
      .catch(() => undefined)
      .finally(() => {
        if (current()) setHeld(undefined)
      })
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
   * What a press does: until chat is unlocked, the age sheet; then the DM with
   * `target`, the picker, or the line that this person is nobody to message.
   * Nothing if the reach could not be read, which takes the button away.
   */
  const message = (target: string): void => {
    if (access === 'allowed') {
      const reach = target === userId ? read : 'direct'
      if (reach === 'direct') start(target).catch(() => undefined)
      else if (reach === 'proxies') setPicking(true)
      else if (reach === null) setRefused(true)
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
        // The answer opens chat, which reads the reach (above).
        setWaiting({ target, on: userId })
      }
    })
  }
  /** What a press does is not known yet, so it waits (below). */
  const unsure = access === 'pending' || (access === 'allowed' && holding)
  const press = (target: string): void => {
    if (unsure) setWaiting({ target, on: userId })
    else message(target)
  }
  const latestMessage = useRef(message)
  latestMessage.current = message
  // A held press is for the page on show: covered or left, it is dropped.
  const shown = useSceneShown()
  const waits = waiting?.on === userId
  useEffect(() => {
    if (waiting == null || (waits && shown && unsure)) return
    setWaiting(undefined)
    if (waits && shown) latestMessage.current(waiting.target)
  }, [waiting, waits, shown, unsure])

  const reduced = useMotionPreference(true)
  const ease = useContext(ContentEase)
  // A press that waited is refused in the render its answer comes in, so the
  // row never closes between the two.
  const drawn: MessageRow =
    refused || (waits && read === null)
      ? 'refusal'
      : read != null || holding
        ? 'button'
        : 'none'
  const told = useRef(props.onDrawn)
  told.current = props.onDrawn
  // Before the paint, so its card fades out before its row changes. With
  // motion on the row moves alone, and its card is not drawn again for it.
  const reported = reduced ? drawn : undefined
  useLayoutEffect(() => {
    told.current?.(reported)
  }, [reported])
  const toldFailed = useRef(props.onFailed)
  toldFailed.current = props.onFailed
  const reportedFailed = reduced ? failed : undefined
  useLayoutEffect(() => {
    toldFailed.current?.(reportedFailed)
  }, [reportedFailed])
  const failureShown = props.failureShown ?? failed
  // A button it has from the start (no reach to wait for) grows in too, as its
  // card is on show already: the row is first drawn closed, and opened before
  // the paint. With Reduce Motion on it stands with its card.
  const [begun, setBegun] = useState(false)
  useLayoutEffect(() => {
    setBegun(true)
  }, [])
  const on = props.shown ?? (begun || reduced ? drawn : 'none')
  // Dimmed while a press is acted on, and as it was while it only fades out.
  const dimmed = useRef(false)
  if (drawn === 'button') dimmed.current = busy || waits
  const refusal = (
    <View style={styles.column}>
      <Text accessibilityRole="alert" style={getChatStyles(theme).error}>
        {lstrings.chat_age_not_candidate}
      </Text>
    </View>
  )
  const button = (
    <View style={styles.column}>
      <Pressable
        testID="person-message"
        accessibilityRole="button"
        accessibilityLabel={
          name === ''
            ? lstrings.chat_message
            : sprintf(lstrings.chat_message_named, name)
        }
        accessibilityState={{ disabled: dimmed.current }}
        disabled={dimmed.current || drawn !== 'button'}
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
          dimmed.current && styles.disabled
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
  return (
    <Reveal
      // With Reduce Motion on its card is faded out as it changes, so each is
      // a new one, which stands at once.
      key={reduced ? on : 'moving'}
      resizes
      onEase={ease}
      shown={on !== 'none'}
      gapBefore={row.gapBefore}
    >
      <View style={[row.style, styles.row]}>
        {/* The button gives way to the refusal where it stands. */}
        <CrossFade id={on} style={styles.across}>
          {on === 'none' ? null : on === 'refusal' ? refusal : button}
        </CrossFade>
      </View>
    </Reveal>
  )
}

const NO_PLAYERS: string[] = []

const getStyles = cacheStyles((theme: Theme) => ({
  // As wide as its card, whatever the card's look for it, with what it holds
  // at the right: a failure's line fades out where it stood, measured from a
  // left edge that must not move as the line leaves.
  row: { alignSelf: 'stretch', alignItems: 'flex-end' },
  across: { alignSelf: 'stretch' },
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
