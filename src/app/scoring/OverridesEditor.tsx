import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'

import { shortName } from '../../common/names'
import { rulesOf } from '../../common/scoring/gameRules'
import { isEmptySpot } from '../../common/scoring/state'
import { BaseDiamond } from '../components/BaseDiamond'
import { CancelAction } from '../components/CancelAction'
import { ListCard } from '../components/ListCard'
import { PickerDialog } from '../components/PickerDialog'
import { SegmentedPill } from '../components/SegmentedPill'
import { Wheel } from '../components/Wheel'
import { lstrings } from '../locales/strings'
import { ScopedThemeProvider, useTheme } from '../theme/ThemeContext'
import { BatIcon } from './BatIcon'
import { EasedMessage } from './EasedMessage'
import { OverrideCountSlider } from './OverrideCountSlider'
import { overrideDraftOf, overrideHalf } from './overrideModel'
import { overrideProblem } from './scoringMachine'
import { ScoringButton, ScoringSheet } from './ScoringSheet'
import { useScoringSheetTheme } from './scoringSheetTheme'
import type { OverrideDraft, ScoringState } from './scoringTypes'
import { HeldSheet } from './useHeldSheet'

type NumberField = 'inning' | 'awayScore' | 'homeScore'

export function OverridesEditor({
  state,
  onApply,
  onClose,
  visible = true,
  applyAttempt = 0
}: {
  state: ScoringState
  onClose: () => void
  visible?: boolean
  applyAttempt?: number
  onApply: (draft: OverrideDraft) => void
}): React.ReactElement {
  const applying = useRef(false)
  const [pending, setPending] = useState(false)
  useEffect(() => {
    applying.current = false
    setPending(false)
  }, [applyAttempt])
  const theme = useScoringSheetTheme()
  const controlsTheme = useMemo(
    () => ({
      ...theme,
      // Divider ends follow the rows' 12-point text inset on both sides.
      cardContentInsetRem: 12 / theme.rem(1),
      sliderTrackBackground:
        theme.scoringSheet === true
          ? theme.scoringSurface.input
          : theme.sliderTrackBackground,
      pillTextColor: theme.primaryTextColor
    }),
    [theme]
  )
  const [draft, setDraft] = useState<OverrideDraft>(() =>
    overrideDraftOf(state.session)
  )
  const [picker, setPicker] = useState<NumberField | null>(null)
  const [batters, setBatters] = useState(false)
  const [runnerBase, setRunnerBase] = useState<number | null>(null)
  const session = state.session
  // The count ends at the game's walk and strikeout, one short of each.
  const countRules = rulesOf(session).rules
  const team = session.liveData.boxscore.teams[draft.top ? 'away' : 'home']
  const error = useMemo(() => overrideProblem(state, draft), [state, draft])
  const labels = {
    inning: 'Inning',
    awayScore: session.gameData.teams.away.name,
    homeScore: session.gameData.teams.home.name
  }
  const batter = draft.pinchHitter ?? draft.batter
  const name =
    batter == null
      ? 'Choose batter'
      : shortName({
          id: batter,
          displayName: session.gameData.players[batter].fullName
        })
  const textStyle = {
    color: theme.primaryTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: 16
  }
  const rowStyle = {
    minHeight: 56,
    paddingHorizontal: 12,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    gap: 8
  }
  const labelStyle = { ...textStyle, flexShrink: 1 }
  const valueStyle = {
    ...textStyle,
    // A sheet's theme carries its own, brighter link blue.
    color: theme.linkTextColor,
    fontFamily: theme.semiBoldTextFont
  }
  const selectBatter = (id: number, index: number, pinch: boolean): void => {
    setDraft(
      pinch
        ? { ...draft, pinchHitter: id }
        : { ...draft, batter: id, batterIndex: index, pinchHitter: undefined }
    )
    setBatters(false)
  }
  const playerRow = (
    id: number,
    index: number,
    pinch = false
  ): React.ReactElement => {
    if (isEmptySpot(id))
      return (
        <View
          key={`order-${index}-empty`}
          style={[rowStyle, { opacity: 0.45 }]}
        >
          <Text style={{ ...textStyle, flex: 1 }}>
            {`${index + 1}. ${lstrings.scoring_empty_spot}`}
          </Text>
        </View>
      )
    const player = session.gameData.players[id]
    const base = draft.bases.indexOf(id)
    const disabled = base >= 0 || (pinch && draft.batter == null)
    const selected = id === batter && (pinch || index === draft.batterIndex)
    const label = `${pinch ? '' : `${index + 1}. `}${player.fullName}${player.jersey === '' ? '' : ` #${player.jersey}`}`
    return (
      <Pressable
        key={`${pinch ? 'bench' : 'order'}-${index}-${id}`}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled, selected }}
        disabled={disabled}
        onPress={() => {
          selectBatter(id, index, pinch)
        }}
        style={[rowStyle, { opacity: disabled ? 0.45 : 1 }]}
      >
        <Text style={{ ...textStyle, flex: 1 }}>{label}</Text>
        {base >= 0 ? (
          <RunnerBases base={base} />
        ) : selected ? (
          <BatIcon label="Current batter" color={theme.primaryTextColor} />
        ) : null}
      </Pressable>
    )
  }
  return (
    <ScoringSheet
      title="Overrides"
      visible={visible}
      onClose={onClose}
      footer={
        <View style={{ gap: 12 }}>
          <EasedMessage message={error} gapAfter={12} />
          <ScoringButton
            label="Apply Override"
            disabled={error != null || pending}
            onPress={() => {
              if (applying.current) return
              applying.current = true
              setPending(true)
              onApply(draft)
            }}
          />
        </View>
      }
    >
      <ScopedThemeProvider theme={controlsTheme}>
        <View style={{ gap: 12 }}>
          <SegmentedPill
            accessibilityLabel="Half inning"
            options={[
              { id: 'top', label: 'Top' },
              { id: 'bottom', label: 'Bottom' }
            ]}
            selected={draft.top ? 'top' : 'bottom'}
            onSelect={half => {
              setDraft(overrideHalf(session, draft, half === 'top'))
            }}
          />
          <ListCard>
            {(['inning', 'awayScore', 'homeScore'] as const).map(key => (
              <Pressable
                key={key}
                accessibilityRole="button"
                accessibilityLabel={
                  key === 'inning' ? 'Inning' : `${labels[key]} score`
                }
                onPress={() => {
                  setPicker(key)
                }}
                style={rowStyle}
              >
                <Text style={labelStyle}>{labels[key]}</Text>
                <Text style={valueStyle}>{draft[key]}</Text>
              </Pressable>
            ))}
            {(['balls', 'strikes', 'outs'] as const).map(key => {
              const label = key[0].toUpperCase() + key.slice(1)
              return (
                <View key={key} style={rowStyle}>
                  <Text style={labelStyle}>{label}</Text>
                  <OverrideCountSlider
                    label={label}
                    max={
                      key === 'balls'
                        ? countRules.ballsForWalk - 1
                        : key === 'strikes'
                          ? countRules.strikesForOut - 1
                          : 2
                    }
                    value={draft[key]}
                    onChange={value => {
                      setDraft({ ...draft, [key]: value })
                    }}
                  />
                </View>
              )
            })}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Batter"
              onPress={() => {
                setBatters(true)
              }}
              style={rowStyle}
            >
              <Text style={labelStyle}>Batter</Text>
              <Text style={[valueStyle, { flexShrink: 1, textAlign: 'right' }]}>
                {name}
              </Text>
            </Pressable>
            {['First base', 'Second base', 'Third base'].map((label, index) => (
              <Pressable
                key={label}
                accessibilityRole="button"
                accessibilityLabel={label}
                onPress={() => {
                  setRunnerBase(index)
                }}
                style={rowStyle}
              >
                <Text style={labelStyle}>{label}</Text>
                <Text
                  style={[valueStyle, { flexShrink: 1, textAlign: 'right' }]}
                >
                  {draft.bases[index] == null
                    ? 'Empty'
                    : session.gameData.players[draft.bases[index]].fullName}
                </Text>
              </Pressable>
            ))}
          </ListCard>
          <HeldSheet>
            {picker != null && (
              <OverrideNumberPicker
                label={labels[picker]}
                value={draft[picker]}
                inning={picker === 'inning'}
                onClose={() => {
                  setPicker(null)
                }}
                onDone={value => {
                  setDraft({ ...draft, [picker]: value })
                  setPicker(null)
                }}
              />
            )}
          </HeldSheet>
          <HeldSheet>
            {runnerBase != null && (
              <ScoringSheet
                fullScreen
                title={['First base', 'Second base', 'Third base'][runnerBase]}
                onClose={() => {
                  setRunnerBase(null)
                }}
              >
                <ListCard>
                  {[null, ...team.players].map(id => {
                    const player =
                      id == null ? null : session.gameData.players[id]
                    const label =
                      player == null
                        ? 'Empty'
                        : `${player.fullName}${player.jersey === '' ? '' : ` #${player.jersey}`}`
                    const disabled =
                      id != null &&
                      (id === draft.batter || id === draft.pinchHitter)
                    return (
                      <Pressable
                        key={id ?? 'empty'}
                        accessibilityRole="button"
                        accessibilityLabel={`Choose ${['First base', 'Second base', 'Third base'][runnerBase]} ${label}`}
                        accessibilityState={{
                          disabled,
                          selected: draft.bases[runnerBase] === id
                        }}
                        disabled={disabled}
                        onPress={() => {
                          setDraft({
                            ...draft,
                            bases: draft.bases.map((old, index) =>
                              index === runnerBase
                                ? id
                                : id != null && old === id
                                  ? null
                                  : old
                            )
                          })
                          setRunnerBase(null)
                        }}
                        style={[rowStyle, { opacity: disabled ? 0.45 : 1 }]}
                      >
                        <Text style={textStyle}>{label}</Text>
                      </Pressable>
                    )
                  })}
                </ListCard>
              </ScoringSheet>
            )}
          </HeldSheet>
          <HeldSheet>
            {batters && (
              <ScoringSheet
                fullScreen
                title="Batter"
                onClose={() => {
                  setBatters(false)
                }}
              >
                <Text
                  style={{ ...textStyle, fontFamily: theme.semiBoldTextFont }}
                >
                  Skip to Batter
                </Text>
                <ListCard>
                  {team.battingOrder.map((id, index) => playerRow(id, index))}
                </ListCard>
                {team.battingOrder.length === 0 && (
                  <Text style={textStyle}>
                    Set the batting team's lineup first.
                  </Text>
                )}
                <Text
                  style={{
                    ...textStyle,
                    marginTop: 16,
                    fontFamily: theme.semiBoldTextFont
                  }}
                >
                  Pinch Hit
                </Text>
                {draft.batter == null && (
                  <Text style={textStyle}>
                    Choose a lineup batter before selecting a pinch hitter.
                  </Text>
                )}
                <ListCard>
                  {team.players
                    .filter(id => !team.battingOrder.includes(id))
                    .map((id, index) => playerRow(id, index, true))}
                </ListCard>
                {team.players.every(id => team.battingOrder.includes(id)) && (
                  <Text style={textStyle}>No players on the bench.</Text>
                )}
              </ScoringSheet>
            )}
          </HeldSheet>
        </View>
      </ScopedThemeProvider>
    </ScoringSheet>
  )
}

/** Where the runner stands: his base filled in the lineup's text colour. */
function RunnerBases({ base }: { base: number }): React.ReactElement {
  const theme = useTheme()
  return (
    <BaseDiamond
      filled={[base]}
      color={theme.primaryTextColor}
      accessibilityLabel={`On ${['first', 'second', 'third'][base]} base`}
    />
  )
}

function OverrideNumberPicker({
  label,
  value,
  inning,
  onClose,
  onDone
}: {
  label: string
  value: number
  inning: boolean
  onClose: () => void
  onDone: (value: number) => void
}): React.ReactElement {
  const min = inning ? 1 : 0
  const [number, setNumber] = useState(Math.min(50, Math.max(min, value)))
  const options = Array.from({ length: 51 - min }, (_, i) => min + i)
  return (
    <PickerDialog onClose={onClose} scrollable={false}>
      <View style={{ alignItems: 'center', gap: 12 }}>
        <View style={{ alignSelf: 'stretch', flexDirection: 'row' }}>
          <Wheel
            label={label}
            options={options}
            value={number}
            onChange={setNumber}
            width={100}
          />
        </View>
        <ScoringButton
          label="Done"
          onPress={() => {
            onDone(number)
          }}
        />
        <CancelAction accessibilityLabel="Cancel" onPress={onClose} />
      </View>
    </PickerDialog>
  )
}
