import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { Text } from 'react-native'

import type { GameSocket } from '../../common/gameSocket'
import { Button, Screen } from '../components'
import { useShowsModal } from '../components/modalPresence'
import { lstrings } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import type { ChatSearchSession } from './chatSearchSession'
import { getChatStyles } from './chatStyles'
import type { ChatEngine } from './engine/engine'
import { type ChatKeysClient, resetUnreadableChat } from './engine/links'
import { type ChatKeyStore, UnreadableKeyRecordError } from './keyRecord'
import { keyStore } from './keyStore'
import { LinkDeviceScreen } from './LinkDeviceScreen'
import type { ChatScreenEngine } from './screenEngine'

export interface ChatGateProps {
  /** `status`, when given, lets a gate over a started engine show at once. */
  engine: Pick<ChatScreenEngine, 'start'> &
    Partial<
      Pick<
        ChatEngine,
        'status' | 'canReadCachedChat' | 'webDeviceGate' | 'subscribe'
      >
    >
  /** The web workspace's search, shared across the list and reader scenes. */
  search?: ChatSearchSession
  client: ChatKeysClient
  userId: string
  /** The key store the engine uses; the platform's own by default. */
  store?: ChatKeyStore
  device?: { name: string; platform: 'web' | 'ios' | 'android' }
  pollMs?: number
  /** The person's socket, whose chat hints answer a link; none polls. */
  socket?: Pick<GameSocket, 'onChat'>
  /** Told why chat did not start, each time it does not (`chatStartLog`). */
  onFailure?: (error: unknown) => void
  children: React.ReactNode
}

/**
 * What every chat screen stands behind: this device set up for chat.
 *
 * Opening Chat starts the engine (`ensureEnrolled`): a person new to chat
 * enrols here, and a device of someone who already uses chat elsewhere
 * shows `LinkDeviceScreen` until it is linked or reset, then starts again.
 *
 * A start that fails offers another try. When it failed because the keys
 * saved on this device cannot be read, trying again cannot help, so it
 * also offers to reset chat on this device: `resetUnreadableChat` revokes
 * the device those keys belonged to and wipes the record, and chat starts
 * again as a new device. The record is kept until the person asks for
 * that, and through a reset that could not revoke the device.
 *
 * Each chat screen has its own gate: a chat pushed over the chat list is a
 * screen of its own. Over an engine that has already started, the gate shows
 * its screen at once while the start runs again behind it, rather than a
 * moment of "Loading" as the chat slides in.
 */
export function ChatGate(props: ChatGateProps): React.ReactElement {
  const { engine, client, userId, children, search } = props
  const styles = getChatStyles(useTheme())
  const [startState, setState] = useState<
    'starting' | 'ready' | 'link' | 'failed'
  >(() => (engine.status === 'ready' ? 'ready' : 'starting'))
  const deviceGate = useSyncExternalStore(
    useCallback(
      (changed: () => void) => engine.subscribe?.(changed) ?? (() => {}),
      [engine]
    ),
    () => engine.webDeviceGate
  )
  const state = deviceGate?.state ?? startState
  const [startFailure, setFailure] = useState<unknown>(undefined)
  const failure =
    deviceGate?.state === 'failed' ? deviceGate.error : startFailure
  const [resetting, setResetting] = useState(false)
  const [round, setRound] = useState(0)
  const onFailure = useRef(props.onFailure)
  onFailure.current = props.onFailure
  const mounted = useRef(true)
  // Until this device is set up for chat (linked and approved), it counts
  // as a modal: the ask about notifications waits.
  useShowsModal(state !== 'ready')
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    let live = true
    setState(current =>
      current === 'ready' && engine.status === 'ready' ? current : 'starting'
    )
    engine
      .start()
      .then(status => {
        if (live)
          setState(
            status === 'ready' || engine.webDeviceGate != null
              ? 'ready'
              : 'link'
          )
      })
      .catch((error: unknown) => {
        onFailure.current?.(error)
        if (!live) return
        if (
          engine.webDeviceGate != null ||
          (search?.snapshot().open === true &&
            engine.canReadCachedChat?.(error) === true)
        ) {
          setState('ready')
          return
        }
        setFailure(error)
        setState('failed')
      })
    return () => {
      live = false
    }
  }, [engine, round, search])

  if (state === 'ready') return <>{children}</>
  if (state === 'link') {
    return (
      <LinkDeviceScreen
        client={client}
        userId={userId}
        store={props.store}
        device={props.device}
        pollMs={props.pollMs}
        socket={props.socket}
        onDone={() => {
          setRound(current => current + 1)
        }}
      />
    )
  }
  const newer =
    failure instanceof UnreadableKeyRecordError &&
    failure.reason === 'unknownVersion'
  const unreadable = failure instanceof UnreadableKeyRecordError && !newer
  const reset = (): void => {
    setResetting(true)
    resetUnreadableChat({
      client,
      store: props.store ?? keyStore,
      userId
    })
      .then(() => {
        if (mounted.current) setRound(current => current + 1)
      })
      .catch((error: unknown) => {
        onFailure.current?.(error)
        if (mounted.current) setFailure(error)
      })
      .finally(() => {
        if (mounted.current) setResetting(false)
      })
  }
  return (
    <Screen>
      {state === 'failed' ? (
        <>
          <Text style={styles.error}>{lstrings.chat_cannot_load}</Text>
          {unreadable && (
            <Text style={styles.muted}>{lstrings.chat_keys_unreadable}</Text>
          )}
          {newer && (
            <Text style={styles.muted}>{lstrings.chat_keys_newer}</Text>
          )}
          <Button
            label={lstrings.common_retry}
            kind="secondary"
            disabled={resetting}
            onPress={() => {
              setRound(current => current + 1)
            }}
          />
          {unreadable && (
            <Button
              label={lstrings.chat_reset_submit}
              kind="primary"
              busy={resetting}
              disabled={resetting}
              onPress={reset}
            />
          )}
        </>
      ) : (
        <Text style={styles.muted}>{lstrings.chat_loading}</Text>
      )}
    </Screen>
  )
}
