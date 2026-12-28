import type React from 'react'
import type { TextInput } from 'react-native'

/** Gives the focus to a field that has it already, which never blurs it. */
export function focusAgain(field: React.ComponentRef<typeof TextInput>): void {
  field.focus()
}
