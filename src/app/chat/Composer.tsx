import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import {
  Animated,
  BackHandler,
  Image,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  type TextInput,
  View
} from 'react-native'
import Reanimated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { Icon } from '../components'
import { ButtonIcon } from '../components/ButtonIcon'
import { useBackOverride } from '../components/headerSlot'
import { FADE_IN, useMovedTransition } from '../components/presenceMotion'
import { Reveal, useLeaving } from '../components/Reveal'
import { useMotionPreference } from '../components/useMotionPreference'
import { lstrings, sprintf } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import type { ChatFileOps } from './AttachmentView'
import { sendAllowed } from './chatComposeModel'
import { ChatComposerRow } from './ChatComposerRow'
import { ChatCrossfade } from './ChatCrossfade'
import * as platformFiles from './chatFiles'
import type { PickedFile, PickSource, StagedFile } from './chatFileTypes'
import type { ChatHold } from './chatHold'
import {
  type ComposerChange,
  type ComposerSelection,
  textEdit
} from './chatMentionsModel'
import { eased, useDrawn, useSlide, useToneStyle } from './chatMotion'
import { ChatScale } from './ChatScale'
import { ChatSlide } from './ChatSlide'
import {
  bindAttachmentMenu,
  bindComposerKeys,
  setComposerSelection,
  sizeComposerText,
  watchComposerWidth
} from './chatWebInteractions'
import { ComposerInput, usePlaceholderInk } from './composerInk'
import { LiftedView } from './ComposerLift'
import type { LiftMotion } from './composerLiftModel'
import { EmojiPicker } from './EmojiPicker'
import { HeldContent } from './HeldContent'

export type ComposerPicker = 'attachments' | 'emoji' | undefined

export interface ComposerProps {
  text: string
  onText: (text: string, change?: ComposerChange) => void
  /** Off while history is locked: the composer shows, but takes nothing. */
  enabled: boolean
  /** Not on show, sliding off or covered: it takes nothing, and looks as it was. */
  asleep?: boolean
  sending: boolean
  preparing?: boolean
  /** "Replying to <name>" with its snippet, or the edit being made. */
  context:
    | {
        kind: 'reply'
        name: string
        snippet: string
        hold: ChatHold
        /** The number of the view the name and the snippet are from. */
        from: number | undefined
      }
    | { kind: 'edit'; hasAttachments?: boolean; saving?: boolean }
    | undefined
  onCancelContext: () => void
  shortcutsActive?: boolean
  onEditLatest?: () => void
  onInterruptShortcut?: () => void
  files?: Pick<ChatFileOps, 'bytesUri' | 'releaseUri'>
  attachments: StagedFile[]
  onRemoveAttachment: (index: number) => void
  /** Where Attach can pick from; none hides it. An edit shows it disabled. */
  sources: PickSource[]
  onAttach: (source: PickSource) => void
  onSend: () => void
  onRead?: () => void
  picker: ComposerPicker
  onPickerChange: (picker: ComposerPicker) => void
  onOpenAttachments?: () => void
  attachmentPanelHeight?: number
  returnToKeyboard?: () => void
  returningToKeyboard?: boolean
  /** The closed drawer is still on its way out: drawn, and taking nothing. */
  drawerLeaving?: boolean
  /** The drawer's own motion, on Android. */
  panelLift?: LiftMotion
  /** Called before the drawer closes for a field that asks for the keyboard. */
  expectKeyboard?: () => void
  /** Runs the focus that brings the keyboard, once there is room for it. */
  beforeKeyboard?: (ask: () => void) => void
  /** Register a synchronous user-action focus handoff, scoped to this mount. */
  registerFocus?: (focus: (selection?: ComposerSelection) => void) => () => void
}

/** Whether files can be attached, and so whether the drawer is drawn. */
export function canAttachFiles(state: {
  enabled: boolean
  sending: boolean
  preparing: boolean
  editing: boolean
}): boolean {
  return state.enabled && !state.sending && !state.preparing && !state.editing
}

function DraftPhoto({
  file,
  files
}: {
  file: PickedFile
  files: Pick<ChatFileOps, 'bytesUri' | 'releaseUri'>
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const [preview, setPreview] = useState<{ file: PickedFile; uri: string }>()
  useEffect(() => {
    let live = true
    let made: string | undefined
    files
      .bytesUri(file.bytes, file.contentType, file.fileName)
      .then(uri => {
        if (live) {
          made = uri
          setPreview({ file, uri })
        } else files.releaseUri(uri).catch(() => undefined)
      })
      .catch(() => {})
    return () => {
      live = false
      if (made != null) files.releaseUri(made).catch(() => undefined)
    }
  }, [file, files])
  // Its box is there from the chip's first frame, so the chip keeps its size.
  return (
    <View style={styles.draftPhoto}>
      {preview?.file === file && (
        <Reanimated.View entering={FADE_IN}>
          <Image
            testID="chat-draft-photo"
            accessibilityLabel={file.fileName}
            source={{ uri: preview.uri }}
            resizeMode="cover"
            style={styles.draftPhoto}
          />
        </Reanimated.View>
      )}
    </View>
  )
}

/**
 * One staged file's chip. On the web it slides over as one before it comes or
 * goes; the phones move it through its layout (`useSlide`).
 */
function Chip(props: {
  row: React.RefObject<React.ComponentRef<typeof View> | null>
  children: React.ReactNode
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const chip = (
    <View testID="chat-attachment-chip" style={styles.file}>
      {props.children}
    </View>
  )
  return Platform.OS === 'web' ? (
    <ChatSlide container={props.row} standing>
      {chip}
    </ChatSlide>
  ) : (
    chip
  )
}

/**
 * A control's glyph, whose colour runs to a new one: the new is drawn over
 * the old as it fades in, in the same place.
 */
function ToneIcon(props: {
  name: 'add' | 'mood' | 'send'
  color: string
}): React.ReactElement {
  const { name, color } = props
  const [tones, setTones] = useState<{ now: string; before?: string }>({
    now: color
  })
  if (tones.now !== color) setTones({ now: color, before: tones.now })
  useEffect(() => {
    if (tones.before == null) return
    const timer = setTimeout(() => {
      setTones(({ now }) => ({ now }))
    }, 200)
    return () => {
      clearTimeout(timer)
    }
  }, [tones])
  return (
    <View>
      {tones.before != null && (
        <View style={StyleSheet.absoluteFill}>
          <ButtonIcon name={name} color={tones.before} />
        </View>
      )}
      <Reanimated.View
        key={color}
        entering={tones.before == null ? undefined : FADE_IN}
      >
        <ButtonIcon name={name} color={color} />
      </Reanimated.View>
    </View>
  )
}

/** The empty field's old words, fading out over the placeholder that comes. */
function FormerWords(props: {
  words: string
  shown: boolean
}): React.ReactElement | null {
  const styles = getStyles(useTheme())
  const [words, setWords] = useState<{ now: string; before?: string }>({
    now: props.words
  })
  if (words.now !== props.words)
    setWords({ now: props.words, before: words.now })
  const gone = useCallback((): void => {
    setWords(({ now }) => ({ now }))
  }, [])
  // With words typed over it nothing shows, then or once they are deleted.
  const covered = words.before != null && !props.shown
  useEffect(() => {
    if (covered) gone()
  }, [covered, gone])
  if (words.before == null || covered) return null
  return (
    <FadingWords key={words.before} onGone={gone} style={styles.formerWords}>
      {words.before}
    </FadingWords>
  )
}

function FadingWords(props: {
  onGone: () => void
  style: React.ComponentProps<typeof Text>['style']
  children: string
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const { onGone } = props
  const opacity = useSharedValue(1)
  const animated = useAnimatedStyle(() => ({ opacity: opacity.value }))
  useEffect(() => {
    opacity.value = withTiming(0, eased(120), done => {
      if (done === true) scheduleOnRN(onGone)
    })
  }, [opacity, onGone])
  return (
    <Reanimated.View
      testID="chat-composer-former-words"
      pointerEvents="none"
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, animated]}
    >
      <Text
        numberOfLines={1}
        style={[
          styles.input,
          Platform.OS === 'ios' && styles.iosTextInsets,
          props.style
        ]}
      >
        {props.children}
      </Text>
    </Reanimated.View>
  )
}

/**
 * Send's place in the row: it opens and closes beside the field, which
 * narrows and widens with it, as the button fades. Going, the button is drawn
 * as it last was and takes no touches.
 */
function SendSlot(props: {
  shown: boolean
  children: React.ReactNode
}): React.ReactElement | null {
  const { drawn, gone } = useDrawn(props.shown)
  const first = useRef(true)
  useEffect(() => {
    first.current = false
  }, [])
  if (!drawn) return null
  return (
    <SendSlotBody shown={props.shown} comes={!first.current} onGone={gone}>
      {props.children}
    </SendSlotBody>
  )
}

function SendSlotBody(props: {
  shown: boolean
  comes: boolean
  onGone: () => void
  children: React.ReactNode
}): React.ReactElement {
  const { shown, comes, onGone } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const reduced = useMotionPreference(true)
  // The row's gap before it comes and goes with it.
  const full = theme.rem(SEND_REM + ROW_GAP_REM)
  const width = useSharedValue(comes && !reduced ? 0 : full)
  const opacity = useSharedValue(comes ? 0 : 1)
  const animated = useAnimatedStyle(() => ({
    width: width.value,
    opacity: opacity.value
  }))
  const kept = useRef(props.children)
  if (shown) kept.current = props.children
  const wasShown = useRef(!comes)
  useLayoutEffect(() => {
    if (wasShown.current === shown) return
    wasShown.current = shown
    if (!reduced) {
      width.value = withTiming(shown ? full : 0, eased(220), done => {
        if (done === true && !shown) scheduleOnRN(onGone)
      })
    }
    opacity.value = withTiming(
      shown ? 1 : 0,
      eased(shown ? 160 : 120),
      done => {
        if (done === true && !shown && reduced) scheduleOnRN(onGone)
      }
    )
  }, [shown, reduced, full, width, opacity, onGone])
  return (
    <Reanimated.View
      testID="chat-send-slot"
      aria-hidden={!shown}
      style={[
        styles.sendSlot,
        !shown && { pointerEvents: 'none' as const },
        animated
      ]}
    >
      {kept.current}
    </Reanimated.View>
  )
}

/**
 * Where a message is written: the words, an emoji picker, an attachment
 * panel for photos, camera and files on supported devices, with a
 * chip for each picked file, and a chip for the message being replied to or
 * edited.
 */
export function Composer(props: ComposerProps): React.ReactElement {
  const {
    text,
    onText,
    onAttach,
    enabled,
    sending,
    context,
    attachments,
    registerFocus,
    picker,
    onPickerChange: setPicker
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const latest = useRef(props)
  latest.current = props
  const web = Platform.OS === 'web'
  const emoji = web && picker === 'emoji'
  const choosing = picker === 'attachments'
  // Asleep it takes nothing, and everything in it stays drawn as it was: an
  // open picker is still open when the conversation comes back.
  const asleep = props.asleep === true
  const takes = enabled && !asleep
  const offersAttach = canAttachFiles({
    enabled,
    sending,
    preparing: props.preparing === true,
    editing: context?.kind === 'edit'
  })
  const canAttach = offersAttach && !asleep
  const closePickers = useCallback(() => {
    setPicker(undefined)
  }, [setPicker])
  useEffect(() => {
    if (!enabled || context?.kind === 'edit' || (choosing && !offersAttach))
      closePickers()
  }, [enabled, context?.kind, choosing, offersAttach, closePickers])
  // A permission change or a conversation switch can unmount this field
  // while its parent stays on screen. Release the picker owned by this mount.
  useLayoutEffect(() => closePickers, [closePickers])
  useEffect(() => {
    if (choosing && !web) Keyboard.dismiss()
  }, [choosing, web])
  const angle = useRef(new Animated.Value(0)).current
  const reduced = useMotionPreference()
  useEffect(() => {
    const target = choosing ? 1 : 0
    if (reduced) {
      angle.setValue(target)
      return
    }
    const animation = Animated.timing(angle, {
      toValue: target,
      duration: 150,
      useNativeDriver: Platform.OS !== 'web'
    })
    animation.start()
    return () => {
      animation.stop()
    }
  }, [choosing, angle, reduced])
  const input = useRef<React.ComponentRef<typeof TextInput>>(null)
  useLayoutEffect(() => {
    if (web) sizeComposerText(input.current)
  }, [web, text])
  useEffect(() => {
    if (web) return watchComposerWidth(input.current)
  }, [web])
  const toggleRef = useRef<React.ComponentRef<typeof View>>(null)
  const panelRef = useRef<React.ComponentRef<typeof View>>(null)
  const focusingField = useRef(false)
  const resumeKeyboard = props.returnToKeyboard
  const returnToField = useCallback(() => {
    resumeKeyboard?.()
    closePickers()
    const field = input.current
    if (Platform.OS === 'android' && field?.isFocused() === true) field.blur()
    focusingField.current = true
    try {
      field?.focus()
    } finally {
      focusingField.current = false
    }
  }, [closePickers, resumeKeyboard])
  // The shell owns predictive Back on Android. An open drawer takes the
  // scene's back action as well as ordinary hardware Back.
  useBackOverride(!web && choosing && !asleep, returnToField)
  useEffect(() => {
    if (!choosing || asleep) return
    if (Platform.OS === 'android') {
      const back = BackHandler.addEventListener('hardwareBackPress', () => {
        returnToField()
        return true
      })
      return () => {
        back.remove()
      }
    }
    if (web) {
      const unbind = bindAttachmentMenu(
        panelRef.current,
        toggleRef.current,
        returnToField,
        closePickers
      )
      return () => {
        // Falling asleep, it closes nothing, and hands no focus back.
        unbind?.(latest.current.asleep !== true)
      }
    }
  }, [asleep, choosing, closePickers, returnToField, web])
  const selection = useRef<ComposerSelection>({
    start: text.length,
    end: text.length
  })
  const editKey = useRef<string | undefined>(undefined)
  const pendingCaret = useRef<ComposerSelection | undefined>(undefined)
  const [caretRevision, setCaretRevision] = useState(0)
  const [focusRevision, setFocusRevision] = useState(0)
  const canSend = sendAllowed({
    enabled,
    sending,
    preparing: props.preparing === true,
    text,
    attachments,
    editingCaption: context?.kind === 'edit' && context.hasAttachments === true
  })
  const showSend =
    text.trim() !== '' ||
    attachments.length > 0 ||
    (context?.kind === 'edit' && context.hasAttachments === true)
  const acceptsShortcut =
    takes &&
    props.preparing !== true &&
    props.shortcutsActive === true &&
    !emoji &&
    !choosing
  const shortcut =
    acceptsShortcut && context?.kind === 'edit' && context.saving !== true
      ? 'Escape'
      : acceptsShortcut &&
          !sending &&
          context == null &&
          text === '' &&
          attachments.length === 0 &&
          props.onEditLatest != null
        ? 'ArrowUp'
        : undefined
  const hardware = useRef<(key: string) => boolean>(() => false)
  hardware.current = key => {
    if (key !== shortcut) return false
    if (key === 'Escape') props.onCancelContext()
    else props.onEditLatest?.()
    return true
  }
  useEffect(
    () =>
      registerFocus?.(caret => {
        if (!latest.current.enabled || latest.current.asleep === true) return
        latest.current.expectKeyboard?.()
        closePickers()
        // A browser shows its keyboard only from within the press.
        if (web) input.current?.focus()
        else setFocusRevision(value => value + 1)
        if (caret != null) {
          pendingCaret.current = caret
          setCaretRevision(value => value + 1)
        }
      }),
    [registerFocus, closePickers, web]
  )
  // After the reply or edit bar that came with it: one that grew the composer
  // under a keyboard already on its way would send the messages to their new
  // end at once.
  useLayoutEffect(() => {
    if (focusRevision === 0) return
    const focus = (): void => {
      const now = latest.current
      if (!now.enabled || now.asleep === true) return
      // Opened since, so the reader wants it and not the keyboard.
      if (now.picker != null) return
      const field = input.current
      // Android keeps a field focused after Back hides its keyboard, and
      // focusing it again shows nothing; refocusing brings the keyboard back.
      if (Platform.OS === 'android' && field?.isFocused() === true) field.blur()
      field?.focus()
    }
    const { beforeKeyboard } = latest.current
    if (beforeKeyboard == null) focus()
    else beforeKeyboard(focus)
  }, [focusRevision])
  useLayoutEffect(() => {
    const caret = pendingCaret.current
    if (caret == null || !takes) return
    pendingCaret.current = undefined
    selection.current = caret
    setComposerSelection(input.current, caret)
  }, [text, takes, caretRevision])
  useEffect(
    () =>
      bindComposerKeys(
        input.current,
        () => {
          const current = latest.current
          if (
            sendAllowed({
              enabled: current.enabled && current.asleep !== true,
              sending: current.sending,
              preparing: current.preparing === true,
              text: current.text,
              attachments: current.attachments,
              editingCaption:
                current.context?.kind === 'edit' &&
                current.context.hasAttachments === true
            })
          )
            current.onSend()
        },
        key => hardware.current(key),
        () => latest.current.onInterruptShortcut?.()
      ),
    []
  )

  const attach = (source: PickSource): void => {
    const current = latest.current
    if (
      !current.enabled ||
      current.asleep === true ||
      current.sending ||
      current.preparing === true ||
      current.context?.kind === 'edit'
    )
      return
    closePickers()
    onAttach(source)
  }

  const sourceLabels = {
    photos: lstrings.chat_photo_library,
    camera: lstrings.chat_camera,
    files: lstrings.chat_file
  }
  const sourceIcons = {
    photos: 'photoLibrary',
    camera: 'camera',
    files: 'description'
  } as const
  const compactSources =
    !web && (props.attachmentPanelHeight ?? 260) < theme.rem(6)
  const leaving = props.drawerLeaving === true
  const showSources =
    leaving ||
    (offersAttach && (choosing || (!web && props.returningToKeyboard === true)))
  const usable = choosing && !leaving
  const sourceButtons =
    showSources &&
    props.sources.map(source => (
      <Pressable
        key={source}
        accessibilityRole="button"
        accessibilityLabel={sourceLabels[source]}
        onPress={() => {
          attach(source)
        }}
        style={({ pressed }) => [
          web ? styles.menuItem : styles.source,
          compactSources && styles.compactSource,
          pressed && styles.pressed
        ]}
      >
        <View
          style={[
            !web && styles.sourceIcon,
            compactSources && styles.compactSourceIcon
          ]}
        >
          <ButtonIcon
            name={sourceIcons[source]}
            color={theme.primaryTextColor}
          />
        </View>
        <Text style={styles.sourceText}>{sourceLabels[source]}</Text>
      </Pressable>
    ))
  const panelID = usable ? 'chat-attachment-panel' : undefined
  const panelProps = {
    ref: panelRef,
    pointerEvents: usable && !asleep ? ('auto' as const) : ('none' as const),
    accessibilityElementsHidden: !usable,
    importantForAccessibility: usable
      ? ('auto' as const)
      : ('no-hide-descendants' as const)
  }
  const filesRow = useRef<React.ComponentRef<typeof View>>(null)
  const chips = useLeaving(attachments, stagedIdOf)
  const slide = useSlide(attachments.map(stagedIdOf).join(' '))
  // Chips that come with their row come as part of it, and a restored
  // draft's stand at once.
  const rowStood = useRef(false)
  useEffect(() => {
    rowStood.current = attachments.length > 0
  })
  // A long draft gone at once, as it is sent, leaves the field one line: it
  // closes to that from the height it had, and what stands over it with it.
  const rowHeight = useRef(0)
  const wrote = useRef(text)
  const [given, setGiven] = useState<{ room: number; time: number }>()
  const room = rowHeight.current - theme.rem(SEND_REM)
  if (wrote.current !== text) {
    const emptied = wrote.current !== '' && text === ''
    wrote.current = text
    if (emptied && room > 1 && !reduced && !asleep)
      setGiven({ room, time: (given?.time ?? 0) + 1 })
    else if (given != null) setGiven(undefined)
  }
  const taken = useCallback((): void => {
    setGiven(undefined)
  }, [])
  const fieldTone = useToneStyle(
    enabled,
    theme.inactiveBackgroundColor,
    theme.inputBackgroundColor
  )
  const sendTone = useToneStyle(
    canSend,
    theme.inactiveBackgroundColor,
    theme.primaryButtonColor
  )
  const placeholder = enabled
    ? lstrings.chat_composer
    : lstrings.chat_composer_locked
  const inked = usePlaceholderInk(
    input,
    placeholder,
    theme.placeholderTextColor
  )
  const gap = theme.rem(theme.spaceXsRem)
  // With Reduce Motion on the row takes its place over the picker at once.
  const lifted = useMovedTransition(String(emoji))
  const contextTitle =
    context == null
      ? undefined
      : context.kind === 'reply'
        ? sprintf(lstrings.chat_replying_to, context.name)
        : lstrings.chat_editing
  const contextDetail = context?.kind === 'reply' ? context.snippet : undefined

  return (
    <View style={styles.composer}>
      <Reveal brisk shown={context != null} resizes gapAfter={gap}>
        <View style={styles.chip}>
          <View style={styles.chipText}>
            <ChatCrossfade
              id={
                contextTitle == null
                  ? undefined
                  : JSON.stringify([contextTitle, contextDetail])
              }
            >
              {context?.kind === 'reply' ? (
                <HeldContent hold={context.hold} from={context.from}>
                  <Text style={styles.chipTitle}>{contextTitle}</Text>
                  <Text style={styles.chipDetail} numberOfLines={1}>
                    {contextDetail}
                  </Text>
                </HeldContent>
              ) : (
                <Text style={styles.chipTitle}>{contextTitle}</Text>
              )}
            </ChatCrossfade>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              context?.kind === 'reply'
                ? lstrings.chat_cancel_reply
                : lstrings.chat_cancel_edit
            }
            disabled={context?.kind === 'edit' && context.saving === true}
            onPress={props.onCancelContext}
            style={styles.chipClose}
          >
            <ButtonIcon
              name="close"
              size={1}
              color={theme.secondaryTextColor}
            />
          </Pressable>
        </View>
      </Reveal>
      <Reveal brisk shown={attachments.length > 0} resizes gapAfter={gap}>
        <View ref={filesRow} style={styles.files}>
          {chips.entries.map(({ key, item: file, shown, fresh }) => (
            <Reveal
              brisk
              key={key}
              still
              shown={shown}
              appear={fresh && rowStood.current}
              layout={slide}
              onGone={() => {
                chips.gone(key)
              }}
            >
              <Chip row={filesRow}>
                {file.contentType.startsWith('image/') ? (
                  <DraftPhoto
                    file={file}
                    files={props.files ?? platformFiles}
                  />
                ) : (
                  <Icon
                    name="attach_file"
                    size={0.875}
                    color={theme.secondaryTextColor}
                  />
                )}
                <Text style={styles.fileName} numberOfLines={1}>
                  {file.fileName}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={sprintf(
                    lstrings.chat_remove_attachment,
                    file.fileName
                  )}
                  onPress={() => {
                    props.onRemoveAttachment(attachments.indexOf(file))
                  }}
                >
                  <ButtonIcon
                    name="close"
                    size={0.875}
                    color={theme.secondaryTextColor}
                  />
                </Pressable>
              </Chip>
            </Reveal>
          ))}
        </View>
      </Reveal>
      <Reanimated.View
        layout={web ? lifted : undefined}
        onLayout={event => {
          rowHeight.current = event.nativeEvent.layout.height
        }}
      >
        <ChatComposerRow style={styles.row} collapsable={false}>
          {web && (
            // Going, it is drawn as it was, no longer the open panel.
            <ChatScale
              testID={panelID}
              shown={showSources}
              from={0.95}
              fadesIn
              style={styles.webMenu}
            >
              <View {...panelProps} style={styles.menuRows}>
                {sourceButtons}
              </View>
            </ChatScale>
          )}
          {props.sources.length > 0 && (
            <Pressable
              accessibilityRole="button"
              ref={toggleRef}
              testID="chat-attachment-toggle"
              accessibilityLabel={
                choosing
                  ? lstrings.chat_close_attachments
                  : lstrings.chat_attach
              }
              accessibilityState={{ disabled: !canAttach, expanded: choosing }}
              disabled={!canAttach}
              onPress={() => {
                if (choosing) returnToField()
                else {
                  if (!web) props.onOpenAttachments?.()
                  setPicker('attachments')
                }
              }}
              style={({ pressed }) => [styles.icon, pressed && styles.pressed]}
            >
              <Animated.View
                style={{
                  transform: [
                    {
                      rotate: angle.interpolate({
                        inputRange: [0, 1],
                        outputRange: ['0deg', '45deg']
                      })
                    }
                  ]
                }}
              >
                <ToneIcon
                  name="add"
                  color={
                    offersAttach
                      ? theme.primaryTextColor
                      : theme.tertiaryTextColor
                  }
                />
              </Animated.View>
            </Pressable>
          )}
          <Reanimated.View
            testID="chat-composer-field"
            style={[styles.field, fieldTone]}
          >
            {given != null && (
              <ClosingRoom
                key={given.time}
                from={given.room + theme.rem(SEND_REM) - 2}
                to={theme.rem(SEND_REM) - 2}
                onGone={taken}
              />
            )}
            {Platform.OS === 'ios' && (
              // UITextView can change its intrinsic height on blur. Measure the
              // draft at the same width so the field and buttons keep their size
              // when the keyboard gives way to the attachment panel.
              <Text
                accessible={false}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={[styles.input, styles.measureText]}
              >
                {text + '\u200b'}
              </Text>
            )}
            <ComposerInput
              {...inked}
              ref={input}
              onPressIn={() => {
                if (choosing) returnToField()
              }}
              onFocus={() => {
                if (choosing && !focusingField.current) {
                  resumeKeyboard?.()
                  closePickers()
                }
                props.onRead?.()
              }}
              onBlur={props.onInterruptShortcut}
              nativeID={
                shortcut === 'ArrowUp'
                  ? 'chatComposerEditLatest'
                  : shortcut === 'Escape'
                    ? 'chatComposerCancelEdit'
                    : 'chatComposerField'
              }
              testID="chat-composer"
              accessibilityLabel={lstrings.chat_composer}
              value={text}
              onSelectionChange={event => {
                selection.current = event.nativeEvent.selection
              }}
              onKeyPress={event => {
                const key = event.nativeEvent.key
                if (
                  'chatHardwareKey' in event.nativeEvent &&
                  event.nativeEvent.chatHardwareKey === true &&
                  hardware.current(key)
                )
                  return
                if (key !== 'ArrowUp') latest.current.onInterruptShortcut?.()
                // A native hardware press can interrupt an older-page lookup while
                // the text system continues to handle the actual key normally.
                if (key !== 'Unidentified') editKey.current = key
              }}
              onChangeText={next => {
                const change = {
                  selection: selection.current,
                  key: editKey.current
                }
                editKey.current = undefined
                const edit = textEdit(latest.current.text, next, change)
                selection.current = { start: edit.afterEnd, end: edit.afterEnd }
                onText(next, change)
              }}
              editable={takes}
              multiline
              {...(web ? { numberOfLines: 1 } : {})}
              placeholder={placeholder}
              placeholderTextColor={theme.placeholderTextColor}
              style={[
                styles.input,
                Platform.OS === 'ios' && StyleSheet.absoluteFill,
                Platform.OS === 'ios' && styles.iosTextInsets,
                // iOS keeps a multiline field at its old height when a send
                // clears the draft from outside; an empty field is one line.
                Platform.OS === 'ios' && text === '' && styles.inputEmpty
              ]}
            />
            <FormerWords words={placeholder} shown={text === ''} />
            {web && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={lstrings.chat_emoji}
                accessibilityState={{ disabled: !enabled, expanded: emoji }}
                disabled={!takes}
                onPress={() => {
                  setPicker(emoji ? undefined : 'emoji')
                }}
                style={({ pressed }) => [
                  styles.emoji,
                  pressed && styles.pressed
                ]}
              >
                <ToneIcon
                  name="mood"
                  color={
                    enabled ? theme.primaryTextColor : theme.tertiaryTextColor
                  }
                />
              </Pressable>
            )}
          </Reanimated.View>
          <SendSlot shown={showSend}>
            <Pressable
              accessibilityRole="button"
              testID="chat-send"
              accessibilityLabel={lstrings.chat_send}
              accessibilityState={{ disabled: !canSend }}
              disabled={!canSend}
              onPress={props.onSend}
              style={({ pressed }) => [
                styles.sendTarget,
                pressed && styles.pressed
              ]}
            >
              <Reanimated.View style={[styles.send, sendTone]}>
                <ToneIcon
                  name="send"
                  color={
                    canSend ? theme.buttonTextColor : theme.tertiaryTextColor
                  }
                />
              </Reanimated.View>
            </Pressable>
          </SendSlot>
        </ChatComposerRow>
      </Reanimated.View>
      {!web && showSources && (
        <LiftedView
          testID={panelID}
          {...panelProps}
          lift={props.panelLift}
          style={[
            styles.sources,
            { height: props.attachmentPanelHeight ?? 260 }
          ]}
        >
          <ScrollView
            keyboardShouldPersistTaps="always"
            contentContainerStyle={[
              styles.sourceRow,
              compactSources && styles.compactSourceRow
            ]}
          >
            {sourceButtons}
          </ScrollView>
        </LiftedView>
      )}
      <Reveal brisk shown={emoji} gapBefore={gap}>
        <View pointerEvents={asleep ? 'none' : 'auto'}>
          <EmojiPicker
            onPick={picked => {
              onText(text + picked, {
                selection: { start: text.length, end: text.length }
              })
            }}
            onClose={() => {
              closePickers()
            }}
          />
        </View>
      </Reveal>
    </View>
  )
}

/** Holds the field it stands in open, less and less, down to one line. */
function ClosingRoom(props: {
  from: number
  to: number
  onGone: () => void
}): React.ReactElement {
  const { from, to, onGone } = props
  const height = useSharedValue(from)
  useEffect(() => {
    height.value = withTiming(to, eased(220), done => {
      if (done === true) scheduleOnRN(onGone)
    })
  }, [height, to, onGone])
  const animated = useAnimatedStyle(() => ({ height: height.value }))
  return (
    <Reanimated.View
      testID="chat-composer-room"
      style={[{ width: 0, pointerEvents: 'none' }, animated]}
    />
  )
}

const stagedIdOf = (file: StagedFile): string => file.stagedId

/** Send's side, and the row's gap, in rem. */
const SEND_REM = 2.75
const ROW_GAP_REM = 0.25

const getStyles = cacheStyles((theme: Theme) => ({
  composer: {
    gap: theme.rem(theme.spaceXsRem),
    paddingVertical: theme.rem(theme.spaceXsRem)
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: theme.rem(ROW_GAP_REM)
  },
  icon: {
    width: theme.rem(2.75),
    height: theme.rem(2.75),
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.radiusPill,
    backgroundColor: theme.pillBackground
  },
  emoji: {
    width: theme.rem(2.5),
    height: theme.rem(2.5),
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-end',
    borderRadius: theme.radiusPill
  },
  field: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: theme.inputBorderColor,
    borderRadius: theme.rem(1.375)
  },
  pressed: {
    opacity: 0.6
  },
  input: {
    flex: 1,
    minWidth: 0,
    minHeight: theme.rem(2.75) - 2,
    maxHeight: theme.rem(8) - 2,
    lineHeight: theme.rem(1.25),
    textAlignVertical: 'center',
    includeFontPadding: false,
    backgroundColor: 'transparent',
    color: theme.inputTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(1),
    paddingHorizontal: theme.rem(0.875),
    paddingVertical: theme.rem(0.75) - 1
  },
  measureText: { opacity: 0 },
  // UITextView measures a taller first line than the browser textarea.
  // Leave that line and both borders within the adjacent 2.75rem control.
  iosTextInsets: {
    paddingVertical: theme.rem(0.625) - 1
  },
  inputEmpty: {
    height: theme.rem(2.75) - 2
  },
  formerWords: {
    color: theme.placeholderTextColor
  },
  // Send keeps its place at the end of the row as its slot opens and closes.
  sendSlot: {
    height: theme.rem(SEND_REM),
    marginLeft: -theme.rem(ROW_GAP_REM),
    alignItems: 'flex-end',
    overflow: 'hidden'
  },
  sendTarget: {
    width: theme.rem(SEND_REM),
    height: theme.rem(SEND_REM),
    borderRadius: theme.radiusPill
  },
  send: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.radiusPill
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceSmRem),
    backgroundColor: theme.containerBackgroundColor,
    borderRadius: theme.radiusPill,
    paddingHorizontal: theme.rem(1.25),
    paddingVertical: theme.rem(0.375)
  },
  chipText: {
    flex: 1
  },
  chipTitle: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.8125),
    fontWeight: '600',
    color: theme.activeColor
  },
  chipDetail: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.secondaryTextColor
  },
  chipClose: {
    padding: theme.rem(0.25)
  },
  files: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.rem(theme.spaceXsRem)
  },
  file: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(0.25),
    maxWidth: theme.rem(14),
    borderRadius: theme.rem(1),
    backgroundColor: theme.containerBackgroundColor,
    paddingHorizontal: theme.rem(0.625),
    paddingVertical: theme.rem(0.25)
  },
  fileName: {
    flexShrink: 1,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.primaryTextColor
  },
  draftPhoto: {
    width: theme.rem(3),
    height: theme.rem(3),
    borderRadius: theme.rem(0.5)
  },
  webMenu: {
    position: 'absolute',
    // Attach is bottom-aligned in the row even when the text field grows.
    bottom: theme.rem(2.75),
    left: 0,
    marginBottom: theme.rem(0.375),
    width: theme.rem(11),
    maxWidth: '100%',
    zIndex: 1,
    borderWidth: 1,
    borderColor: theme.inputBorderColor,
    borderRadius: theme.rem(0.875),
    backgroundColor: theme.cardBackgroundColor,
    // It comes from Attach, under its corner.
    transformOrigin: 'left bottom'
  },
  menuRows: { padding: theme.rem(0.25) },
  menuItem: {
    flexDirection: 'row',
    minHeight: theme.rem(2.75),
    alignItems: 'center',
    gap: theme.rem(0.75),
    paddingHorizontal: theme.rem(0.75)
  },
  sources: {
    overflow: 'hidden',
    backgroundColor: theme.containerBackgroundColor,
    borderRadius: theme.rem(1.5)
  },
  sourceRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'flex-start',
    paddingTop: theme.rem(1.25),
    paddingHorizontal: theme.rem(1),
    gap: theme.rem(1)
  },
  compactSourceRow: {
    paddingTop: 0,
    paddingHorizontal: theme.rem(0.5)
  },
  compactSource: {
    minHeight: theme.rem(2.75),
    justifyContent: 'center',
    gap: 0
  },
  compactSourceIcon: {
    width: theme.rem(1.5),
    height: theme.rem(1.5)
  },
  source: {
    alignItems: 'center',
    minWidth: theme.rem(3),
    flexShrink: 1,
    gap: theme.rem(0.4)
  },
  sourceIcon: {
    width: theme.rem(3),
    height: theme.rem(3),
    borderRadius: theme.radiusPill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.isDark
      ? theme.pillBackground
      : theme.cardBackgroundColor,
    borderWidth: 1,
    borderColor: theme.inputBorderColor
  },
  sourceText: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    textAlign: 'center',
    color: theme.primaryTextColor
  }
}))
