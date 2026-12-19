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
import { Expanding } from '../components/Expanding'
import { InPlaceFade } from '../components/InPlaceFade'
import { useMovedTransition } from '../components/presenceMotion'
import { Reveal } from '../components/Reveal'
import { RowError } from '../components/RowError'
import { useGameRuleMotion } from '../components/settings/gameRuleMotion'
import { useConfirmedAction } from '../components/useConfirmedAction'
import { useFadeThrough } from '../components/useFadeThrough'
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

/** The gaps, in rem, that a line which comes and goes opens with it. */
const PAGE_GAP = 1.25
const FORM_GAP = 0.75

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
  const theme = useTheme()
  const styles = getStyles(theme)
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
  /** Why the dates were refused, said under their row. */
  const [frameError, setFrameError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const working = useRef(false)
  /** Delete season asks first, as every delete does. */
  const confirm = useConfirmedAction(client, seasonId, { keepDrawn: true })
  const begin = useLatestRequest()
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
      setFrameError('')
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
  const run = async (
    change: () => Promise<void>,
    refused: (message: string) => void = setError
  ): Promise<void> => {
    if (working.current) return
    working.current = true
    setBusy(true)
    setError('')
    setFrameError('')
    setNotice('')
    try {
      await change()
    } catch (caught) {
      refused(
        caught instanceof Error ? caught.message : 'That was not saved. Retry.'
      )
    } finally {
      working.current = false
      setBusy(false)
    }
  }
  const empty = season?.divisions.length === 0
  const state =
    season == null && loadError !== ''
      ? 'failed'
      : season == null
        ? 'loading'
        : season.canManage
          ? 'settings'
          : 'refused'
  // The row takes new dates, which may be of more lines, while faded out.
  const { style: frameSeen, through } = useFadeThrough()
  const frame = JSON.stringify([season?.startsOn, season?.endsOn])
  const lastFrame = useRef(frame)
  useEffect(() => {
    lastFrame.current = frame
  }, [frame])
  // With Reduce Motion, what a line moves cross-fades to its new place. The
  // lines are `Reveal`s, which then move it once: a height that eased would
  // start that fade over on every frame. The row's new dates have their own.
  // Games Between Divisions' lines move Delete too: the card counts them.
  const [pairsMoves, setPairsMoves] = useState(0)
  const pairsMove = useCallback((): void => {
    setPairsMoves(count => count + 1)
  }, [])
  const rulesMoved = useMovedTransition(JSON.stringify([notice, frameError]))
  const deleteMoved = useMovedTransition(
    JSON.stringify([notice, frameError, pairsMoves])
  )
  const frameMoved = useMovedTransition(notice)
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
      <Animated.View layout={rulesMoved} style={styles.section}>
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
      </Animated.View>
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
        <Expanding
          testID="season-settings-error"
          open={alert !== ''}
          gap={theme.rem(PAGE_GAP)}
        >
          <Text accessibilityRole="alert" style={styles.error}>
            {alert}
          </Text>
        </Expanding>
        <InPlaceFade id={state}>
          {state === 'failed' ? (
            // Never read, or gone (deleted, or out of reach): nothing here
            // to act on.
            retry
          ) : season == null ? (
            <Text style={styles.hint}>Loading…</Text>
          ) : !season.canManage ? (
            <View style={styles.page}>
              {rules}
              <Text style={styles.hint}>
                Only a current administrator can change these settings.
              </Text>
            </View>
          ) : (
            <View style={styles.page}>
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
                        busy ||
                        name.trim() === '' ||
                        name.trim() === season.name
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
                    <Reveal
                      testID="season-settings-notice"
                      shown={notice !== ''}
                      gapBefore={theme.rem(FORM_GAP)}
                    >
                      <Text
                        accessibilityLiveRegion="polite"
                        style={styles.hint}
                      >
                        {notice}
                      </Text>
                    </Reveal>
                  </View>
                  {/* A phone fades a move only of what moves in its own parent. */}
                  <Animated.View
                    layout={
                      lastFrame.current === frame ? frameMoved : undefined
                    }
                  >
                    <Animated.View style={frameSeen}>
                      <DateRangeRow
                        title="Time frame"
                        seasons
                        animated
                        startsOn={season.startsOn}
                        endsOn={season.endsOn}
                        emptyText="Not set"
                        busy={busy}
                        notes={[lstrings.season_dates_note]}
                        onChoose={range => {
                          run(async () => {
                            const saved = await client.updateSeason(
                              seasonId,
                              range
                            )
                            through(true, () => {
                              setSeason(saved)
                              setNotice('Dates saved')
                            })
                          }, setFrameError).catch(() => undefined)
                        }}
                      />
                      <RowError message={frameError} />
                    </Animated.View>
                  </Animated.View>
                </ListCard>
              </View>
              {rules}
              <Animated.View layout={rulesMoved}>
                <DivisionPairsCard
                  client={client}
                  seasonId={seasonId}
                  divisions={season.divisions}
                  divisionPairs={season.divisionPairs}
                  onSaved={pairsSaved}
                  onMoves={pairsMove}
                />
              </Animated.View>
              <Animated.View layout={deleteMoved} style={styles.section}>
                <DangerText
                  label="Delete season"
                  disabled={busy || confirm.busy || !empty}
                  onPress={() => {
                    setError('')
                    setFrameError('')
                    setNotice('')
                    confirm.open({
                      title: `Delete ${season.name}?`,
                      detail:
                        'Its name, its dates and the players added to it go with it. This cannot be undone.',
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
            </View>
          )}
        </InPlaceFade>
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
  page: { gap: theme.rem(PAGE_GAP) },
  section: { gap: theme.rem(0.75) },
  nameForm: { gap: theme.rem(FORM_GAP), padding: theme.rem(1) },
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
