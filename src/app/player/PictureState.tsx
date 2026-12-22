import React from 'react'
import { StyleSheet, View, type ViewStyle } from 'react-native'

import { ChangeFade } from '../components/ChangeFade'

/**
 * What stands in a picture's place, in the middle of its box: a spinner, a
 * poster, or why there is nothing to play, named by `state`, or nothing. One
 * fades out as the next fades in, where they stand, over the picture. Not
 * Reanimated's `exiting`: taken away with its whole page, that leaves a copy
 * fading over the next page in a browser.
 */
export function PictureState(props: {
  state: string | undefined
  testID?: string
  children: React.ReactNode
}): React.ReactElement {
  const { state, testID, children } = props
  return (
    <ChangeFade change={state ?? ''} align="fill" waits style={styles.over}>
      {state == null ? null : (
        <View testID={testID} style={styles.inPlace}>
          {children}
        </View>
      )}
    </ChangeFade>
  )
}

/** Black over a picture while it is `shown`: it fades in and out. */
export function PictureCover(props: {
  shown: boolean
  testID: string
}): React.ReactElement {
  const { shown, testID } = props
  return (
    <ChangeFade change={shown ? 'cover' : ''} align="fill" style={styles.over}>
      {shown ? <View testID={testID} style={styles.cover} /> : null}
    </ChangeFade>
  )
}

const across: ViewStyle = {
  position: 'absolute',
  top: 0,
  right: 0,
  bottom: 0,
  left: 0
}

const styles = StyleSheet.create({
  over: { ...across, pointerEvents: 'none' },
  // In the middle: at the top it sat under the game's board, which hid the
  // first half of the words.
  inPlace: { ...across, alignItems: 'center', justifyContent: 'center' },
  cover: { ...across, backgroundColor: '#000000' }
})
