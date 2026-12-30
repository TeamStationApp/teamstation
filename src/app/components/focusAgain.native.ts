import type React from 'react'
import { codegenNativeCommands, type TextInput } from 'react-native'

type Field = React.ComponentRef<typeof TextInput>

// React Native's own `focus()` sends nothing for the field it knows to have
// the focus. This is the command it would send, which on Android focuses the
// view and asks for the keyboard (`ReactEditText.requestFocusFromJS`): with
// the focus there already, it does no more than ask.
const Commands = codegenNativeCommands<{ focus: (field: Field) => void }>({
  supportedCommands: ['focus']
})

/** Gives the focus to a field that has it already, which never blurs it. */
export function focusAgain(field: Field): void {
  Commands.focus(field)
}
