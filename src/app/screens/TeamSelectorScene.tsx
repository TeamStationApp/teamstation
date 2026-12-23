import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ScrollView, Text, useWindowDimensions, View } from 'react-native'
import Animated, { type BaseAnimationBuilder } from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import { localityLabel } from '../../common/locality'
import { OPEN_SIDE_NAME } from '../../common/openSides'
import type { PublicGroup, SearchRow } from '../../common/publicGroups'
import { Button } from '../components'
import { Fading, FadingReveal } from '../components/FadingText'
import { useKeyboardControllerHeld } from '../components/keyboardControllerOwner'
import { ListRow, useRowsOnScreen } from '../components/ListRow'
import { Modal } from '../components/Modal'
import { useMovedTransition } from '../components/presenceMotion'
import {
  Reveal,
  Settling,
  SettlingView,
  useLeaving
} from '../components/Reveal'
import { SEARCH_FIELD_HEIGHT, SearchField } from '../components/SearchField'
import { useMotionPreference } from '../components/useMotionPreference'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { useInsets } from '../platform/safeArea'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { type SideChoice, TBD } from './gameDraft'
import { PlaceholderTeamForm } from './PlaceholderTeamForm'
import { dismissKeyboard } from './SearchDock'
import {
  SEARCH_FIELD_GAP,
  SearchFieldClearance,
  SearchFieldDock,
  searchFieldOnTop
} from './SearchFieldDock'

/** How long typing pauses before the search is asked. */
const SEARCH_PAUSE_MS = 500
/** The widest the scene's column is drawn, in rem. */
const COLUMN_REM = 36

const rowKey = (row: SearchRow): string => row.id

export interface TeamSelectorAnchor {
  teamId?: string
  seasonId?: string
}

/** The seasons and leagues a row names, else where it plays. */
export function teamRowContext(row: SearchRow): string {
  const names = [...new Set([...(row.seasonNames ?? []), ...row.parentNames])]
  const parts =
    names.length > 0
      ? names
      : row.locality == null
        ? []
        : [localityLabel(row.locality)]
  if (row.external) parts.push('Placeholder')
  return parts.join(' · ')
}

/**
 * One team of the list. Memoized: a key typed in the search draws none of the
 * rows on show again.
 */
const TeamResult = React.memo(function TeamResult({
  row,
  shown,
  appear,
  unseen,
  first,
  selected,
  disabled,
  layout,
  onChoose,
  onGone
}: {
  row: SearchRow
  shown: boolean
  appear: boolean
  /** Too far down to be seen as it goes, which it then does at once. */
  unseen: boolean
  /** The first row on show, which has no divider. */
  first: boolean
  selected: boolean
  disabled: boolean
  layout: BaseAnimationBuilder | undefined
  onChoose: (row: SearchRow) => void
  onGone: (key: string) => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const context = teamRowContext(row)
  return (
    <Reveal
      shown={shown}
      appear={appear}
      leavesAtOnce={unseen}
      layout={layout}
      onGone={() => {
        onGone(rowKey(row))
      }}
    >
      <ListRow
        testID={`team-result-${row.id}`}
        accessibilityLabel={`Choose ${row.name}`}
        selected={selected}
        disabled={disabled}
        group={{
          kind: 'team',
          id: row.id,
          name: row.name,
          uri: row.imageUrl
        }}
        title={row.name}
        subtitle={context === '' ? undefined : context}
        subtitleNumberOfLines={2}
        detailTestID={`team-staff-${row.id}`}
        detail={
          row.staffNames == null || row.staffNames.length === 0
            ? undefined
            : row.staffNames.join(', ')
        }
        onPress={() => {
          onChoose(row)
        }}
      />
      {/* Laid over the row's edge, so another row becoming the first moves
          nothing. */}
      <Fading
        testID={`team-divider-${row.id}`}
        id={first ? null : 'divider'}
        style={styles.divider}
      />
    </Reveal>
  )
})

/**
 * Choose a team for one side of a game, in a scene of its own that slides up
 * over the game: TBD first where the side may be left open, suggestions
 * before a search, any team after one, and a placeholder last. The search is
 * Search's own field: under the title in a browser, docked at the bottom on a
 * phone or tablet. Closing it changes nothing; hidden, it loads nothing and
 * chooses nothing while it slides back down.
 */
export function TeamSelectorScene({
  client,
  title,
  anchor,
  excludeIds,
  currentId,
  currentIsTbd = false,
  custodians,
  custodianNote,
  allowTbd = false,
  visible = true,
  onDismiss,
  onChoose,
  onClose
}: {
  client: TeamStationClient
  title: string
  anchor: TeamSelectorAnchor
  excludeIds: string[]
  /** The team this side holds now, marked where it is listed. */
  currentId?: string
  /** The side is TBD now: its row is the one marked. */
  currentIsTbd?: boolean
  /** Who may keep a new placeholder, best first; empty when nobody may. */
  custodians: PublicGroup[]
  /** Said in place of the placeholder row's detail while it cannot be used. */
  custodianNote?: string
  /** The side may be left TBD, its team chosen later. */
  allowTbd?: boolean
  /** Whether it is up; off, it leaves the way it came (`useKeptModal`). */
  visible?: boolean
  onDismiss?: () => void
  onChoose: (choice: SideChoice) => void
  onClose: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const insets = useInsets()
  const window = useWindowDimensions()
  const reduced = useMotionPreference(true)
  // On Android the keyboard controller must be on before the modal shows,
  // or the dock cannot ride the keyboard there.
  const held = useKeyboardControllerHeld()
  const [query, setQuery] = useState('')
  const [dockHeight, setDockHeight] = useState(SEARCH_FIELD_HEIGHT)
  // The teams last answered, and the search they answer: they stay on show
  // until another answers.
  const [answer, setAnswer] = useState<{ query: string; rows: SearchRow[] }>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [placing, setPlacing] = useState(false)
  const [choosing, setChoosing] = useState(false)
  // A team that answers after the scene has closed was not chosen.
  const open = useRef(visible)
  open.current = visible
  useEffect(
    () => () => {
      open.current = false
    },
    []
  )
  const asked = useDebouncedValue(query.trim(), SEARCH_PAUSE_MS)
  const { teamId, seasonId } = anchor
  const suggesting = teamId != null || seasonId != null
  useEffect(() => {
    if (!visible) return
    let active = true
    setError('')
    if (asked === '' && !suggesting) {
      setAnswer({ query: asked, rows: [] })
      return
    }
    const load =
      asked === ''
        ? client.relatedTeams({
            ...(teamId == null ? {} : { teamId }),
            ...(seasonId == null ? {} : { seasonId })
          })
        : client.discoverGroups('team', asked)
    load.then(
      rows => {
        if (active) setAnswer({ query: asked, rows })
      },
      () => {
        if (active) setError('Teams could not load. Try searching again.')
      }
    )
    return () => {
      active = false
    }
  }, [client, visible, asked, suggesting, teamId, seasonId, retry])
  const shown = useMemo(
    () => [
      ...new Map(
        (answer?.rows ?? [])
          .filter(row => row.kind === 'team' && !excludeIds.includes(row.id))
          .map(row => [row.id, row])
      ).values()
    ],
    [answer, excludeIds]
  )
  const rows = useLeaving(shown, rowKey, useRowsOnScreen())
  const handleGone = rows.gone
  const listed = shown.length > 0
  const choose = async (row: SearchRow): Promise<void> => {
    if (choosing || !open.current) return
    setChoosing(true)
    setError('')
    try {
      const detail = await client.group({ kind: 'team', id: row.id })
      if (open.current)
        onChoose({
          group: detail.group,
          canManage: detail.canManage || detail.canManagePeople === true,
          custodian: detail.custodian
        })
    } catch (caught) {
      if (open.current)
        setError(
          caught instanceof Error ? caught.message : 'That team could not load.'
        )
    } finally {
      if (open.current) setChoosing(false)
    }
  }
  const chooseNow = useRef(choose)
  chooseNow.current = choose
  const chooseRow = useCallback((row: SearchRow): void => {
    chooseNow.current(row).catch(() => undefined)
  }, [])
  const use = (choice: SideChoice): void => {
    if (open.current) onChoose(choice)
  }
  const custodian = custodians[0]
  const answered = answer?.query ?? asked
  const suggested = suggesting && answered === ''
  const loading = answer == null && error === ''
  const unmatched = answer != null && answered !== '' && !listed
  const moved = useMovedTransition(
    `${suggested} ${error} ${loading} ${unmatched} ${shown.map(rowKey).join(' ')}`
  )
  const arrangement = useMemo(
    () => JSON.stringify([answer, error]),
    [answer, error]
  )
  const firstRow = rows.entries.find(entry => entry.shown)?.key
  const gap = theme.rem(0.75)
  const top = searchFieldOnTop()
  const field = (
    <SearchField
      testID="team-selector-search"
      placeholder="Search all teams"
      value={query}
      onChangeText={setQuery}
      autoCapitalize="words"
    />
  )
  // The dock is as wide as the app's content, the scene's column narrower:
  // the field lines up with the rows.
  const dockSide =
    theme.rem(1) +
    Math.max(
      0,
      (Math.min(window.width, theme.rem(theme.maxContentWidthRem)) -
        theme.rem(COLUMN_REM)) /
        2
    )
  const list = (
    <Settling arrangement={arrangement}>
      {top && <View style={styles.topField}>{field}</View>}
      <ScrollView
        style={styles.body}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        {...(top
          ? {}
          : {
              onScrollBeginDrag: dismissKeyboard,
              automaticallyAdjustKeyboardInsets: true
            })}
      >
        {allowTbd && (
          <ListRow
            testID="team-tbd"
            title={OPEN_SIDE_NAME}
            subtitle="Choose the team later"
            emblemIcon="groups"
            selected={currentIsTbd}
            disabled={choosing}
            onPress={() => {
              use(TBD)
            }}
          />
        )}
        <Reveal testID="team-suggested" shown={suggested} gapBefore={gap}>
          <Text style={styles.section}>Suggested</Text>
        </Reveal>
        <FadingReveal
          testID="team-error"
          id={error}
          shown={error !== ''}
          gapBefore={gap}
        >
          <SettlingView style={styles.lines}>
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
            <Button
              label="Retry"
              kind="secondary"
              onPress={() => {
                setRetry(value => value + 1)
              }}
            />
          </SettlingView>
        </FadingReveal>
        <Reveal testID="team-loading" shown={loading} gapBefore={gap}>
          <Text style={styles.hint}>Loading teams…</Text>
        </Reveal>
        <FadingReveal
          testID="team-unmatched"
          id={answered}
          shown={unmatched}
          gapBefore={gap}
        >
          <Text style={styles.hint}>No teams match “{answered}”.</Text>
        </FadingReveal>
        <Reveal testID="team-results" shown={listed} gapBefore={gap}>
          <SettlingView>
            {rows.entries.map(
              ({ key, item: row, shown: kept, joined, unseen }) => (
                <TeamResult
                  key={key}
                  row={row}
                  shown={kept}
                  appear={joined}
                  unseen={unseen}
                  first={key === firstRow}
                  selected={row.id === currentId}
                  disabled={choosing}
                  layout={moved}
                  onChoose={chooseRow}
                  onGone={handleGone}
                />
              )
            )}
          </SettlingView>
        </Reveal>
        <Animated.View layout={moved}>
          <SettlingView>
            <ListRow
              testID="team-create-placeholder"
              title="Create Placeholder Team"
              subtitle={
                custodianNote ??
                (custodian == null
                  ? 'You need to manage a team or season to create a placeholder.'
                  : 'A team that is not on TeamStation yet')
              }
              subtitleNumberOfLines={2}
              emblemIcon="groups"
              fadesText
              onPress={
                custodian == null || custodianNote != null
                  ? undefined
                  : () => {
                      // The search's keyboard goes with its own animation,
                      // rather than standing over a form that has not asked
                      // for it.
                      dismissKeyboard()
                      setPlacing(true)
                    }
              }
            />
          </SettlingView>
        </Animated.View>
        {!top && (
          <SearchFieldClearance dockHeight={dockHeight} under={insets.bottom} />
        )}
      </ScrollView>
      {!top && (
        <SearchFieldDock
          active={visible}
          bottom={insets.bottom + SEARCH_FIELD_GAP}
          side={{ left: dockSide, right: dockSide }}
          field={field}
          onHeight={setDockHeight}
        />
      )}
    </Settling>
  )
  const form = placing && custodian != null
  if (!held) return <></>
  return (
    <Modal
      visible={visible}
      animationType={reduced ? 'fade' : 'slide'}
      presentationStyle="fullScreen"
      onDismiss={onDismiss}
      onRequestClose={onClose}
    >
      <View
        style={[
          styles.scene,
          {
            paddingTop: insets.top,
            // The list runs under the dock to the screen's foot.
            paddingBottom: top ? insets.bottom : 0
          }
        ]}
        testID="team-selector"
      >
        <View style={styles.header}>
          <Text style={styles.title} accessibilityRole="header">
            {title}
          </Text>
          <Button
            label="Cancel"
            accessibilityLabel="Cancel team selector"
            kind="text"
            textColor={theme.dangerColor}
            style={styles.cancel}
            onPress={onClose}
          />
        </View>
        <Fading
          testID={form ? 'team-selector-form' : 'team-selector-list'}
          id={form ? 'form' : 'list'}
          style={styles.body}
        >
          {form ? (
            <ScrollView
              style={styles.body}
              contentContainerStyle={styles.content}
              keyboardShouldPersistTaps="handled"
            >
              <PlaceholderTeamForm
                client={client}
                custodian={custodian}
                onUse={use}
                onCancel={() => {
                  setPlacing(false)
                }}
              />
              {!top && <View style={{ height: insets.bottom }} />}
            </ScrollView>
          ) : (
            list
          )}
        </Fading>
      </View>
    </Modal>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  scene: { flex: 1, backgroundColor: theme.backgroundColor },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: theme.rem(1),
    paddingVertical: theme.rem(0.5),
    borderBottomWidth: 1,
    borderBottomColor: theme.defaultBorderColor
  },
  title: {
    flex: 1,
    fontSize: theme.rem(1.25),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  body: { flex: 1 },
  topField: {
    width: '100%',
    maxWidth: theme.rem(COLUMN_REM),
    alignSelf: 'center',
    paddingHorizontal: theme.rem(1),
    paddingTop: theme.rem(1)
  },
  content: {
    width: '100%',
    maxWidth: theme.rem(COLUMN_REM),
    alignSelf: 'center',
    padding: theme.rem(1),
    gap: theme.rem(0.75)
  },
  section: {
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor,
    fontFamily: theme.semiBoldTextFont,
    textTransform: 'uppercase'
  },
  cancel: {
    paddingRight: 0,
    paddingLeft: theme.rem(1),
    minWidth: theme.rem(3),
    alignItems: 'flex-end'
  },
  lines: { gap: theme.rem(0.75) },
  divider: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 1,
    backgroundColor: theme.defaultBorderColor
  },
  hint: {
    fontSize: theme.rem(0.875),
    lineHeight: theme.rem(1.35),
    color: theme.secondaryTextColor
  },
  error: { fontSize: theme.rem(0.875), color: theme.dangerColor }
}))
