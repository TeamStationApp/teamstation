import React, { useEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import type {
  UmpireDivision,
  UmpireLevel,
  UmpireType,
  UmpireTypeCount
} from '../../common/umpires'
import {
  Button,
  Checkbox,
  ListCard,
  ListRow,
  Screen,
  TextWidthButton
} from '../components'
import { Badge } from '../components/Badge'
import { PickerDialog } from '../components/PickerDialog'
import { useSceneReveals } from '../components/sceneShown'
import { useHeld, useLagged, useStateMotion } from '../components/stateMotion'
import { Wheel } from '../components/Wheel'
import { lstrings, sprintf } from '../locales/strings'
import { RosterDrag, RosterDragGroup, RosterGrip } from '../scoring/RosterDrag'
import {
  type RosterPageScroll,
  useRosterPageHeld,
  useRosterPageScroll
} from '../scoring/RosterDragContext'
import { useTheme } from '../theme/ThemeContext'
import {
  UmpireError,
  UmpireHeading,
  useUmpireStyles,
  useUmpireWork
} from './shared'

/** The grip column's width once it has slid in. */
const GRIP_WIDTH = 36

/**
 * `list` with the division at `from` put at insertion point `to`, counted in
 * the list as it stands (0 before the first, `length` after the last).
 */
export function moveDivision<T>(list: T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length) return list
  const next = list.slice()
  const [division] = next.splice(from, 1)
  const at = Math.max(0, Math.min(next.length, to > from ? to - 1 : to))
  next.splice(at, 0, division)
  return next
}

/**
 * A division row in reorder mode, its drag handle left of its icon. The grip
 * slides in from the left and fades in as reorder mode starts, and the row
 * slides right to make room for it; both slide back out as it ends. Under
 * Reduce Motion the grip only fades. The grip's slot keeps its width: only
 * transforms move, so no frame lays the division rows out again.
 */
function DivisionGripRow({
  label,
  color,
  shown,
  reduced,
  testID,
  background,
  children
}: {
  label: string
  color: string
  /** Whether reorder mode is on: off, the grip slides away. */
  shown: boolean
  reduced: boolean
  testID: string
  background: string
  children: React.ReactNode
}): React.ReactElement {
  // 0 with the grip out of sight left of the row, 1 with it in its slot.
  const slide = useSharedValue(reduced ? 1 : 0)
  const opacity = useSharedValue(0)
  useEffect(() => {
    const duration = shown ? 200 : 160
    slide.value = reduced ? 1 : withTiming(shown ? 1 : 0, { duration })
    opacity.value = withTiming(shown ? 1 : 0, {
      duration: reduced ? 120 : duration
    })
  }, [shown, reduced, slide, opacity])
  const gripStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateX: -GRIP_WIDTH * (1 - slide.value) }]
  }))
  // The row starts where a plain row stands, over the grip's slot.
  const rowStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -GRIP_WIDTH * (1 - slide.value) }]
  }))
  return (
    <View
      testID={testID}
      style={{
        flexDirection: 'row',
        backgroundColor: background,
        overflow: 'hidden'
      }}
    >
      <Animated.View
        style={[
          {
            width: GRIP_WIDTH,
            alignSelf: 'stretch',
            justifyContent: 'center',
            paddingLeft: 16,
            paddingVertical: 10
          },
          gripStyle
        ]}
      >
        <RosterGrip label={label} color={color} />
      </Animated.View>
      <Animated.View
        style={[
          { flex: 1, minWidth: 0, backgroundColor: background },
          rowStyle
        ]}
      >
        {children}
      </Animated.View>
    </View>
  )
}

/**
 * The page's `Screen`, which holds still while a division is held. Only this
 * re-renders at a lift and a drop; the page's content is passed down as is.
 */
function DivisionPage({
  page,
  children
}: {
  page: RosterPageScroll
  children: React.ReactNode
}): React.ReactElement {
  const held = useRosterPageHeld(page)
  const { ref, onLayout, onContentSizeChange } = page.scrollProps
  return (
    <Screen
      scrollRef={ref}
      onLayout={onLayout}
      onContentSizeChange={onContentSizeChange}
      scrollEnabled={!held}
    >
      {children}
    </Screen>
  )
}

export function UmpireRequirementsScreen({
  client,
  league,
  divisionIds,
  onNext,
  onApplied
}: {
  client: TeamStationClient
  league: string
  divisionIds?: string[]
  onNext: (ids: string[]) => void
  onApplied: () => void
}): React.ReactElement {
  const s = useUmpireStyles()
  const theme = useTheme()
  const motion = useStateMotion()
  const reduced = motion.reducedMotion
  // The page, which scrolls the division list with it.
  const page = useRosterPageScroll('umpire-requirements-page')
  const { error, busy, run, live } = useUmpireWork(league)
  const [divisions, setDivisions] = useState<UmpireDivision[]>([])
  // Reorder mode's working copy of the division order, or none outside it.
  const [order, setOrder] = useState<UmpireDivision[]>()
  const [levels, setLevels] = useState<UmpireLevel[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [levelId, setLevelId] = useState('')
  const [types, setTypes] = useState<UmpireType[]>([])
  const [counts, setCounts] = useState<UmpireTypeCount[]>([])
  const [picker, setPicker] = useState<
    'level' | { typeId: string; count: 'required' | 'optional' }
  >()
  // Kept drawn while its dialog scales away after Done or a tap outside.
  const shownPicker = useHeld(picker)
  const pickerGeneration = useRef(0)
  const pickerRevision = pickerGeneration.current
  const changePicker = (next: typeof picker): void => {
    // A wheel can deliver a queued scroll after its modal closes.
    pickerGeneration.current++
    setPicker(next)
  }
  const countTitle = (id: string, kind: 'required' | 'optional'): string =>
    `${kind === 'required' ? 'Required' : 'Optional'} ${types.find(t => t.id === id)?.name ?? ''}`
  const firstDivisionId = divisionIds?.[0]
  // The edit, pushed over the list, is applied to its divisions.
  const reveals = useSceneReveals()
  useEffect(() => {
    // The divisions ticked went to the edit: not the next one's.
    if (reveals > 0) setSelected([])
    run(async () => {
      const [ss, ls, ts] = await Promise.all([
        client.umpireRequirements(league),
        client.umpireLevels(league),
        client.umpireTypes(league)
      ])
      if (live()) {
        setDivisions(ss)
        // A list read again leaves reorder mode with the order read.
        setOrder(undefined)
        setLevels(ls)
        setTypes(ts)
        const existing = ss.find(s => s.id === firstDivisionId)?.requirement
        setLevelId(existing?.levelId ?? ls[0]?.id ?? '')
        setCounts(
          ts.map(
            t =>
              existing?.types.find(c => c.typeId === t.id) ?? {
                typeId: t.id,
                required: 1,
                optional: 0
              }
          )
        )
      }
    })
  }, [client, league, live, run, firstDivisionId, reveals])
  const editing = divisionIds != null
  const reordering = order != null
  // The rows are drawn for dragging once the checkboxes have faded out, and
  // drawn plain again once the grips have slid away (`ui-state-animation`).
  const dragRows = useLagged(reordering)
  const sortable = !editing && divisions.length >= 2
  const shownDivisions =
    order ??
    divisions.filter(division => !editing || divisionIds.includes(division.id))
  const divisionRow = (
    division: UmpireDivision,
    index: number
  ): React.ReactNode => {
    const row = (
      <ListRow
        title={division.name}
        group={{
          kind: 'division',
          id: division.id,
          leagueId: division.leagueId,
          name: division.name,
          uri: division.logoUrl,
          leagueUri: division.leaguePictureUrl
        }}
        detailContent={
          <View style={s.row} testID={`division-requirements-${division.id}`}>
            {division.requirement == null ? (
              <Text style={s.hint}>No requirements</Text>
            ) : (
              <>
                <Badge wrap label={division.requirement.levelName} />
                {division.requirement.types.map(c => (
                  <Badge
                    key={c.typeId}
                    wrap
                    label={`${types.find(t => t.id === c.typeId)?.name ?? 'Type'}: ${c.required} required, ${c.optional} optional`}
                  />
                ))}
              </>
            )}
          </View>
        }
        end={
          editing || reordering || dragRows ? undefined : (
            <Animated.View entering={motion.entering} exiting={motion.exiting}>
              <Checkbox
                hideLabel
                label={`Select ${division.name}`}
                checked={selected.includes(division.id)}
                onPress={() => {
                  setSelected(ids =>
                    ids.includes(division.id)
                      ? ids.filter(id => id !== division.id)
                      : [...ids, division.id]
                  )
                }}
              />
            </Animated.View>
          )
        }
      />
    )
    if (!dragRows) return <View key={division.id}>{row}</View>
    return (
      <RosterDrag
        key={division.id}
        playerId={index + 1}
        targetId={`division-${index}`}
        label={sprintf(
          lstrings.umpire_division_priority_move_named,
          division.name
        )}
        roleDescription={lstrings.umpire_division_priority_row}
        insertionLabel={lstrings.umpire_division_priority_insertion}
        insertion="row"
        immediateMouseDrag
        onDropPlayer={(id, edge) => {
          setOrder(held =>
            held == null
              ? held
              : moveDivision(held, id - 1, index + (edge === 'after' ? 1 : 0))
          )
        }}
        onReorder={delta => {
          setOrder(held =>
            held == null
              ? held
              : moveDivision(
                  held,
                  index,
                  delta > 0 ? index + delta + 1 : index + delta
                )
          )
        }}
      >
        <DivisionGripRow
          testID={`division-priority-row-${division.id}`}
          background={theme.cardBackgroundColor}
          label={sprintf(
            lstrings.umpire_division_priority_drag_named,
            division.name
          )}
          color={theme.secondaryTextColor}
          shown={reordering}
          reduced={reduced}
        >
          {row}
        </DivisionGripRow>
      </RosterDrag>
    )
  }
  const list = (
    <ListCard testID="division-priority-list">
      {shownDivisions.map(divisionRow)}
    </ListCard>
  )
  return (
    <DivisionPage page={page}>
      <View style={s.listPage}>
        <UmpireHeading>
          {editing
            ? 'Set umpire requirements for the divisions below.'
            : 'Set Umpire Requirements'}
        </UmpireHeading>
        {!editing && (
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: theme.rem(0.5)
            }}
          >
            <Text style={[s.text, { flex: 1 }]}>
              Select divisions to apply umpire needs.
            </Text>
            {sortable && (
              <Button
                kind="text"
                compact
                label={
                  reordering
                    ? lstrings.umpire_division_priority_cancel
                    : lstrings.umpire_division_priority_sort
                }
                accessibilityLabel={
                  reordering
                    ? lstrings.umpire_division_priority_cancel_named
                    : lstrings.umpire_division_priority_sort_named
                }
                textColor={reordering ? theme.dangerColor : '#1565C0'}
                disabled={busy}
                testID="division-priority-sort"
                onPress={() => {
                  setOrder(reordering ? undefined : divisions)
                }}
              />
            )}
          </View>
        )}
        {editing && (
          <>
            <ListCard>
              <ListRow
                title="Required umpire level"
                disabled={busy || levels.length === 0}
                end={
                  <Text style={[s.text, { color: '#1565C0' }]}>
                    {levels.find(l => l.id === levelId)?.name ?? 'Choose level'}
                  </Text>
                }
                onPress={() => {
                  changePicker('level')
                }}
              />
              {types.flatMap(t =>
                (['required', 'optional'] as const).map(kind => (
                  <ListRow
                    key={`${t.id}:${kind}`}
                    title={countTitle(t.id, kind)}
                    disabled={busy}
                    end={
                      <Text style={[s.text, { color: '#1565C0' }]}>
                        {counts.find(c => c.typeId === t.id)?.[kind] ?? 0}
                      </Text>
                    }
                    onPress={() => {
                      changePicker({ typeId: t.id, count: kind })
                    }}
                  />
                ))
              )}
            </ListCard>
            {(levels.length === 0 || types.length === 0) && (
              <Text style={s.hint}>Create an umpire level and type first.</Text>
            )}
            <TextWidthButton
              label="Apply umpire requirements to the below divisions"
              disabled={
                busy ||
                levelId === '' ||
                types.length === 0 ||
                divisionIds.length === 0
              }
              onPress={() => {
                run(async () => {
                  await client.setUmpireRequirements(league, {
                    divisionIds,
                    levelId,
                    types: counts
                  })
                  if (live()) onApplied()
                })
              }}
            />
          </>
        )}
        {dragRows ? (
          <RosterDragGroup pageScroll={page}>{list}</RosterDragGroup>
        ) : (
          list
        )}
        {reordering && (
          <Animated.View
            entering={motion.entering}
            exiting={motion.exiting}
            style={{ alignSelf: 'flex-start' }}
          >
            <Button
              label={lstrings.umpire_division_priority_save}
              accessibilityLabel={lstrings.umpire_division_priority_save_named}
              disabled={busy}
              testID="division-priority-save"
              style={{ alignSelf: 'flex-start' }}
              onPress={() => {
                const ids = order.map(division => division.id)
                run(async () => {
                  const saved = await client.setUmpireDivisionPriority(
                    league,
                    ids
                  )
                  if (live()) {
                    setDivisions(saved)
                    setOrder(undefined)
                  }
                })
              }}
            />
          </Animated.View>
        )}
        {!editing && !reordering && selected.length > 0 && (
          <Animated.View entering={motion.entering} exiting={motion.exiting}>
            <TextWidthButton
              label="Next"
              color="#1565C0"
              onPress={() => {
                onNext(selected)
              }}
            />
          </Animated.View>
        )}
        {shownPicker != null && (
          <PickerDialog
            visible={picker != null}
            onClose={() => {
              changePicker(undefined)
            }}
          >
            <Wheel
              label={
                shownPicker === 'level'
                  ? 'Required umpire level'
                  : countTitle(shownPicker.typeId, shownPicker.count)
              }
              options={
                shownPicker === 'level'
                  ? levels.map((_, i) => i)
                  : [0, 1, 2, 3, 4, 5, 6]
              }
              value={
                shownPicker === 'level'
                  ? Math.max(
                      0,
                      levels.findIndex(l => l.id === levelId)
                    )
                  : (counts.find(c => c.typeId === shownPicker.typeId)?.[
                      shownPicker.count
                    ] ?? 0)
              }
              format={n =>
                shownPicker === 'level' ? (levels[n]?.name ?? '') : String(n)
              }
              width={220}
              onChange={n => {
                if (pickerGeneration.current !== pickerRevision) return
                if (shownPicker === 'level') setLevelId(levels[n].id)
                else
                  setCounts(held =>
                    held.map(c =>
                      c.typeId === shownPicker.typeId
                        ? { ...c, [shownPicker.count]: n }
                        : c
                    )
                  )
              }}
            />
            <Button
              label="Done"
              onPress={() => {
                changePicker(undefined)
              }}
            />
          </PickerDialog>
        )}
        <UmpireError error={error} />
      </View>
    </DivisionPage>
  )
}
