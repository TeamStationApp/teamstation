import React, { useState } from 'react'
import { Platform, Pressable, Text, TextInput, View } from 'react-native'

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
    'email' | 'current-password' | 'new-password' | 'one-time-code' | 'off'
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
  // The Clear disc stays mounted beside the field; while there is nothing to
  // clear it is a nameless spacer.
  const hiddenWhileEmpty = value === ''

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
        <TextInput
          ref={props.inputRef}
          testID={props.testID}
          accessibilityLabel={label}
          value={value}
          editable={props.disabled !== true && props.locked !== true}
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
            props.onFocus?.()
          }}
          onBlur={() => {
            setFocused(false)
          }}
          style={[
            styles.input,
            props.leadingIcon != null && { paddingLeft: theme.rem(3) },
            props.multiline === true && {
              minHeight: theme.rem(6),
              paddingVertical: theme.rem(0.75),
              textAlignVertical: 'top'
            },
            // Room for the Clear disc whether or not it shows, so the first
            // key never relayouts the field: iOS dropped the keys typed while
            // the field changed size under them.
            props.locked !== true && styles.inputWithClear,
            focused && styles.inputFocused,
            error != null && styles.inputError,
            props.locked === true && styles.inputLocked
          ]}
        />
        {props.locked !== true && (
          // Always mounted, and always the same button element, so typing
          // never adds, removes or replaces a view beside the field. While
          // the field is empty it has no name: invisible, untouchable, and in
          // no accessibility tree, tab order or page query.
          <Pressable
            accessibilityRole="button"
            {...clearAccessibility(label, hiddenWhileEmpty)}
            disabled={props.disabled === true || hiddenWhileEmpty}
            onPress={() => {
              onChangeText('')
            }}
            style={({ pressed }) => [
              styles.clear,
              hiddenWhileEmpty && styles.clearHidden,
              pressed && styles.pressed
            ]}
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
 * The Clear disc's name: named for its field while there is text to clear.
 * While the field is empty it has no name and is hidden from VoiceOver,
 * TalkBack and the page (`aria-hidden`, which React Native turns into
 * `accessibilityElementsHidden` and `no-hide-descendants`); being disabled
 * also takes it out of the web's tab order. So nothing finds a Clear that
 * does nothing.
 */
export function clearAccessibility(
  label: string,
  hidden: boolean
): Pick<
  React.ComponentProps<typeof Pressable>,
  'accessibilityLabel' | 'aria-hidden'
> {
  // `false` rather than absent once filled: React Native maps aria-hidden
  // only when it is set, so the first key must undo the empty field's hiding.
  return hidden
    ? { 'aria-hidden': true }
    : { accessibilityLabel: `Clear ${label}`, 'aria-hidden': false }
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
  clearHidden: {
    opacity: 0,
    pointerEvents: 'none' as const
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
