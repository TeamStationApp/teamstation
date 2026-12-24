import React, { useEffect, useId, useRef, useState } from 'react'
import { Platform, Text, View } from 'react-native'

import {
  readEverySeason,
  type SeasonReader,
  type SeasonSummary
} from '../../common/seasons'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import { Button } from '../components/Button'
import { ChoicePage } from '../components/ChoiceScene'
import { InPlaceFade } from '../components/InPlaceFade'
import { ListCard } from '../components/ListCard'
import { ListRow } from '../components/ListRow'
import { PickerScene } from '../components/PickerScene'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

export interface SeasonPickerProps {
  client: SeasonReader
  leagueId: string
  /** Kept drawn while hidden, so it leaves along the path it came by. */
  visible: boolean
  title: string
  /** Said when there is no season to choose. */
  empty: string
  /** The league's seasons, when its host holds every one; read otherwise. */
  seasons?: readonly SeasonSummary[]
  /** The season it is opened from, which is not a choice. */
  exceptId?: string
  /** A season's second line; its dates (`seasonDates`) when none is given. */
  detailOf?: (season: SeasonSummary) => string
  /** Offers No season, after the rest, with this second line. */
  noSeason?: string
  /** The season chosen, or none for No season. */
  onChoose: (season?: SeasonSummary) => void
  /** The seasons were read and the league has none, in place of `empty`. */
  onNone?: () => void
  onClose: () => void
}

/**
 * A season's dates as a list names them, or none where they say no more than
 * its name does: Fall 2026, which is Fall 2026.
 */
export function seasonDates(
  season: Pick<SeasonSummary, 'name' | 'startsOn' | 'endsOn'>
): string | undefined {
  const dates = seasonPeriodLabel(season.startsOn, season.endsOn)
  return dates.toLowerCase() === season.name.trim().toLowerCase()
    ? undefined
    : dates
}

/**
 * Chooses one of a league's seasons, newest-ending first. Always a scene of
 * its own, never a sheet: a league adds seasons year after year with no
 * limit, and how many it has is not known until they are read, after this is
 * up. Seasons are read each time it opens; a read that fails says so here.
 */
export function SeasonPicker(props: SeasonPickerProps): React.ReactElement {
  const { title, ...rest } = props
  const { visible, onClose } = rest
  // Each opening starts afresh, even while the last is still on its way out.
  const [opened, setOpened] = useState({ visible, times: 0, up: false })
  if (opened.visible !== visible)
    setOpened({ visible, times: opened.times + (visible ? 1 : 0), up: false })
  // iOS ignores a modal's dismissal while it is still coming up, which would
  // leave it there: what closes this by itself waits until it is up.
  const ios = Platform.OS === 'ios'
  return (
    <PickerScene
      visible={visible}
      title={title}
      testID="season-picker"
      onClose={onClose}
      onShow={
        ios
          ? () => {
              setOpened(held => ({ ...held, up: held.visible }))
            }
          : undefined
      }
    >
      <Seasons key={opened.times} {...rest} closable={!ios || opened.up} />
    </PickerScene>
  )
}

/**
 * A league's seasons on a full page of their own, to be a dialog's `cover`:
 * iOS drops a scene presented while a dialog is up. They are read as it is
 * first drawn, so its host draws it only while it is open.
 */
export function SeasonChoicePage(props: {
  client: SeasonReader
  leagueId: string
  title: string
  empty: string
  onChoose: (season: SeasonSummary) => void
  onClose: () => void
}): React.ReactElement {
  const { client, leagueId, title, empty, onChoose, onClose } = props
  return (
    <ChoicePage title={title} testID="season-choices" onClose={onClose}>
      <View testID="season-choices">
        <Seasons
          visible
          closable
          client={client}
          leagueId={leagueId}
          empty={empty}
          onClose={onClose}
          onChoose={season => {
            if (season != null) onChoose(season)
          }}
        />
      </View>
    </ChoicePage>
  )
}

/** What the scene holds: drawn, and so read, only while the scene is. */
function Seasons(
  props: Omit<SeasonPickerProps, 'title'> & {
    /** Whether `onNone` may close the scene yet. */
    closable: boolean
  }
): React.ReactElement {
  const { client, leagueId, visible, exceptId, noSeason, onNone, closable } =
    props
  const styles = getStyles(useTheme())
  const [read, setRead] = useState<readonly SeasonSummary[]>()
  const [failed, setFailed] = useState(false)
  /** The league has none, which `onNone` is to be told. */
  const [hasNone, setHasNone] = useState(false)
  const none = useRef(onNone)
  useEffect(() => {
    none.current = onNone
  })
  const every = props.seasons ?? read
  const reading = visible && every == null && !failed && !hasNone
  useEffect(() => {
    if (!reading) return
    // Closed, or gone, before the answer: the answer does nothing.
    let current = true
    readEverySeason(client, leagueId).then(
      seasons => {
        if (!current) return
        if (seasons.length === 0 && none.current != null) setHasNone(true)
        else setRead(seasons)
      },
      () => {
        if (current) setFailed(true)
      }
    )
    return () => {
      current = false
    }
  }, [client, leagueId, reading])
  const tellNone = hasNone && closable && visible
  useEffect(() => {
    if (tellNone) none.current?.()
  }, [tellNone])

  const choose = (season?: SeasonSummary): void => {
    props.onClose()
    props.onChoose(season)
  }
  const seasons = every?.filter(season => season.id !== exceptId)
  const state =
    seasons == null
      ? failed
        ? 'failed'
        : 'loading'
      : seasons.length === 0 && noSeason == null
        ? 'empty'
        : 'seasons'
  return (
    <InPlaceFade id={state}>
      {state === 'loading' && <Text style={styles.hint}>Loading seasons…</Text>}
      {state === 'empty' && <Text style={styles.hint}>{props.empty}</Text>}
      {state === 'failed' && (
        <View style={styles.failed}>
          <Text accessibilityRole="alert" style={styles.error}>
            The seasons could not load.
          </Text>
          <Button
            label="Retry"
            kind="secondary"
            onPress={() => {
              setFailed(false)
            }}
          />
        </View>
      )}
      {state === 'seasons' && (
        <ListCard>
          {seasons?.map(season => (
            <ChoiceRow
              key={season.id}
              label={season.name}
              detail={
                props.detailOf == null
                  ? seasonDates(season)
                  : props.detailOf(season)
              }
              onPress={() => {
                choose(season)
              }}
            />
          ))}
          {noSeason != null && (
            <ChoiceRow
              key="no-season"
              label="No season"
              detail={noSeason}
              onPress={() => {
                choose()
              }}
            />
          )}
        </ListCard>
      )}
    </InPlaceFade>
  )
}

/**
 * One choice, named by its label alone; a screen reader says its second line,
 * when it has one, too, as a hint on a phone and, on the web, tied on by its id.
 */
function ChoiceRow(props: {
  label: string
  detail?: string
  onPress: () => void
}): React.ReactElement {
  const { label, detail, onPress } = props
  const detailId = useId()
  return (
    <ListRow
      title={label}
      accessibilityLabel={label}
      accessibilityHint={detail}
      describedBy={detail == null ? undefined : detailId}
      subtitle={detail}
      subtitleID={detailId}
      // Whose dates a division takes is read whole, however long the names.
      subtitleNumberOfLines={0}
      onPress={onPress}
    />
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  failed: { gap: theme.rem(0.75) },
  hint: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    lineHeight: theme.rem(1.35),
    color: theme.secondaryTextColor
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.dangerColor
  }
}))
