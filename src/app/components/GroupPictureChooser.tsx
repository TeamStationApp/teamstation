import React, { useCallback, useEffect, useState } from 'react'
import { Image, Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { GroupPicture } from '../../common/groupCreation'
import type { AvailablePicture } from '../../common/pictureCatalog'
import { pickAccountPhoto } from '../platform/pickAccountPhoto'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Button } from './Button'
import { EasedSwap } from './EasedSwap'
import { GroupEmblem } from './GroupEmblem'
import { personInitialsOf } from './initials'
import { PersonEmblem, type PersonEmblemProps } from './PersonEmblem'
import { PhotoGrid } from './PhotoGrid'
import { groupTile, type GroupTileSource } from './teamTile'

/**
 * The group a picture is chosen for: its tile's colour comes from its id,
 * which a group being created does not have yet.
 */
export type PictureGroup = Pick<GroupTileSource, 'kind' | 'id' | 'leagueId'>

/** A person, whose own tile previews the initials of `name`. */
export type PicturePerson = Pick<PersonEmblemProps, 'userId'>

/** Whose picture is chosen: a group's, or a person's photo. */
export type PictureOwner =
  | { group: PictureGroup; person?: undefined }
  | { group?: undefined; person: PicturePerson }

export function GroupPictureChooser({
  client,
  name,
  group,
  person,
  fitInitials = false,
  allowCatalog = false,
  value,
  onChange,
  pickPhoto = pickAccountPhoto,
  eased = false
}: {
  client: TeamStationClient
  name: string
  fitInitials?: boolean
  allowCatalog?: boolean
  value?: GroupPicture
  onChange: (picture: GroupPicture) => void
  pickPhoto?: typeof pickAccountPhoto
  /**
   * Eases what comes and goes in it (`ui-state-animation`): the errors, the
   * preview, the sports pictures and the mark on the one chosen.
   */
  eased?: boolean
} & PictureOwner): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(CHOICE_GAP_REM)
  /** Which photo was picked: another one cross-fades with it. */
  const [photos, setPhotos] = useState(0)
  const letters =
    person != null
      ? personInitialsOf(name)
      : groupTile({ ...group, name }).initials
  const [entries, setEntries] = useState<AvailablePicture[]>([])
  const [error, setError] = useState('')
  const load = useCallback(async (): Promise<void> => {
    if (!allowCatalog) return
    try {
      setEntries(await client.pictures())
      setError('')
    } catch {
      setError(
        'Sports pictures could not load. Retry, add a photo, or use initials.'
      )
    }
  }, [client, allowCatalog])
  useEffect(() => {
    load().catch(() => undefined)
  }, [load])
  const upload = async (): Promise<void> => {
    try {
      const image = await pickPhoto()
      if (image != null) {
        onChange({ image })
        setPhotos(value => value + 1)
        setError('')
      }
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'The photo could not be read. Retry.'
      )
    }
  }
  const failure = (
    <>
      <Text accessibilityRole="alert" style={styles.error}>
        {error}
      </Text>
      {allowCatalog && (
        <Button
          label="Retry pictures"
          kind="secondary"
          onPress={() => {
            load().catch(() => undefined)
          }}
        />
      )}
    </>
  )
  const photo = value?.image != null && (
    <>
      <Image
        accessibilityLabel="Your selected photo"
        source={{
          uri: `data:${value.image.contentType};base64,${value.image.base64}`
        }}
        style={styles.preview}
      />
      <Text style={styles.hint}>Your photo is selected.</Text>
    </>
  )
  const pictures = (
    <PhotoGrid
      entries={entries}
      selectedId={value?.catalogId}
      eased={eased}
      onSelect={catalogId => {
        onChange({ catalogId })
      }}
      onUpload={() => {
        upload().catch(() => undefined)
      }}
    />
  )
  const usesInitials =
    value != null && value.catalogId == null && value.image == null
  const initials = usesInitials && (
    <View
      style={styles.initials}
      accessibilityLabel={`Initials preview: ${letters}`}
    >
      {person != null ? (
        <PersonEmblem
          {...person}
          name={name}
          size={6}
          fitInitials={fitInitials}
        />
      ) : (
        <GroupEmblem
          {...group}
          name={name}
          size={6}
          fitInitials={fitInitials}
        />
      )}
      <Text style={styles.hint}>Initials selected.</Text>
    </View>
  )
  return (
    <View style={styles.choice}>
      {eased ? (
        <>
          <EasedSwap id={error} open={error !== ''} gap={gap}>
            <View style={styles.choice}>{failure}</View>
          </EasedSwap>
          <EasedSwap id={String(photos)} open={photo !== false} gap={gap}>
            <View style={styles.choice}>{photo}</View>
          </EasedSwap>
        </>
      ) : (
        <>
          {error !== '' && failure}
          {photo}
        </>
      )}
      {!allowCatalog ? (
        <Button
          label="Add Photo"
          kind="secondary"
          onPress={() => {
            upload().catch(() => undefined)
          }}
        />
      ) : eased ? (
        <EasedSwap id={entries.length === 0 ? 'none' : 'pictures'}>
          {pictures}
        </EasedSwap>
      ) : (
        pictures
      )}
      <Button
        label="Use initials"
        kind="secondary"
        onPress={() => {
          onChange({ initials: true })
        }}
      />
      {eased ? (
        <EasedSwap id="initials" open={usesInitials} gap={gap}>
          {initials}
        </EasedSwap>
      ) : (
        initials
      )}
    </View>
  )
}

const CHOICE_GAP_REM = 1

const getStyles = cacheStyles((theme: Theme) => ({
  choice: { gap: theme.rem(CHOICE_GAP_REM) },
  initials: { alignItems: 'center' as const, gap: theme.rem(0.5) },
  preview: {
    width: theme.rem(6),
    height: theme.rem(6),
    alignSelf: 'center' as const,
    borderRadius: theme.rem(1)
  },
  hint: { fontSize: theme.rem(0.875), color: theme.secondaryTextColor },
  error: { fontSize: theme.rem(0.875), color: theme.dangerColor }
}))
