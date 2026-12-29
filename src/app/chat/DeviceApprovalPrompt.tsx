import React, {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { Platform, ScrollView, Text, View } from 'react-native'
import {
  cancelAnimation,
  ReduceMotion,
  useSharedValue
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import type { ChatPendingLink } from '../../common/api'
import { Button, Card } from '../components'
import { Expanding } from '../components/Expanding'
import { HeldWidth } from '../components/HeldWidth'
import { FADE_IN_MS, InPlaceFade } from '../components/InPlaceFade'
import { Modal, useModalShown } from '../components/Modal'
import { FADE_EASE, withFirstFrameTiming } from '../components/presenceMotion'
import { Reveal } from '../components/Reveal'
import { useStateMotion } from '../components/stateMotion'
import { lstrings, sprintf } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import { getChatStyles } from './chatStyles'
import { type DeviceApprovals, EMPTY_APPROVAL_STATE } from './deviceApprovals'
import { pendingLinkCode, spacedCode } from './engine/links'

export const DeviceApprovalContext = createContext<DeviceApprovals | undefined>(
  undefined
)
const noSubscribe = (): (() => void) => () => {}
const empty = (): typeof EMPTY_APPROVAL_STATE => EMPTY_APPROVAL_STATE

export function useDeviceApprovals(): {
  controller: DeviceApprovals | undefined
  state: ReturnType<DeviceApprovals['snapshot']>
} {
  const controller = useContext(DeviceApprovalContext)
  const state = useSyncExternalStore(
    controller?.subscribe ?? noSubscribe,
    controller?.snapshot ?? empty
  )
  return { controller, state }
}

/** What `DeviceApprovalActions` shows for one request. */
export type ShownApproval =
  /** Nothing has been listed for it yet. */
  | { kind: 'loading' }
  /** This device is not approved for chat, and cannot answer. */
  | { kind: 'notApproved' }
  /** The approvals could not be read. */
  | { kind: 'unread'; error: string }
  | {
      kind: 'request'
      link: ChatPendingLink
      /** This device is answering it, or was as it left the list. */
      deciding: boolean
      /** Still listed: it can be answered. */
      listed: boolean
    }

/**
 * What the actions of `id` show now. A request that has left the list goes on
 * as it was last listed: it can no longer be answered, and its card is waiting
 * to go.
 */
export function useShownApproval(id: string): ShownApproval {
  const { state } = useDeviceApprovals()
  const last = useRef<{ link: ChatPendingLink; deciding: boolean } | undefined>(
    undefined
  )
  const link = state.links.find(link => link.id === id)
  if (link != null) last.current = { link, deciding: state.busy === id }
  if (!state.settled) return { kind: 'loading' }
  if (!state.ready)
    return state.readError == null
      ? { kind: 'notApproved' }
      : { kind: 'unread', error: state.readError }
  const kept = last.current
  return kept?.link.id === id
    ? { kind: 'request', ...kept, listed: link != null }
    : { kind: 'loading' }
}

interface ActionsProps {
  id: string
  /**
   * Runs as Approve or Decline is pressed. What it returns runs once the press
   * is answered, and never when it fails: `taken` is false when the request had
   * already been answered or had expired.
   */
  onDecide?: () => (taken: boolean) => void
  showCode?: boolean
  /**
   * The request as its caller shows it, where that is not as it is listed now:
   * its digits are this one's, and Approve goes to no other key.
   */
  link?: ChatPendingLink
  /** Its request is not on screen to be read yet: a press does nothing. */
  unseen?: boolean
  /** `useShownApproval(id)`, from a caller that needs the same answer. */
  shown?: ShownApproval
}

/** Another request starts afresh, with nothing kept from the last. */
export function DeviceApprovalActions(props: ActionsProps): React.ReactElement {
  return <ApprovalActions key={props.id} {...props} />
}

function ApprovalActions(props: ActionsProps): React.ReactElement {
  const { controller, state } = useDeviceApprovals()
  const theme = useTheme()
  const styles = getChatStyles(theme)
  const { reducedMotion } = useStateMotion()
  const own = useShownApproval(props.id)
  const shown = props.shown ?? own
  if (shown.kind === 'loading')
    return <Text style={styles.muted}>{lstrings.common_loading}</Text>
  if (shown.kind === 'notApproved')
    return (
      <Text style={styles.muted}>
        {lstrings.chat_approval_on_linked_device}
      </Text>
    )
  if (shown.kind === 'unread')
    return (
      <View style={{ gap: theme.rem(0.5) }}>
        <Text style={styles.error}>{shown.error}</Text>
        <Button
          label={lstrings.common_retry}
          kind="secondary"
          onPress={() => {
            controller?.refresh().catch(() => undefined)
          }}
        />
      </View>
    )
  const { deciding, listed } = shown
  const link = props.link ?? shown.link
  const { boxPublicKey } = link.newDevice
  const code = pendingLinkCode(link)
  const disabled = !listed || state.busy != null
  const error = state.errorFor === props.id ? state.error : undefined
  const decide = (decision: 'approve' | 'decline'): void => {
    if (props.unseen === true) return
    const answered = props.onDecide?.()
    controller
      ?.decide(props.id, decision, boxPublicKey)
      .then(answered)
      .catch(() => undefined)
  }
  return (
    <View style={{ gap: theme.rem(0.5) }}>
      {props.showCode !== false && (
        <>
          <Text style={styles.muted}>
            {sprintf(lstrings.chat_devices_request_detail, link.newDevice.name)}
          </Text>
          <InPlaceFade id={reducedMotion ? 'code' : code}>
            <Text
              style={styles.heading}
              accessibilityLabel={sprintf(
                lstrings.chat_devices_code_label,
                code
              )}
            >
              {spacedCode(code)}
            </Text>
          </InPlaceFade>
        </>
      )}
      <ErrorLine>{state.readError}</ErrorLine>
      <ErrorLine>{error}</ErrorLine>
      {/* New buttons for another key: a press answers the digits it began on. */}
      <View key={boxPublicKey} style={styles.actions}>
        <HeldWidth held={deciding}>
          <Button
            label={lstrings.chat_devices_approve}
            accessibilityLabel={sprintf(
              lstrings.chat_devices_approve_label,
              link.newDevice.name
            )}
            busy={deciding}
            disabled={disabled}
            onPress={() => {
              decide('approve')
            }}
          />
        </HeldWidth>
        <Button
          label={lstrings.chat_devices_decline}
          accessibilityLabel={sprintf(
            lstrings.chat_devices_decline_label,
            link.newDevice.name
          )}
          kind="secondary"
          disabled={disabled}
          onPress={() => {
            decide('decline')
          }}
        />
      </View>
    </View>
  )
}

/**
 * Why a read or a decision failed, above the buttons it moves as it comes and
 * goes. With Reduce Motion on it comes and goes at once, with no fade.
 */
function ErrorLine(props: {
  children: string | undefined
}): React.ReactElement | null {
  const { children: words } = props
  const theme = useTheme()
  const { reducedMotion } = useStateMotion()
  const line = <Text style={getChatStyles(theme).error}>{words}</Text>
  if (reducedMotion) return words == null ? null : line
  return (
    <Reveal shown={words != null} gapAfter={theme.rem(0.5)}>
      {line}
    </Reveal>
  )
}

function DeviceApprovalDetails({
  link,
  heading
}: {
  link: ChatPendingLink
  heading: React.Ref<React.ComponentRef<typeof Text>>
}): React.ReactElement {
  const styles = getChatStyles(useTheme())
  const platform =
    link.newDevice.platform === 'web'
      ? lstrings.chat_devices_platform_web
      : link.newDevice.platform === 'ios'
        ? lstrings.chat_devices_platform_ios
        : lstrings.chat_devices_platform_android
  const title = (
    <Text
      ref={heading}
      accessibilityRole="header"
      {...HOLDS_FOCUS}
      style={[styles.heading, { outlineWidth: 0 }]}
    >
      {sprintf(lstrings.chat_devices_request, link.newDevice.name)}
    </Text>
  )
  return (
    <>
      {Platform.OS === 'android' ? (
        // On Android the heading's box takes the dialog's first focus, as the
        // heading does in a browser. TalkBack passes the box by and reads the
        // heading in it.
        <View
          focusable
          // Takes the focus as each request is drawn, however the last one
          // went. The dialog is a window of its own on Android, so nothing
          // outside it loses the focus.
          // eslint-disable-next-line @typescript-eslint/no-deprecated -- `focusable`, which it suggests, lets the box have the focus but does not give it back for the next request
          hasTVPreferredFocus
          collapsable={false}
          importantForAccessibility="no"
        >
          {title}
        </View>
      ) : (
        title
      )}
      <Text style={styles.muted}>
        {platform} · {new Date(link.createdAt).toLocaleString()}
      </Text>
    </>
  )
}

export function DeviceApprovalPrompt(): React.ReactElement | null {
  const { state } = useDeviceApprovals()
  const link = state.ready
    ? state.links.find(link => !state.dismissed.has(link.id))
    : undefined
  return link == null ? null : <PromptDialog link={link} />
}

/**
 * In a browser the dialog's heading can be given the focus, but is no stop of
 * the Tab key: the dialog opens with no button focused, a screen reader hears
 * whose request it is, and Tab goes on to the buttons. It comes first in the
 * dialog, so the modal gives it the focus itself as it has faded in.
 */
const HOLDS_FOCUS =
  Platform.OS === 'web' ? ({ tabIndex: -1 } as const) : undefined

/**
 * Moves the focus to the heading of a request that takes another's place.
 * Only from within the dialog, or from nothing: a dialog still opening does so
 * itself, and something over it may have the focus.
 */
function useFocusOnNext(
  request: string,
  heading: React.RefObject<React.ComponentRef<typeof Text> | null>
): void {
  const drawn = useRef(request)
  useLayoutEffect(() => {
    if (drawn.current === request) return
    drawn.current = request
    if (Platform.OS !== 'web') return
    // None while the dialog waits for another modal to go.
    const node = heading.current as HTMLElement | null
    const now = document.activeElement
    if (
      now == null ||
      now === document.body ||
      node?.closest('[aria-modal="true"]')?.contains(now) === true
    )
      node?.focus({ preventScroll: true })
  }, [request, heading])
}

/** The keys that press a focused button, or close a dialog. */
const PRESSING_KEYS = new Set(['Enter', ' ', 'Escape'])

/**
 * In a browser, lets a pressing key through only if it went down while this
 * request could be read (`readable`), and only once however long it is held.
 * Every key goes through while the dialog is not `shown`.
 */
function useFreshKeys(
  shown: boolean,
  request: string,
  readable: boolean
): void {
  useEffect(() => {
    if (Platform.OS !== 'web' || !shown) return
    const down = new Set<string>()
    const hear = (event: KeyboardEvent): void => {
      const { key, repeat, type } = event
      if (!PRESSING_KEYS.has(key)) return
      if (type === 'keyup' ? down.delete(key) : readable && !repeat) {
        if (type === 'keydown') down.add(key)
        return
      }
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    window.addEventListener('keydown', hear, true)
    window.addEventListener('keyup', hear, true)
    return () => {
      window.removeEventListener('keydown', hear, true)
      window.removeEventListener('keyup', hear, true)
    }
  }, [shown, request, readable])
}

/**
 * The longest the dialog waits to be told that it has faded in, counted in
 * drawn frames from when its modal is put on show. Android says so as the fade
 * starts, not as it ends, so there this alone is waited for: the 200 ms of
 * React Native's fade, and a few frames for its window to come. The others say
 * it at the end of theirs, a browser after 250 ms; this is for one that never
 * does, and counts nothing while a hidden tab draws no frame.
 */
const OPENING_MS = Platform.OS === 'android' ? 300 : 500

/**
 * Drawn in the dialog's modal, to follow whether that is on show: says when it
 * has had `OPENING_MS`, or is hidden, and keeps out keys not meant for the
 * request it shows.
 */
function Opening(props: {
  request: string
  readable: boolean
  onUp: (up: boolean) => void
}): null {
  const { request, readable, onUp } = props
  const shown = useModalShown()
  useFreshKeys(shown, request, readable)
  const clock = useSharedValue(0)
  useEffect(() => {
    if (!shown) return
    clock.value = 0
    clock.value = withFirstFrameTiming(
      1,
      {
        duration: OPENING_MS,
        easing: FADE_EASE,
        reduceMotion: ReduceMotion.Never
      },
      finished => {
        'worklet'
        if (finished === true) scheduleOnRN(onUp, true)
      }
    )
    return () => {
      cancelAnimation(clock)
      onUp(false)
    }
  }, [shown, clock, onUp])
  return null
}

/**
 * Whether request `id`, which has just taken another's place in the dialog,
 * has yet to fade in. It is timed as `InPlaceFade` times that fade, on the
 * same frames, so a slow phone cannot end it while the request is unseen. The
 * end of a fade names its request: heard late, once yet another has come, it
 * says nothing of that one. The request the dialog opens with fades in with it
 * (`Opening`).
 */
function useUnseen(id: string): boolean {
  const [drawn, setDrawn] = useState(id)
  const [seen, setSeen] = useState<string | undefined>(id)
  if (drawn !== id) {
    setDrawn(id)
    setSeen(undefined)
  }
  const unseen = seen !== id
  const clock = useSharedValue(0)
  useEffect(() => {
    if (!unseen) return
    clock.value = 0
    clock.value = withFirstFrameTiming(
      1,
      {
        duration: FADE_IN_MS,
        easing: FADE_EASE,
        reduceMotion: ReduceMotion.Never
      },
      finished => {
        'worklet'
        if (finished === true) scheduleOnRN(setSeen, id)
      }
    )
  }, [id, unseen, clock])
  return unseen
}

function PromptDialog({ link }: { link: ChatPendingLink }): React.ReactElement {
  const { controller } = useDeviceApprovals()
  const theme = useTheme()
  const { reducedMotion } = useStateMotion()
  // One request is one device key: with another, its digits are new.
  const request = `${link.id} ${link.newDevice.boxPublicKey}`
  // The buttons answer once the request can be read: when the dialog has faded
  // in, and when the next request has. With Reduce Motion on the dialog fades
  // in the same, and the next request is given that same time.
  const [up, setUp] = useState(false)
  const swapping = useUnseen(request)
  const unseen = !up || swapping
  const heading = useRef<React.ComponentRef<typeof Text>>(null)
  useFocusOnNext(request, heading)
  const close = (): void => {
    if (!unseen) controller?.dismiss(link.id)
  }
  // What eases its height clips while it moves, which would cut the shadows of
  // the buttons at its foot: it reaches over the card's inset and the gap above
  // Later, and pads them back, so nothing in it stands anywhere else.
  const room = theme.rem(1)
  return (
    <Modal
      transparent
      visible
      animationType="fade"
      onShow={() => {
        if (Platform.OS !== 'android') setUp(true)
      }}
      onRequestClose={close}
    >
      <Opening request={request} readable={!unseen} onUp={setUp} />
      <View
        style={{
          flex: 1,
          justifyContent: 'center',
          backgroundColor: theme.overlayBackgroundColor,
          padding: theme.rem(1)
        }}
      >
        <ScrollView
          contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}
        >
          <Card
            testID="chat-device-approval-prompt"
            style={{
              width: '100%',
              maxWidth: theme.rem(32),
              alignSelf: 'center',
              gap: theme.rem(1),
              ...(unseen && { pointerEvents: 'none' })
            }}
          >
            {/* The next request fades in as the last fades out over it, both
                from one frame: one that waited for its layout first would
                leave the dialog empty on a phone that reports it late. The
                dialog's height eases to it. With Reduce Motion on it takes
                the last one's place at once. */}
            <Expanding
              open
              resize={!reducedMotion}
              resizeOn={request}
              style={{ marginHorizontal: -room, marginBottom: -room }}
            >
              <View style={{ paddingHorizontal: room, paddingBottom: room }}>
                <InPlaceFade id={reducedMotion ? 'request' : request}>
                  <View key={request} style={{ gap: theme.rem(1) }}>
                    <DeviceApprovalDetails link={link} heading={heading} />
                    <DeviceApprovalActions
                      id={link.id}
                      link={link}
                      unseen={unseen}
                    />
                  </View>
                </InPlaceFade>
              </View>
            </Expanding>
            <Button
              key={request}
              label={lstrings.chat_approval_later}
              kind="text"
              onPress={close}
            />
          </Card>
        </ScrollView>
      </View>
    </Modal>
  )
}
