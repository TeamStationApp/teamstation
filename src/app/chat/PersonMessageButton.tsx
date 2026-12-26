import React, { useEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'

import type {
  ChatConversation,
  MessageReach,
  TeamStationClient
} from '../../common/api'
import { ButtonIcon } from '../components/ButtonIcon'
import { HeroSlug, type HeroSlugProps } from '../components/HeroSlug'
import { outOfReach } from '../components/leavingCopy'
import { PageLine } from '../components/PageLine'
import { Reveal } from '../components/Reveal'
import { useSceneShown } from '../components/sceneShown'
import { useBreakpoint } from '../components/useBreakpoint'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { lstrings, sprintf } from '../locales/strings'
import { pillPadding, pillShadow } from '../theme/pill'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { useChatAge, useChatAgeAsk } from './AgeGate'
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
   * The person is still being read, so `userId` may yet be another's (a
   * merged account's): the pill's room is kept and nobody's reach is asked.
   */
  reading?: boolean
  /** The person's slug, at the left of the pill's line (`HeroSlug`). */
  beside?: Pick<HeroSlugProps, 'slug' | 'room'>
  /** The gap the card it is drawn in leaves between its children. */
  gap?: number
}

/**
 * The last lines of a person's hero card: their slug (`beside`) with the
 * Message pill at its right, and above them, across the card, the line that
 * says why no conversation came of a press. The pill's room is there from the
 * first frame whether or not a pill comes, on everybody's page but the
 * viewer's own, so that nothing moves when one does.
 *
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
  const {
    client,
    userId,
    name,
    reading: unsure = false,
    beside,
    gap = 0
  } = props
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
    if (unread || unsure) return
    client
      .dmReach(userId)
      .then(found => {
        if (current()) setRead(found)
      })
      .catch(() => {
        if (current()) setMissed(true)
      })
  }, [client, userId, reading, writing, unread, unsure])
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
  // A sheet asked for by this button goes with it, and with the person it was
  // for, as does a press that waits.
  useEffect(
    () => () => {
      asking.current?.()
      asking.current = undefined
      setWaiting(undefined)
    },
    [userId, unsure]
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

  const own = userId === viewerId
  const offered = !unsure && !refused && (read != null || (unread && !own))
  const face = (
    <>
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
    </>
  )
  return (
    <>
      <PageLine
        alert
        text={
          refused
            ? lstrings.chat_age_not_candidate
            : failed
              ? lstrings.chat_new_failed
              : ''
        }
        style={styles.error}
        gap={gap}
      />
      {own ? (
        beside != null && (
          <HeroSlug of="person" name={name} gap={gap} {...beside} />
        )
      ) : (
        <View testID="person-message-row" style={styles.row}>
          {beside != null && (
            <HeroSlug of="person" name={name} slug={beside.slug} room />
          )}
          <View testID="person-message-room" style={styles.room}>
            {/* Never seen: it gives the room the pill's own size. */}
            <View
              {...outOfReach(true)}
              style={[styles.pill, iconOnly && styles.iconOnly, styles.unseen]}
            >
              {face}
            </View>
            <View style={styles.place}>
              <Reveal still shown={offered}>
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
                  {face}
                </Pressable>
              </Reveal>
            </View>
          </View>
        </View>
      )}
      {picking && (
        <GuardianPickerModal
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
      )}
      {players != null && recipient != null && (
        <IncludeAdultSheet
          client={client}
          playerIds={players}
          busy={busy}
          onSubmit={adults => {
            start(recipient, adults).catch(() => undefined)
          }}
          onClose={() => {
            if (!pending.current) setPlayers(undefined)
          }}
        />
      )}
    </>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  // When large text leaves no room for both on one line, the pill stands on
  // the line above and the slug keeps the card's corner.
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap-reverse',
    alignItems: 'center',
    columnGap: theme.rem(theme.spaceSmRem),
    rowGap: theme.rem(0.25)
  },
  // Level with the slug's icon, whose button starts this far above it and
  // gives that room back below (`HeroSlug`). Not a margin: in a row that wraps
  // in reverse, the phones put a top margin at the bottom.
  room: { marginLeft: 'auto', paddingTop: theme.rem(0.625) },
  place: { position: 'absolute', top: theme.rem(0.625), right: 0 },
  unseen: { opacity: 0 },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.dangerColor
  },
  // The role badge's shell and label (`Badge`), on the same neutral colours.
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(0.25),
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
  // A circle around the icon, the badge's height across, which grows with it
  // on a phone set to large text.
  iconOnly: {
    minWidth: theme.rem(1.5),
    paddingHorizontal: theme.rem(0.3125),
    paddingVertical: theme.rem(0.3125),
    justifyContent: 'center'
  },
  pressed: { opacity: 0.85 },
  disabled: { opacity: 0.5 }
}))
