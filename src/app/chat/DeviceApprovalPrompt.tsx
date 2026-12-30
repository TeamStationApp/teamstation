import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import {
  Platform,
  ScrollView,
  type StyleProp,
  Text,
  type TextStyle,
  View,
  type ViewProps
} from 'react-native'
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
import {
  moveScreenReader,
  screenReaderOn,
  useScreenReaderWatch
} from '../components/screenReader'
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
      /** The device key that answer is for. */
      decidingKey: string | undefined
      /** Still listed: it can be answered. */
      listed: boolean
    }

type Requested = Extract<ShownApproval, { kind: 'request' }>

/**
 * What the actions of `id` show now. A request that has left the list goes on
 * as it was last listed: it can no longer be answered, and its card is waiting
 * to go.
 */
export function useShownApproval(id: string): ShownApproval {
  const { state } = useDeviceApprovals()
  const last = useRef<Omit<Requested, 'kind' | 'listed'> | undefined>(undefined)
  const link = state.links.find(link => link.id === id)
  if (link != null)
    last.current = {
      link,
      deciding: state.busy === id,
      decidingKey: state.busyKey
    }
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
   * The request as its caller shows it, where that is not as it is listed now.
   */
  link?: ChatPendingLink
  /** Its request is still fading in. */
  unseen?: boolean
  /** A screen reader passes over all of it for now. */
  passedOver?: boolean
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
  const own = useShownApproval(props.id)
  const shown = props.shown ?? own
  const held = useUnseen(
    (props.link ?? (shown.kind === 'request' ? shown.link : undefined))
      ?.newDevice.boxPublicKey
  )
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
  const { listed, decidingKey } = shown
  const link = props.link ?? shown.link
  const { boxPublicKey } = link.newDevice
  const code = pendingLinkCode(link)
  // The buttons of another key are at rest, as wide as they stay: they have no
  // width yet to hold beside a spinner.
  const deciding =
    shown.deciding && (decidingKey == null || decidingKey === boxPublicKey)
  const disabled = !listed || state.busy != null
  const error = state.errorFor === props.id ? state.error : undefined
  const decide = (decision: 'approve' | 'decline'): void => {
    if (props.unseen === true || held) return
    const answered = props.onDecide?.()
    controller
      ?.decide(props.id, decision, boxPublicKey)
      .then(answered)
      .catch(() => undefined)
  }
  return (
    <View
      {...heardUnless(props.passedOver === true)}
      style={{ gap: theme.rem(0.5) }}
    >
      {props.showCode !== false && (
        <>
          <Text style={styles.muted}>
            {sprintf(lstrings.chat_devices_request_detail, link.newDevice.name)}
          </Text>
          <ApprovalCode code={code} style={styles.heading} />
        </>
      )}
      <ErrorLine>{state.readError}</ErrorLine>
      <ErrorLine>{error}</ErrorLine>
      {/* The buttons belong to the digits above them, and are drawn with them. */}
      <View key={`${boxPublicKey} ${held}`} style={styles.actions}>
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
 * For a view TalkBack is to pass over for a while, with all that is in it. It
 * is a view of Android's all along, so nothing in it is drawn again as that
 * changes.
 */
const heardUnless = (
  passedOver: boolean
): Pick<ViewProps, 'collapsable' | 'importantForAccessibility'> => ({
  collapsable: false,
  importantForAccessibility: passedOver ? 'no-hide-descendants' : 'auto'
})

/** A request's six digits. Another key's fade in as the last fade out. */
export function ApprovalCode(props: {
  code: string
  style: StyleProp<TextStyle>
}): React.ReactElement {
  const { code, style } = props
  const { reducedMotion } = useStateMotion()
  return (
    <InPlaceFade id={reducedMotion ? 'code' : code}>
      <Text
        style={style}
        accessibilityLabel={sprintf(lstrings.chat_devices_code_label, code)}
      >
        {spacedCode(code)}
      </Text>
    </InPlaceFade>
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

type Heading = React.ComponentRef<typeof Text>

function DeviceApprovalDetails({
  link,
  readable,
  passedOver,
  heading
}: {
  link: ChatPendingLink
  readable: boolean
  /** A screen reader passes over all but the heading for now. */
  passedOver: boolean
  heading: React.RefCallback<Heading>
}): React.ReactElement {
  const styles = getChatStyles(useTheme())
  // Android gives the heading's box the focus each time this turns on.
  const [drawing, setDrawing] = useState(true)
  useEffect(() => {
    if (Platform.OS !== 'android') return
    const timer = setTimeout(() => {
      setDrawing(false)
    }, DRAWN_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [])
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
        // On Android the heading's box takes the keyboard's focus, as the
        // heading does in a browser. The box is no stop of TalkBack's: the
        // heading in it is, as the first of the dialog's texts.
        <View
          focusable
          // Takes the focus as each request is drawn, and as it can be read.
          // The dialog is a window of its own on Android, so nothing outside
          // it loses the focus.
          // eslint-disable-next-line @typescript-eslint/no-deprecated -- `focusable`, which it suggests, lets the box have the focus but does not give it back for the next request
          hasTVPreferredFocus={drawing || readable}
          collapsable={false}
          importantForAccessibility="no"
        >
          {title}
        </View>
      ) : (
        title
      )}
      <Text
        importantForAccessibility={passedOver ? 'no-hide-descendants' : 'auto'}
        style={styles.muted}
      >
        {platform} · {new Date(link.createdAt).toLocaleString()}
      </Text>
    </>
  )
}

/** Until a request's first draw is on an Android screen, a few frames. */
const DRAWN_MS = 100

export function DeviceApprovalPrompt(): React.ReactElement | null {
  const { state } = useDeviceApprovals()
  // From before the dialog opens, for it to know then whether one is on.
  useScreenReaderWatch()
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
 * In a browser, moves the focus to the heading of a request that takes
 * another's place, and again once a request can be read. Only from within the
 * dialog, or from nothing: something over it may have the focus.
 */
function useFocusOnHeading(
  request: string,
  readable: boolean,
  heading: () => Heading | undefined
): void {
  const drawn = useRef(request)
  useLayoutEffect(() => {
    // A dialog still opening gives its heading the focus itself.
    if (drawn.current === request && !readable) return
    drawn.current = request
    if (Platform.OS !== 'web') return
    // None while the dialog waits for another modal to go.
    const node = heading() as HTMLElement | undefined
    const now = document.activeElement
    if (
      now == null ||
      now === document.body ||
      node?.closest('[aria-modal="true"]')?.contains(now) === true
    )
      node?.focus({ preventScroll: true })
  }, [request, readable, heading])
}

/**
 * TalkBack puts its frame somewhere in a new window of its own accord, about
 * 0.8 s after the window has faded in, unless it is in there by then. While
 * all but the heading is passed over, that can only be the heading.
 */
const TALKBACK_ENTERS_MS = 1000

/**
 * TalkBack settles about a fifth of a second after the next request can be
 * read. The heading is given to it again after that.
 */
const TALKBACK_RETURNS_MS = 600

/**
 * On a phone, starts a screen reader on the heading once a request can be
 * read: before that it passes over what is still fading in. VoiceOver starts
 * at the top of a dialog that opens by itself. Returns whether TalkBack has yet
 * to be brought to this request's heading: it is given that first, then the
 * rest, since an app is not told where TalkBack is. A dialog that has been
 * hidden (`up` is false) opens anew.
 */
function useReaderOnHeading(
  request: string,
  up: boolean,
  readable: boolean,
  heading: () => Heading | undefined
): boolean {
  const [brought, setBrought] = useState<string>()
  const opened = useRef(false)
  useEffect(() => {
    if (!up) opened.current = false
  }, [up])
  useEffect(() => {
    setBrought(undefined)
  }, [request, up])
  useEffect(() => {
    if (!readable) return
    const opening = !opened.current
    // TalkBack has yet to enter the window: a request that changes before it
    // has waits as long as the first.
    if (Platform.OS !== 'android') opened.current = true
    if (opening && Platform.OS === 'ios') return
    const move = (): void => {
      const node = heading()
      if (node != null) moveScreenReader(node)
    }
    move()
    if (Platform.OS !== 'android') return
    // Again once TalkBack has put its frame where it would by itself. Where it
    // is on the heading already, this does nothing.
    const timer = setTimeout(
      () => {
        move()
        opened.current = true
        setBrought(request)
      },
      opening ? TALKBACK_ENTERS_MS : TALKBACK_RETURNS_MS
    )
    return () => {
      clearTimeout(timer)
    }
  }, [request, readable, heading])
  return Platform.OS === 'android' && brought !== request && screenReaderOn()
}

/**
 * The heading of the request shown, and the ref that takes it. The last
 * request's is drawn until it has faded out, after the next one's has come, so
 * each is kept under its own request, and one that goes takes none away. They
 * are the few requests a dialog shows while it stands.
 */
function useHeadingOf(
  request: string
): [() => Heading | undefined, React.RefCallback<Heading>] {
  const drawn = useRef(new Map<string, Heading>())
  const shown = useCallback(() => drawn.current.get(request), [request])
  const take = useCallback(
    (node: Heading | null) => {
      if (node != null) drawn.current.set(request, node)
    },
    [request]
  )
  return [shown, take]
}

/** The keys that press a focused button, or close a dialog. */
const PRESSING_KEYS = new Set(['Enter', ' ', 'Escape'])

/** In a browser, follows the pressing keys for the request on show. */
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
 * has had `OPENING_MS`, or is hidden, and follows the keys of the request it
 * shows.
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
 * Whether `id`, a request or a device key which has just taken another's
 * place, has yet to fade in. It is timed as `InPlaceFade` times that fade, on
 * the same frames, and the end of a fade names what it was of. The first is
 * taken as seen: what it is drawn in fades in with it (`Opening`). None yet, or
 * none for a while, is no change.
 */
export function useUnseen(id: string | undefined): boolean {
  const [drawn, setDrawn] = useState(id)
  const [seen, setSeen] = useState<string | undefined>(id)
  if (id != null && drawn !== id) {
    setDrawn(id)
    setSeen(drawn == null ? id : undefined)
  }
  const unseen = id != null && seen !== id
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
  // One request is one device key.
  const request = `${link.id} ${link.newDevice.boxPublicKey}`
  // A request can be read once the dialog has faded in, and the next request
  // has. With Reduce Motion on the dialog fades in the same, and the next
  // request is given that same time.
  const [up, setUp] = useState(false)
  const swapping = useUnseen(request)
  const unseen = !up || swapping
  const [heading, takeHeading] = useHeadingOf(request)
  useFocusOnHeading(request, !unseen, heading)
  const placing = useReaderOnHeading(request, up, !unseen, heading)
  const held = unseen || placing
  const close = (): void => {
    if (!held) controller?.dismiss(link.id)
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
            // TalkBack reads what stands right in a scroll view as one: with
            // the card no part of what it sees, each text is a stop.
            importantForAccessibility="no"
            style={{
              width: '100%',
              maxWidth: theme.rem(32),
              alignSelf: 'center',
              gap: theme.rem(1),
              ...(held && { pointerEvents: 'none' })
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
                    <DeviceApprovalDetails
                      link={link}
                      readable={!unseen}
                      passedOver={placing}
                      heading={takeHeading}
                    />
                    <DeviceApprovalActions
                      id={link.id}
                      link={link}
                      unseen={held}
                      passedOver={placing}
                    />
                  </View>
                </InPlaceFade>
              </View>
            </Expanding>
            <View key={request} {...heardUnless(placing)}>
              <Button
                label={lstrings.chat_approval_later}
                kind="text"
                onPress={close}
              />
            </View>
          </Card>
        </ScrollView>
      </View>
    </Modal>
  )
}
