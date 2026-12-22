import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  AccessibilityInfo,
  Platform,
  Pressable,
  Text,
  TextInput,
  View
} from 'react-native'

import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ButtonIcon } from './ButtonIcon'
import type { IconName } from './Icon'

export interface TextFieldProps {
  label: string
  value: string
  onChangeText: (text: string) => void
  placeholder?: string
  secure?: boolean
  autoFocus?: boolean
  keyboardType?: 'default' | 'email-address' | 'number-pad'
  autoComplete?:
    | 'email'
    | 'username'
    | 'current-password'
    | 'new-password'
    | 'one-time-code'
    | 'off'
  /** Shown at the right of the label, e.g. "Forgot?". */
  action?: { label: string; onPress: () => void }
  error?: string
  onSubmitEditing?: () => void
  onFocus?: () => void
  disabled?: boolean
  /**
   * Read-only because something else sets the value: drawn dimmed, with no
   * clear button, so it doesn't look editable.
   */
  locked?: boolean
  multiline?: boolean
  maxLength?: number
  leadingIcon?: IconName
  inputRef?: React.Ref<React.ComponentRef<typeof TextInput>>
  /**
   * Android: edit in the field itself, never in the keyboard's full-screen
   * editor, which a phone held sideways opens over the whole screen.
   */
  disableFullscreenUI?: boolean
  /**
   * How the keyboard capitalizes. Sign-in fields leave this off. A name
   * field passes `words` so each word starts with a capital.
   */
  autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters'
  /** The input's test id, for a form end-to-end tests tap by id. */
  testID?: string
}

/**
 * A labelled field.
 *
 * The label sits above rather than floating inside: a placeholder that doubles
 * as a label disappears exactly when somebody needs it, which on a sign-in form
 * being filled in one-handed at a ball field is most of the time.
 *
 * A field with something in it carries a × to empty it. It appears only when
 * there is something to clear, so an empty form is not a row of buttons that
 * do nothing, and it is a disc rather than a bare glyph because a bare × over
 * a typed address reads as part of the text.
 */
export function TextField(props: TextFieldProps): React.ReactElement {
  const {
    label,
    value,
    onChangeText,
    placeholder,
    secure = false,
    autoFocus = false,
    keyboardType = 'default',
    autoComplete = 'off',
    action,
    error,
    onSubmitEditing,
    disableFullscreenUI,
    autoCapitalize = 'none'
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const [focused, setFocused] = useState(false)
  const input = useRef<React.ComponentRef<typeof TextInput> | null>(null)
  const { inputRef } = props
  // The input, kept here and given to the caller's ref. A callback ref's own
  // cleanup runs when the input goes, as it would given the ref itself: the
  // input's own ref merging calls this with null rather than running a
  // returned cleanup.
  const refCleanup = useRef<(() => void) | null>(null)
  const setInput = useCallback(
    (node: React.ComponentRef<typeof TextInput> | null) => {
      input.current = node
      if (typeof inputRef !== 'function') {
        if (inputRef != null) inputRef.current = node
        return
      }
      if (node == null) {
        const cleanup = refCleanup.current
        refCleanup.current = null
        if (cleanup != null) cleanup()
        else inputRef(null)
        return
      }
      const cleanup = inputRef(node)
      refCleanup.current = typeof cleanup === 'function' ? cleanup : null
    },
    [inputRef]
  )
  // The input and its Clear are one place for focus. The caller's onFocus
  // hears focus reach the input from outside them, once, even by way of the
  // Clear (Shift+Tab from the next control), and never focus moving between
  // them. The web's blur says where focus went; natively a blur waits a
  // turn, so a focus landing on the other half keeps it.
  const clearNode = useRef<React.ComponentRef<typeof View> | null>(null)
  const within = useRef<'input' | 'clear' | null>(null)
  /** Whether the caller has heard this stay in the field. */
  const heard = useRef(false)
  const leaving = useRef<ReturnType<typeof setTimeout> | null>(null)
  const enter = (where: 'input' | 'clear'): void => {
    if (leaving.current != null) clearTimeout(leaving.current)
    leaving.current = null
    within.current = where
  }
  const left = (): void => {
    within.current = null
    heard.current = false
  }
  const leave = (from: 'input' | 'clear', event: object): void => {
    if (within.current !== from) return
    if (Platform.OS === 'web') {
      const other = from === 'input' ? clearNode.current : input.current
      const next = 'relatedTarget' in event ? event.relatedTarget : null
      if (next == null || next !== other) left()
      return
    }
    if (leaving.current != null) clearTimeout(leaving.current)
    leaving.current = setTimeout(() => {
      leaving.current = null
      left()
    }, 0)
  }
  useEffect(
    () => () => {
      if (leaving.current != null) clearTimeout(leaving.current)
    },
    []
  )
  // Clear puts focus in the field once it is empty: when Clear had focus
  // (the keyboard's Clear), or on the web when a screen reader pressed it
  // from outside the field. On a phone a screen reader's focus moves to the
  // field, with no keyboard raised. Either waits for the empty field to be
  // drawn, so a caller's onFocus sees it empty and a screen reader reads it
  // empty. It lasts only the press's own turn: a caller that keeps its text
  // drops it.
  const refocus = useRef<'focus' | 'announce' | null>(null)
  useScreenReaderWatch()
  const { locked } = props
  // Android leaves a disabled input's autofill hint and value out of what it
  // hands a password manager, so a locked username would name no account. It
  // stays enabled there, and nothing can edit it: the view around it keeps
  // touches from it, focus from a screen reader raises no keyboard, and text
  // put in it is put back. A screen reader is told in words that it is read
  // only: `accessibilityState.disabled` would disable the input again.
  const lockedUsername =
    Platform.OS === 'android' &&
    locked === true &&
    props.autoComplete === 'username'
  useEffect(() => {
    const node = input.current
    const how = refocus.current
    if (how != null) {
      refocus.current = null
      if (value === '' && node != null) {
        if (how === 'focus') node.focus()
        else if (reader.on)
          AccessibilityInfo.sendAccessibilityEvent(node, 'focus')
        return
      }
    }
    // A Clear that goes while it has focus hears no blur: focus left it.
    if ((value === '' || locked === true) && within.current === 'clear') left()
  }, [value, locked])
  const pressClear = (event: { nativeEvent: object }): void => {
    // A press with no pointer (detail 0): a screen reader's, or the keyboard's.
    const pointer =
      'detail' in event.nativeEvent && event.nativeEvent.detail !== 0
    if (within.current === 'clear') refocus.current = 'focus'
    else if (Platform.OS !== 'web') refocus.current = 'announce'
    else if (within.current == null && !pointer) refocus.current = 'focus'
    onChangeText('')
    queueMicrotask(() => {
      refocus.current = null
    })
  }

  const textInput = (
    <TextInput
      ref={setInput}
      testID={props.testID}
      accessibilityLabel={label}
      value={value}
      editable={
        lockedUsername || (props.disabled !== true && props.locked !== true)
      }
      accessibilityHint={lockedUsername ? lstrings.field_read_only : undefined}
      {...(lockedUsername ? LOCKED_USERNAME : {})}
      multiline={props.multiline}
      maxLength={props.maxLength}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={theme.placeholderTextColor}
      secureTextEntry={secure}
      autoFocus={autoFocus}
      autoCapitalize={autoCapitalize}
      autoCorrect={false}
      keyboardType={keyboardType}
      // `one-time-code` is iOS's name for it and Android's is `sms-otp`;
      // give Android the wrong one and the code it has just received is
      // not offered above the keyboard, which is the whole point of
      // saying what the field is for.
      autoComplete={
        autoComplete === 'one-time-code'
          ? Platform.select({
              ios: 'one-time-code',
              default: 'sms-otp' as const
            })
          : autoComplete
      }
      // A field with somewhere to submit to says so on the key. The
      // default is a return arrow, which on a sign-in form looks like it
      // will add a line to a single-line field.
      returnKeyType={onSubmitEditing == null ? 'done' : 'go'}
      onSubmitEditing={onSubmitEditing}
      disableFullscreenUI={disableFullscreenUI}
      onFocus={() => {
        setFocused(true)
        enter('input')
        if (!heard.current) {
          heard.current = true
          props.onFocus?.()
        }
      }}
      onBlur={event => {
        setFocused(false)
        leave('input', event)
      }}
      style={[
        styles.input,
        props.leadingIcon != null && { paddingLeft: theme.rem(3) },
        props.multiline === true && {
          minHeight: theme.rem(6),
          paddingVertical: theme.rem(0.75),
          textAlignVertical: 'top'
        },
        // Room for the Clear disc whether or not it shows, so the field
        // keeps its size as the first key lands and when it is cleared.
        props.locked !== true && styles.inputWithClear,
        // Android's locked username can still take focus, from a hardware
        // keyboard or a screen reader, but has no caret and takes no typing.
        focused && !lockedUsername && styles.inputFocused,
        error != null && styles.inputError,
        props.locked === true && styles.inputLocked
      ]}
    />
  )

  return (
    <View style={styles.field}>
      <View style={styles.labelRow}>
        <Text style={styles.label}>{label.toUpperCase()}</Text>
        {action != null && (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              action.onPress()
            }}
          >
            <Text style={styles.action}>{action.label}</Text>
          </Pressable>
        )}
      </View>
      <View style={styles.inputRow}>
        {props.leadingIcon != null && (
          <View style={styles.leading} pointerEvents="none">
            <ButtonIcon name={props.leadingIcon} size={1.25} />
          </View>
        )}
        {lockedUsername ? (
          // No style: it stretches as the input does, so the field's layout
          // is the same with it as without.
          <View pointerEvents="none">{textInput}</View>
        ) : (
          textInput
        )}
        {value !== '' && props.locked !== true && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Clear ${label}`}
            disabled={props.disabled}
            // A mouse on Clear leaves focus in the field.
            {...(Platform.OS === 'web' ? KEEP_FOCUS : {})}
            ref={clearNode}
            onFocus={() => {
              enter('clear')
            }}
            onBlur={event => {
              leave('clear', event)
            }}
            onPress={pressClear}
            style={({ pressed }) => [styles.clear, pressed && styles.pressed]}
          >
            <ButtonIcon
              name="close"
              size={0.875}
              color={theme.clearIconColor}
            />
          </Pressable>
        )}
      </View>
      {error != null && <Text style={styles.error}>{error}</Text>}
    </View>
  )
}

/**
 * Whether a screen reader is on, kept by one subscription while any field is
 * mounted on a phone, so a Clear tells accessibility services nothing when
 * none is reading and never waits to ask.
 */
const reader = {
  on: false,
  fields: 0,
  stop: undefined as (() => void) | undefined
}

function useScreenReaderWatch(): void {
  useEffect(() => {
    if (Platform.OS === 'web') return
    reader.fields++
    if (reader.fields === 1) {
      let watching = true
      AccessibilityInfo.isScreenReaderEnabled()
        .then(on => {
          if (watching) reader.on = on
        })
        .catch(() => undefined)
      const changed = AccessibilityInfo.addEventListener(
        'screenReaderChanged',
        on => {
          reader.on = on
        }
      )
      reader.stop = () => {
        watching = false
        changed.remove()
        reader.on = false
      }
    }
    return () => {
      reader.fields--
      if (reader.fields > 0) return
      reader.stop?.()
      reader.stop = undefined
    }
  }, [])
}

/**
 * What an enabled input that is not to be edited carries (Android's locked
 * username). Touches are kept from it by the view around it: Android's text
 * input ignores `pointerEvents`.
 */
const LOCKED_USERNAME = {
  showSoftInputOnFocus: false,
  caretHidden: true,
  contextMenuHidden: true
} as const

/** The web's mousedown on Clear, which would otherwise take focus from the field. */
const KEEP_FOCUS: object = {
  onMouseDown: (event: { preventDefault: () => void }): void => {
    event.preventDefault()
  }
}

const getStyles = cacheStyles((theme: Theme) => ({
  field: {
    gap: theme.rem(theme.spaceSmRem)
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  label: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.8125),
    fontWeight: '700',
    letterSpacing: theme.rem(0.04),
    color: theme.primaryTextColor
  },
  action: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    fontWeight: '600',
    color: theme.activeColor
  },
  inputRow: {
    justifyContent: 'center'
  },
  leading: { position: 'absolute', left: theme.rem(1), zIndex: 1 },
  clear: {
    position: 'absolute',
    right: theme.rem(theme.spaceSmRem),
    width: theme.rem(1.375),
    height: theme.rem(1.375),
    borderRadius: theme.rem(0.6875),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.clearIconBackgroundColor
  },
  pressed: {
    opacity: 0.6
  },
  input: {
    minHeight: theme.rem(3),
    paddingHorizontal: theme.rem(theme.spaceMdRem),
    borderRadius: theme.rem(theme.radiusRem),
    borderWidth: 1,
    borderColor: theme.inputBorderColor,
    backgroundColor: theme.inputBackgroundColor,
    color: theme.inputTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(1)
  },
  inputWithClear: {
    // Room for the disc, so a long address does not run under it.
    paddingRight: theme.rem(2.5)
  },
  inputFocused: {
    borderWidth: 2,
    borderColor: theme.inputFocusBorderColor
  },
  inputError: {
    borderColor: theme.dangerColor
  },
  inputLocked: {
    color: theme.secondaryTextColor,
    borderStyle: 'dashed' as const
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.dangerColor
  }
}))
