import React from 'react'
import { Pressable, View } from 'react-native'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { BluePillButton } from './BluePillButton'
import { ButtonIcon } from './ButtonIcon'
import { CachedPicture } from './CachedPicture'
import { EditBadge } from './EditBadge'
import { Icon } from './Icon'

/**
 * A venue's or field's photo in a hero card, 16:9 and full width, or a quiet
 * tile with the field mark when there is none yet — and offline, when the
 * phone has no file of it (`CachedPicture`).
 *
 * With `onChangePhoto` it is added and changed in place: an `Add Photo` pill
 * in the empty tile, and a press anywhere on a photo, which carries a pencil.
 * A photo that will not draw is still one to change, never one to add.
 */
export function PlacePhoto({
  uri,
  name,
  onChangePhoto,
  disabled = false,
  broken = false
}: {
  uri: string | null
  /** The venue's or field's name. */
  name: string
  /** For a person who may change the photo. */
  onChangePhoto?: () => void
  disabled?: boolean
  /** The photo is known not to load: its mark at once, asking for nothing. */
  broken?: boolean
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const tile = (mark: React.ReactElement): React.ReactElement => (
    <View
      testID="place-photo-empty"
      accessibilityLabel={`${name}: no photo yet`}
      style={[styles.frame, styles.empty]}
    >
      {mark}
    </View>
  )
  const photo = (fallback: React.ReactElement): React.ReactElement =>
    broken ? (
      fallback
    ) : (
      <CachedPicture
        testID="place-photo"
        accessibilityLabel={`${name} photo`}
        uri={uri}
        resizeMode="cover"
        style={styles.frame}
        fallback={fallback}
      />
    )
  if (onChangePhoto == null)
    return photo(tile(<Icon name="stadium" size={2.5} />))
  if (uri == null)
    return tile(
      <BluePillButton
        label="Add Photo"
        accessibilityLabel={`Add ${name} photo`}
        disabled={disabled}
        onPress={onChangePhoto}
      />
    )
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Change ${name} photo`}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onChangePhoto}
    >
      {photo(tile(<ButtonIcon name="stadium" size={2.5} />))}
      <EditBadge style={styles.badge} />
    </Pressable>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  frame: {
    width: '100%' as const,
    aspectRatio: 16 / 9,
    borderRadius: theme.rem(0.75),
    overflow: 'hidden' as const
  },
  empty: {
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    backgroundColor: theme.containerBackgroundColor
  },
  badge: { top: theme.rem(0.5), right: theme.rem(0.5) }
}))
