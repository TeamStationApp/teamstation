import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import type { GroupRef } from '../../common/groupCreation'
import type { SeasonDetail } from '../../common/seasons'
import {
  Button,
  ListCard,
  ListRow,
  Screen,
  SectionHeader,
  TextField
} from '../components'
import { DangerText } from '../components/DangerText'
import { DateRangeRow } from '../components/DateRangeRow'
import { useGameRuleMotion } from '../components/settings/gameRuleMotion'
import { useConfirmedAction } from '../components/useConfirmedAction'
import { useTitleHandoff } from '../components/useTitleHandoff'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { useNoticedRead } from '../hooks/useNoticedRead'
import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { DivisionPairsCard } from './DivisionPairsCard'
import { gameRulesRowLabel } from './gameRulesDraft'
import {
  type GameRulesSeed,
  gameRulesSeedOf,
  handedRead
} from './GameRulesScreen'
import { gameRulesReadOptions } from './gameRulesWrites'

export interface SeasonSettingsScreenProps {
  client: TeamStationClient
  seasonId: string
  /** After the season is deleted: its league. */
  onDeleted: (league: GroupRef) => void
  /**
   * The Game Rules row: opens the season's rules from what this screen
   * holds, or, while it reads again (what it holds may predate a save on
   * Game Rules), from that read, so Game Rules reads nothing of its own.
   * After a failed read it hands nothing (`undefined`): Game Rules reads
   * itself.
   */
  onOpenGameRules?: (
    seasonId: string,
    seed: GameRulesSeed | Promise<GameRulesSeed> | undefined
  ) => void
}

/**
 * A season's name, its dates, and Delete season, which only an empty season
 * offers; to anyone but the league's admins, only that they cannot change
 * them. It reads when first shown and each time it is shown again.
 */
export function SeasonSettingsScreen({
  client,
  seasonId,
  onDeleted,
  onOpenGameRules
}: SeasonSettingsScreenProps): React.ReactElement {
  const styles = getStyles(useTheme())
  const motion = useGameRuleMotion()
  const handoff = useTitleHandoff('Season Settings')
  const [season, setSeason] = useState<SeasonDetail | undefined>()
  const [name, setName] = useState('')
  /** The name the last read gave, so a name being typed is kept. */
  const lastName = useRef<string | undefined>(undefined)
  /**
   * Why the season could not be read: in the form's place when it was never
   * read or is gone (deleted elsewhere, or out of reach), and below the
   * form, which it keeps, when a read again failed for a while.
   */
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const working = useRef(false)
  /**
   * The read under way, which Game Rules opened meanwhile takes; cleared
   * once it answers or fails, and when the screen goes, so a settled read is
   * never handed on and a write answering later starts no read.
   */
  const pending = useRef<Promise<SeasonDetail> | undefined>(undefined)
  /** `season` is what the latest read answered, not one before a failure. */
  const fresh = useRef(false)
  useEffect(
    () => () => {
      pending.current = undefined
    },
    []
  )
  /** Delete season asks first, as every delete does. */
  const confirm = useConfirmedAction(client, seasonId)
  const begin = useLatestRequest()
  const load = useCallback(async (): Promise<void> => {
    const current = begin()
    // Once this phone stored a Game Rules write, its copy predates it.
    const reading = client.season(seasonId, gameRulesReadOptions(client))
    pending.current = reading
    try {
      const read = await reading
      if (!current()) return
      pending.current = undefined
      fresh.current = true
      setSeason(read)
      // A name being edited is kept: only one left as it was follows the read.
      const previous = lastName.current
      setName(typed =>
        previous == null || typed === previous ? read.name : typed
      )
      lastName.current = read.name
      setLoadError('')
      setError('')
    } catch (caught) {
      if (!current()) return
      pending.current = undefined
      fresh.current = false
      // Deleted elsewhere, or no longer this admin's: nothing to act on.
      if (
        caught instanceof HttpError &&
        (caught.code === 'notFound' || caught.code === 'forbidden')
      ) {
        setSeason(undefined)
        lastName.current = undefined
      }
      setLoadError(
        caught instanceof Error ? caught.message : 'The season could not load.'
      )
    }
  }, [begin, client, seasonId])
  useNoticedRead(load)
  const run = async (change: () => Promise<void>): Promise<void> => {
    if (working.current) return
    working.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await change()
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'That was not saved. Retry.'
      )
    } finally {
      working.current = false
      setBusy(false)
    }
  }
  const empty = season?.divisions.length === 0
  /**
   * A write's answer takes only what it wrote, so the other form's answer
   * cannot bring back what this one replaced. A read already under way is
   * replaced by a fresh one, begun after the write: the older read cannot
   * bring back what was written, and the rest it was bringing (dates, Game
   * Rules, divisions) still arrives.
   */
  const written = useCallback((): void => {
    if (pending.current != null) load().catch(() => undefined)
  }, [load])
  const pairsSaved = useCallback(
    (saved: SeasonDetail): void => {
      written()
      setSeason(current =>
        current == null
          ? saved
          : { ...current, divisionPairs: saved.divisionPairs }
      )
    },
    [written]
  )
  const rules =
    season?.resolvedGameRules == null ? null : (
      <View style={styles.section}>
        <SectionHeader title={lstrings.game_rules_rules_section} />
        <ListCard>
          <ListRow
            title={lstrings.game_rules_title}
            subtitle={gameRulesRowLabel(season.resolvedGameRules, 'season')}
            subtitleNumberOfLines={0}
            disabled={busy}
            onPress={() => {
              const read = pending.current
              onOpenGameRules?.(
                seasonId,
                read != null
                  ? handedRead(read)
                  : fresh.current
                    ? gameRulesSeedOf(season)
                    : undefined
              )
            }}
          />
        </ListCard>
      </View>
    )
  const alert = loadError === '' || season != null ? error : loadError
  const retry = (
    <Button
      label="Retry season"
      kind="secondary"
      onPress={() => {
        load().catch(() => undefined)
      }}
    />
  )
  return (
    <Screen onScroll={handoff.handleScroll}>
      <View style={styles.page}>
        <View ref={handoff.ref} collapsable={false}>
          <Text style={styles.title} accessibilityRole="header">
            Season Settings
          </Text>
        </View>
        {alert !== '' && (
          <Text accessibilityRole="alert" style={styles.error}>
            {alert}
          </Text>
        )}
        {season == null && loadError !== '' ? (
          // Never read, or gone (deleted, or out of reach): nothing here
          // to act on.
          retry
        ) : season == null ? (
          <Text style={styles.hint}>Loading…</Text>
        ) : !season.canManage ? (
          <>
            {rules}
            <Text style={styles.hint}>
              Only a current administrator can change these settings.
            </Text>
          </>
        ) : (
          <>
            <View style={styles.section}>
              <SectionHeader title="Season Details" />
              <ListCard>
                <View style={styles.nameForm}>
                  <TextField
                    label="Season name"
                    value={name}
                    onChangeText={setName}
                    disabled={busy}
                  />
                  <Button
                    label="Save name"
                    style={{ alignSelf: 'flex-start' }}
                    disabled={
                      busy || name.trim() === '' || name.trim() === season.name
                    }
                    onPress={() => {
                      run(async () => {
                        const saved = await client.updateSeason(seasonId, {
                          name
                        })
                        written()
                        setSeason(current =>
                          current == null
                            ? saved
                            : { ...current, name: saved.name }
                        )
                        setName(saved.name)
                        lastName.current = saved.name
                        setNotice('Name saved')
                      }).catch(() => undefined)
                    }}
                  />
                  {notice !== '' && (
                    <Text accessibilityLiveRegion="polite" style={styles.hint}>
                      {notice}
                    </Text>
                  )}
                </View>
                <DateRangeRow
                  title="Time frame"
                  seasons
                  startsOn={season.startsOn}
                  endsOn={season.endsOn}
                  emptyText="Not set"
                  busy={busy}
                  onChoose={range => {
                    run(async () => {
                      setSeason(await client.updateSeason(seasonId, range))
                      setNotice('Dates saved')
                    }).catch(() => undefined)
                  }}
                />
              </ListCard>
              <Text style={styles.hint}>
                Its divisions take these dates, unless one overrides them.
                Editing them does not move scheduled games.
              </Text>
            </View>
            {rules}
            <DivisionPairsCard
              client={client}
              seasonId={seasonId}
              divisions={season.divisions}
              divisionPairs={season.divisionPairs}
              onSaved={pairsSaved}
            />
            {/* Moves with Games between divisions as its notices come and go. */}
            <Animated.View layout={motion.layout} style={styles.section}>
              <DangerText
                label="Delete season"
                disabled={busy || confirm.busy || !empty}
                onPress={() => {
                  setError('')
                  setNotice('')
                  confirm.open({
                    title: `Delete ${season.name}?`,
                    detail:
                      'Its name and dates go with it. This cannot be undone.',
                    label: 'Delete',
                    run: async current => {
                      await client.deleteSeason(seasonId)
                      if (current())
                        onDeleted({ kind: 'league', id: season.league.id })
                    }
                  })
                }}
              />
              {!empty && (
                <Text style={styles.hint}>
                  Move or remove its divisions first
                </Text>
              )}
            </Animated.View>
          </>
        )}
        {season != null && loadError !== '' && (
          // A read again failed: the form, and the pairs being edited in
          // it, stay; the error and Retry come in below it, moving nothing.
          <Animated.View
            entering={motion.entering}
            exiting={motion.exiting}
            style={styles.section}
          >
            <Text accessibilityRole="alert" style={styles.error}>
              {loadError}
            </Text>
            {retry}
          </Animated.View>
        )}
      </View>
      {confirm.sheet}
    </Screen>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(1.25) },
  section: { gap: theme.rem(0.75) },
  nameForm: { gap: theme.rem(0.75), padding: theme.rem(1) },
  title: {
    fontSize: theme.rem(1.5),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  hint: {
    padding: theme.rem(0.5),
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  error: { fontSize: theme.rem(0.875), color: theme.dangerColor }
}))
