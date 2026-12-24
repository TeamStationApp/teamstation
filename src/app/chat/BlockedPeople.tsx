import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Platform, Text } from 'react-native'
import Animated from 'react-native-reanimated'

import type { ChatBlock, TeamStationClient } from '../../common/api'
import type { GameSocket } from '../../common/gameSocket'
import { Button, Screen } from '../components'
import { ActionList, ActionRow } from '../components/ActionRow'
import { Modal } from '../components/Modal'
import { useMovedTransition } from '../components/presenceMotion'
import { Reveal, useLeaving } from '../components/Reveal'
import { columnSpace } from '../components/Screen'
import { TextWidthButton } from '../components/TextWidthButton'
import { useMotionPreference } from '../components/useMotionPreference'
import { lstrings, sprintf } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import { ChatAvatar } from './ChatAvatar'
import { ChatBlockConfirmation } from './ChatBlockConfirmation'
import { ChatCrossfade } from './ChatCrossfade'
import { memberIdentity } from './chatIdentityModel'
import { ChatOverlayHost } from './ChatOverlayHost'
import { ChatRow } from './ChatRow'
import { getChatStyles } from './chatStyles'
import { uncertainDelivery, UnconfirmedChatBlock } from './engine/context'

const NOBODY: ChatBlock[] = []

const keyOf = (person: ChatBlock): string => person.userId

/** Account access uses the signed-in API, without enrolling encryption keys. */
export function BlockedPeople(props: {
  client: Pick<TeamStationClient, 'chatBlocks' | 'setChatBlock'>
  socket?: Pick<GameSocket, 'onChat'>
  onClose: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getChatStyles(theme)
  // The people as last read: a failure or a new read hides them, and keeps
  // them, so the list leaves drawn as it was.
  const [blocks, setBlocks] = useState<ChatBlock[]>()
  const [phase, setPhase] = useState<'loading' | 'failed' | 'read'>('loading')
  const [retry, setRetry] = useState(0)
  const [selected, setSelected] = useState<ChatBlock>()
  const generation = useRef(0)
  const lifetime = useRef(0)
  const { client, socket } = props
  const refresh = useCallback((): void => {
    const version = ++generation.current
    client
      .chatBlocks()
      .then(rows => {
        if (version !== generation.current) return
        setBlocks(rows)
        setPhase('read')
      })
      .catch(() => {
        if (version === generation.current) setPhase('failed')
      })
  }, [client])
  useEffect(() => {
    lifetime.current += 1
    setPhase('loading')
    refresh()
    const unsubscribe = socket?.onChat(event => {
      if (
        event.type === 'resync' ||
        (event.type === 'chatUser' && event.kind === 'blocks')
      )
        refresh()
    })
    return () => {
      lifetime.current += 1
      generation.current += 1
      unsubscribe?.()
    }
  }, [refresh, socket, retry])
  // The screen slides away before its caller drops it. Android reports no
  // dismissal, and plays its own.
  const [open, setOpen] = useState(true)
  const leaving = useRef(false)
  const leave = (): void => {
    if (leaving.current) return
    leaving.current = true
    setOpen(false)
    if (Platform.OS === 'android') props.onClose()
  }
  const dismissed = (): void => {
    if (leaving.current && Platform.OS !== 'android') props.onClose()
  }
  const people = useLeaving(blocks ?? NOBODY, keyOf)
  const firstLeaving = people.entries.findIndex(entry => !entry.shown)
  const listed = phase === 'read' && blocks != null && blocks.length > 0
  const empty = phase === 'read' && blocks?.length === 0
  // People who come with the card come as part of it.
  const cardWas = useRef(listed)
  useEffect(() => {
    cardWas.current = listed
  })
  // The rows on their way out that have given up their room. Until it does, a
  // row has it: named as gone from the first, it would have what is below fade
  // then, and move with no fade as the room goes. The last ones go with their
  // card, and its room at once.
  const [faded, setFaded] = useState<readonly string[]>([])
  const rows = people.entries.filter(
    ({ key, shown }) => shown || !faded.includes(key)
  )
  const arrangement = `${phase} ${listed} ${rows.map(({ key }) => key).join(' ')}`
  const moved = useMovedTransition(arrangement)
  const gap = columnSpace(theme)
  const reduced = useMotionPreference(true)
  return (
    <Modal
      visible={open}
      animationType={reduced ? 'fade' : 'slide'}
      onRequestClose={leave}
      onDismiss={dismissed}
    >
      <ChatOverlayHost>
        <Screen>
          <Text style={styles.title}>{lstrings.chat_blocked_people}</Text>
          <Reveal
            brisk
            shown={phase === 'failed'}
            gapBefore={gap}
            style={{ gap }}
          >
            <Text style={styles.error}>{lstrings.chat_cannot_load}</Text>
            <Button
              label={lstrings.common_retry}
              kind="text"
              onPress={() => {
                setRetry(retry + 1)
              }}
            />
          </Reveal>
          <Reveal brisk shown={phase === 'loading'} gapBefore={gap}>
            <Text style={styles.muted}>{lstrings.common_loading}</Text>
          </Reveal>
          <Reveal brisk shown={empty} gapBefore={gap}>
            <Text style={styles.muted}>
              {lstrings.chat_blocked_people_empty}
            </Text>
          </Reveal>
          <Reveal brisk shown={listed} gapBefore={gap}>
            <ActionList bounded>
              {people.entries.map(({ key, item: person, shown, fresh }, at) => (
                <ChatRow
                  key={key}
                  shown={shown}
                  appear={fresh && cardWas.current}
                  resizes
                  layout={moved}
                  follows={firstLeaving >= 0 && at > firstLeaving}
                  onFaded={() => {
                    setFaded(keys => [...keys, key])
                  }}
                  onGone={() => {
                    people.gone(key)
                    setFaded(keys => keys.filter(one => one !== key))
                  }}
                >
                  <ChatCrossfade id={person.shortName}>
                    <ActionRow
                      title={person.shortName}
                      leading={<ChatAvatar identity={memberIdentity(person)} />}
                      end={
                        <TextWidthButton
                          label={lstrings.chat_unblock}
                          accessibilityLabel={sprintf(
                            lstrings.chat_unblock_person,
                            person.shortName
                          )}
                          onPress={() => {
                            setSelected(person)
                          }}
                        />
                      }
                    />
                  </ChatCrossfade>
                </ChatRow>
              ))}
            </ActionList>
          </Reveal>
          <Animated.View layout={moved}>
            <Button label={lstrings.common_done} kind="text" onPress={leave} />
          </Animated.View>
          {selected != null && (
            <ChatBlockConfirmation
              key={selected.userId}
              name={selected.shortName}
              action="unblock"
              withdrawn={
                phase === 'read' &&
                blocks?.some(row => row.userId === selected.userId) === false
              }
              onClose={() => {
                setSelected(undefined)
              }}
              onConfirm={async () => {
                const owner = lifetime.current
                const version = ++generation.current
                const rows = await client
                  .setChatBlock(selected.userId, false)
                  .catch((error: unknown) => {
                    if (!uncertainDelivery(error)) throw error
                    // The list says whether it was saved, here as in the card.
                    if (owner === lifetime.current) refresh()
                    throw new UnconfirmedChatBlock(error, async () => {
                      const people = await client.chatBlocks()
                      return !people.some(
                        person => person.userId === selected.userId
                      )
                    })
                  })
                if (owner !== lifetime.current) return
                // One overtaken by another read asks again, the list staying
                // until the answer comes.
                if (version === generation.current) {
                  setBlocks(rows)
                  setPhase('read')
                } else refresh()
              }}
            />
          )}
        </Screen>
      </ChatOverlayHost>
    </Modal>
  )
}
