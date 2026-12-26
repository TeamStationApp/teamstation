import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Image, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import type { GroupPicture } from '../../common/groupCreation'
import type { AvailablePicture } from '../../common/pictureCatalog'
import { pickAccountPhoto } from '../platform/pickAccountPhoto'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Button } from './Button'
import { EasedSwap } from './EasedSwap'
import { GroupEmblem } from './GroupEmblem'
import { personInitialsOf } from './initials'
import { InPlaceFade } from './InPlaceFade'
import { PersonEmblem, type PersonEmblemProps } from './PersonEmblem'
import { PhotoGrid } from './PhotoGrid'
import { useMovedTransition } from './presenceMotion'
import { Reveal } from './Reveal'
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

/**
 * A part of the chooser that comes and goes: at once, or `animated` growing
 * in and collapsing out with the gap on its `side` of the buttons.
 */
function Part({
  animated,
  shown,
  side,
  layout,
  children
}: {
  animated: boolean
  shown: boolean
  side: 'above' | 'below'
  /** How it takes its new place when a part above it comes or goes. */
  layout?: ReturnType<typeof useMovedTransition>
  children: React.ReactNode
}): React.ReactElement | null {
  const theme = useTheme()
  if (!animated) return shown ? <>{children}</> : null
  const gap = theme.rem(CHOICE_GAP_REM)
  return (
    <Reveal
      gentle
      shown={shown}
      gapBefore={side === 'below' ? gap : 0}
      gapAfter={side === 'above' ? gap : 0}
      style={{ gap }}
      layout={layout}
    >
      {children}
    </Reveal>
  )
}

export function GroupPictureChooser({
  client,
  name,
  group,
  person,
  fitInitials = false,
  allowCatalog = false,
  animated = false,
  value,
  onChange,
  onError,
  pickPhoto = pickAccountPhoto
}: {
  client: TeamStationClient
  name: string
  fitInitials?: boolean
  allowCatalog?: boolean
  /**
   * The photo, the initials and an error grow in and collapse out, and the
   * sports pictures fade in as they are read.
   */
  animated?: boolean
  value?: GroupPicture
  onChange: (picture: GroupPicture) => void
  /** Hears the error on show as it changes, empty once it goes. */
  onError?: (error: string) => void
  pickPhoto?: typeof pickAccountPhoto
} & PictureOwner): React.ReactElement {
  const styles = getStyles(useTheme())
  const letters =
    person != null
      ? personInitialsOf(name)
      : groupTile({ ...group, name }).initials
  const [entries, setEntries] = useState<AvailablePicture[]>([])
  const [error, setErrorOnly] = useState('')
  const heard = useRef(onError)
  heard.current = onError
  const setError = useCallback((next: string): void => {
    setErrorOnly(next)
    heard.current?.(next)
  }, [])
  /** The photos picked: each new one fades over the one before. */
  const [picks, setPicks] = useState(0)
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
  }, [client, allowCatalog, setError])
  useEffect(() => {
    load().catch(() => undefined)
  }, [load])
  const upload = async (): Promise<void> => {
    try {
      const image = await pickPhoto()
      if (image != null) {
        onChange({ image })
        setPicks(count => count + 1)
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
  const usesInitials =
    value != null && value.catalogId == null && value.image == null
  const moved = useMovedTransition(
    `${error} ${value?.image != null} ${usesInitials}`
  )
  const photo = value?.image != null && (
    <Image
      accessibilityLabel="Your selected photo"
      source={{
        uri: `data:${value.image.contentType};base64,${value.image.base64}`
      }}
      style={styles.preview}
    />
  )
  const pictures = (
    <PhotoGrid
      entries={entries}
      selectedId={value?.catalogId}
      eased={animated}
      onSelect={catalogId => {
        onChange({ catalogId })
      }}
      onUpload={() => {
        upload().catch(() => undefined)
      }}
    />
  )
  const actions = (
    <>
      {allowCatalog ? (
        animated ? (
          <EasedSwap id={entries.length === 0 ? 'none' : 'pictures'}>
            {pictures}
          </EasedSwap>
        ) : (
          pictures
        )
      ) : (
        <Button
          label="Add Photo"
          kind="secondary"
          onPress={() => {
            upload().catch(() => undefined)
          }}
        />
      )}
      <Button
        label="Use initials"
        kind="secondary"
        onPress={() => {
          onChange({ initials: true })
        }}
      />
    </>
  )
  return (
    <View style={styles.choice}>
      <Part animated={animated} shown={error !== ''} side="above">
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
      </Part>
      <Part
        animated={animated}
        shown={value?.image != null}
        side="above"
        layout={moved}
      >
        {animated ? (
          <InPlaceFade id={String(picks)}>{photo}</InPlaceFade>
        ) : (
          photo
        )}
        <Text style={styles.hint}>Your photo is selected.</Text>
      </Part>
      {animated ? (
        <Animated.View layout={moved} style={styles.choice}>
          {actions}
        </Animated.View>
      ) : (
        actions
      )}
      <Part
        animated={animated}
        shown={usesInitials}
        side="below"
        layout={moved}
      >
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
      </Part>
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
