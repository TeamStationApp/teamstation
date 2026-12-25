import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Platform, Pressable, Text, type TextInput, View } from 'react-native'

import { compareUserIds } from '../../common/chatCrypto/userId'
import { slugOf } from '../../common/slug'
import { TextField } from '../components'
import { KeptRows } from '../components/KeptRows'
import { PageLine } from '../components/PageLine'
import { lstrings } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import { ChatActionOverlay } from './ChatActionOverlay'
import { ChatAvatar } from './ChatAvatar'
import { memberIdentity } from './chatIdentityModel'
import type { MemberView } from './engine/engine'
import type { ChatScreenEngine } from './screenEngine'

/**
 * Search current members locally; the ID belongs to the selected row. A whole
 * slug is asked of the server, and offers the person it names when they are
 * one of the members.
 */
export function MentionPicker(props: {
  engine?: Pick<ChatScreenEngine, 'personBySlug'>
  members: readonly MemberView[]
  /** Why the member last chosen was not put in the message. */
  error?: string
  onSelect: (userId: string) => void
  onClose: () => void
}): React.ReactElement {
  const theme = useTheme()
  const { engine, onSelect, onClose } = props
  const [query, setQuery] = useState('')
  const [closing, setClosing] = useState(false)
  const [searchHeight, setSearchHeight] = useState<number>()
  const [completion, setCompletion] = useState(0)
  const search = useRef<React.ComponentRef<typeof TextInput>>(null)
  const latest = useRef({ onSelect, onClose })
  latest.current = { onSelect, onClose }
  const live = useRef(true)
  const pending = useRef<{ userId: string } | 'cancel' | undefined>(undefined)
  const phase = useRef<'idle' | 'closing' | 'settled'>('idle')
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  useEffect(() => {
    if (phase.current !== 'settled') return
    // A rejected insertion keeps this picker mounted. Restore its Search only
    // after the callback's commit; successful selection unmounts the picker.
    phase.current = 'idle'
    setClosing(false)
  }, [completion])
  const invoke = useCallback((choice: { userId: string } | 'cancel'): void => {
    if (choice === 'cancel') latest.current.onClose()
    else latest.current.onSelect(choice.userId)
  }, [])
  const request = useCallback(
    (choice: { userId: string } | 'cancel'): void => {
      if (Platform.OS === 'web') {
        invoke(choice)
        return
      }
      if (phase.current !== 'idle') {
        if (phase.current === 'closing' && choice === 'cancel')
          pending.current = choice
        return
      }
      pending.current = choice
      phase.current = 'closing'
      setClosing(true)
    },
    [invoke]
  )
  const choose = useCallback(
    (userId: string): void => {
      request({ userId })
    },
    [request]
  )
  const finish = (): void => {
    const choice = pending.current
    if (!live.current || phase.current !== 'closing' || choice == null) return
    pending.current = undefined
    phase.current = 'settled'
    // Search is already unmounted and the background host is released.
    invoke(choice)
    if (live.current) setCompletion(value => value + 1)
  }
  const asked = engine?.personBySlug == null ? undefined : slugOf(query)
  const answer = useSlugAnswer(engine, asked)
  const looking = asked != null && answer === undefined
  const candidates = useMemo(() => {
    const named =
      answer?.userId == null
        ? undefined
        : props.members.find(member => member.userId === answer.userId)
    if (named != null) return [named]
    const search = query.trim().toLocaleLowerCase()
    return [
      ...new Map(props.members.map(member => [member.userId, member])).values()
    ]
      .filter(member =>
        `${member.shortName} ${member.label}`
          .toLocaleLowerCase()
          .includes(search)
      )
      .sort((a, b) => {
        const name = a.shortName.localeCompare(b.shortName)
        return name !== 0 ? name : compareUserIds(a.userId, b.userId)
      })
  }, [props.members, query, answer])
  const line = looking
    ? lstrings.chat_mention_looking
    : answer?.failed === true
      ? lstrings.chat_mention_failed
      : candidates.length === 0
        ? lstrings.chat_mention_none
        : ''
  const rows = useMemo(
    () =>
      candidates.map((member, index) => (
        <MemberRow
          key={member.userId}
          member={member}
          divided={index > 0}
          onChoose={choose}
        />
      )),
    [candidates, choose]
  )
  // The gap `ChatActionOverlay` leaves between a scene's children.
  const gap = theme.rem(0.75)
  return (
    <ChatActionOverlay
      label={lstrings.chat_mention_title}
      onClose={() => {
        request('cancel')
      }}
      closing={closing}
      focusHandoff={closing}
      onClosed={finish}
      initialField
      scene
      onEntered={() => {
        // A field focused while the scene slides in from below makes iOS
        // scroll the chooser by the slide when the keyboard is already up.
        if (Platform.OS !== 'web') search.current?.focus()
      }}
      keyboardRows='[data-testid^="chat-mention-member-"]'
    >
      <View
        onLayout={event => {
          setSearchHeight(event.nativeEvent.layout.height)
        }}
        style={closing ? { height: searchHeight } : undefined}
      >
        {!closing && (
          <TextField
            label={lstrings.chat_mention_search}
            value={query}
            onChangeText={setQuery}
            inputRef={search}
            autoFocus={Platform.OS === 'web'}
            keepsFocus={looking}
            onSubmitEditing={() => {
              const first = looking ? undefined : candidates[0]
              if (first != null) request({ userId: first.userId })
            }}
          />
        )}
      </View>
      <PageLine
        alert={answer?.failed === true}
        text={line}
        style={{
          color:
            answer?.failed === true
              ? theme.dangerColor
              : theme.secondaryTextColor
        }}
        gap={gap}
      />
      <PageLine
        alert
        text={props.error ?? ''}
        style={{ color: theme.dangerColor }}
        gap={gap}
      />
      <KeptRows>{rows}</KeptRows>
    </ChatActionOverlay>
  )
}

/** Whom a slug names, or neither for nobody. */
interface SlugAnswer {
  userId?: string
  failed?: boolean
}

/** The answer for `slug`, or undefined with none, and until it is here. */
function useSlugAnswer(
  engine: Pick<ChatScreenEngine, 'personBySlug'> | undefined,
  slug: string | undefined
): SlugAnswer | undefined {
  const [held, setHeld] = useState<{ slug: string; answer: SlugAnswer }>()
  useEffect(() => {
    if (slug == null || engine?.personBySlug == null) return
    let wanted = true
    const answered = (answer: SlugAnswer): void => {
      if (wanted) setHeld({ slug, answer })
    }
    engine.personBySlug(slug).then(
      person => {
        answered({ userId: person?.userId })
      },
      () => {
        answered({ failed: true })
      }
    )
    return () => {
      wanted = false
      // Typed again, it is asked again.
      setHeld(undefined)
    }
  }, [engine, slug])
  return held != null && held.slug === slug ? held.answer : undefined
}

const MemberRow = React.memo(function MemberRow({
  member,
  divided,
  onChoose
}: {
  member: MemberView
  /** Whether a line parts it from the row above. */
  divided: boolean
  onChoose: (userId: string) => void
}): React.ReactElement {
  const theme = useTheme()
  return (
    <Pressable
      testID={`chat-mention-member-${member.userId}`}
      accessibilityRole="button"
      accessibilityLabel={`${member.shortName}, ${member.label}`}
      onPress={() => {
        onChoose(member.userId)
      }}
      style={{
        minHeight: 48,
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.rem(0.75),
        paddingVertical: theme.rem(0.625),
        paddingHorizontal: theme.rem(0.25),
        borderTopWidth: divided ? 1 : 0,
        borderTopColor: theme.defaultBorderColor
      }}
    >
      <ChatAvatar identity={memberIdentity(member)} size={2.25} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text
          style={{
            fontFamily: theme.semiBoldTextFont,
            fontSize: theme.rem(1),
            color: theme.primaryTextColor
          }}
        >
          {member.shortName}
        </Text>
        <Text
          style={{
            fontFamily: theme.regularTextFont,
            fontSize: theme.rem(0.8125),
            color: theme.secondaryTextColor
          }}
        >
          {member.label}
        </Text>
      </View>
    </Pressable>
  )
})
