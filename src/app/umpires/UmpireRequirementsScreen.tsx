import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import Animated, { type BaseAnimationBuilder } from 'react-native-reanimated'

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
  TextWidthButton
} from '../components'
import { Badge } from '../components/Badge'
import { InPlaceFade } from '../components/InPlaceFade'
import { PickerDialog } from '../components/PickerDialog'
import {
  FADE_OUT_MS,
  useMovedTransition,
  useReorderedRows
} from '../components/presenceMotion'
import { Reveal, useLeaving } from '../components/Reveal'
import { useSceneReveals } from '../components/sceneShown'
import { SlideSlot } from '../components/SlideSlot'
import { useHeld } from '../components/stateMotion'
import { useMotionPreference } from '../components/useMotionPreference'
import { useReducedSwap } from '../components/useReducedSwap'
import { Wheel } from '../components/Wheel'
import { lstrings, sprintf } from '../locales/strings'
import { RosterDrag, RosterDragGroup } from '../scoring/RosterDrag'
import { useRosterPageScroll } from '../scoring/RosterDragContext'
import { RosterPage } from '../scoring/RosterPage'
import { SortGrip } from '../scoring/SortGrip'
import { useTheme } from '../theme/ThemeContext'
import {
  UmpireError,
  UmpireHeading,
  useUmpireStyles,
  useUmpireWork
} from './shared'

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

const divisionKey = (division: UmpireDivision): string => division.id

/**
 * One division: its requirements, its tick, and in Sort its grip. Drawn again
 * only for its own changes, so a tick on one row leaves the others alone.
 */
const DivisionRow = React.memo(function DivisionRow({
  id,
  division,
  index,
  shown,
  appear,
  layout,
  types,
  editing,
  reordering,
  gripped,
  checked,
  onToggle,
  onMove,
  onGone
}: {
  id: string
  division: UmpireDivision
  /** Its place in the order, or -1 as it goes. */
  index: number
  shown: boolean
  appear: boolean
  layout: BaseAnimationBuilder | undefined
  types: UmpireType[]
  editing: boolean
  reordering: boolean
  gripped: boolean
  checked: boolean
  onToggle: (id: string) => void
  /** Moves the division at `from` to before `to`, both counted from 0. */
  onMove: (from: number, to: number) => void
  onGone: (id: string) => void
}): React.ReactElement {
  const s = useUmpireStyles()
  const theme = useTheme()
  // A row on its way out is no longer in the order.
  const active = reordering && index >= 0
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
        // A re-read that gives it requirements eases its height, the
        // hint and the badges taking each other's place through a fade.
        // Always on show, it goes only with what holds it: the copy under a
        // finger, whose drop would leave its fade behind.
        <Reveal
          resizes
          fadesOut={false}
          testID={`division-requirements-${division.id}`}
        >
          <InPlaceFade id={division.requirement == null ? 'none' : 'set'}>
            <View style={s.row}>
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
          </InPlaceFade>
        </Reveal>
      }
      end={
        // Drawn throughout: it slides closed as Sort starts and open again
        // as it ends, the title column widening and narrowing with it.
        <SlideSlot
          shown={!editing && !gripped}
          width={48}
          gapBefore={theme.rem(theme.spaceMdRem)}
        >
          <Checkbox
            hideLabel
            label={`Select ${division.name}`}
            checked={checked}
            onPress={() => {
              onToggle(division.id)
            }}
          />
        </SlideSlot>
      }
    />
  )
  const body = (
    <View
      testID={`division-priority-row-${division.id}`}
      style={{
        flexDirection: 'row',
        backgroundColor: theme.cardBackgroundColor
      }}
    >
      {!editing && (
        <SortGrip
          shown={gripped}
          label={sprintf(
            lstrings.umpire_division_priority_drag_named,
            division.name
          )}
          color={theme.secondaryTextColor}
        />
      )}
      <View style={{ flex: 1, minWidth: 0 }}>{row}</View>
    </View>
  )
  return (
    <Reveal
      shown={shown}
      appear={appear}
      layout={layout}
      onGone={() => {
        onGone(id)
      }}
    >
      {editing ? (
        // The edit step never sorts: its rows are the rows alone.
        body
      ) : (
        // One drag wrapper whether or not Sort is on, so nothing remounts as
        // it starts or ends: outside Sort it holds no drag (no player, no
        // drop, no keys), and its grip has no width.
        <RosterDrag
          playerId={active ? index + 1 : undefined}
          targetId={`division-${index}`}
          label={
            active
              ? sprintf(
                  lstrings.umpire_division_priority_move_named,
                  division.name
                )
              : undefined
          }
          roleDescription={lstrings.umpire_division_priority_row}
          insertionLabel={lstrings.umpire_division_priority_insertion}
          insertion="row"
          immediateMouseDrag
          onDropPlayer={
            active
              ? (from, edge) => {
                  onMove(from - 1, index + (edge === 'after' ? 1 : 0))
                }
              : undefined
          }
          onReorder={
            active
              ? delta => {
                  onMove(index, delta > 0 ? index + delta + 1 : index + delta)
                }
              : undefined
          }
        >
          {body}
        </RosterDrag>
      )}
    </Reveal>
  )
})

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
  // The page, which scrolls the division list with it.
  const page = useRosterPageScroll('umpire-requirements-page')
  // The page's gap (`listPage`), which what comes and goes in it takes along.
  const gap = theme.rem(1)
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
  const sortable = !editing && divisions.length >= 2
  const listed = useMemo(
    () =>
      order ??
      divisions.filter(
        division => divisionIds == null || divisionIds.includes(division.id)
      ),
    [order, divisions, divisionIds]
  )
  // With Reduce Motion the grips and the ticks change places inside the
  // list's own fade, and so do the rows a Cancel puts back.
  const { drawn, fade } = useReducedSwap(
    { gripped: reordering, divisions: listed },
    String(reordering)
  )
  const { gripped, divisions: shownDivisions } = drawn
  // A division a re-read adds grows in and one it drops collapses out; those
  // of the first read stand there.
  const rows = useLeaving(shownDivisions, divisionKey)
  const moved = useMovedTransition(
    rows.entries
      .filter(entry => entry.shown)
      .map(entry => entry.key)
      .sort()
      .join(' ')
  )
  // A drop or a key's move is the reader's own, and lands where it was
  // aimed; any other change of order (Cancel) slides the rows back.
  const dropped = useRef(false)
  const reordered = useReorderedRows(rows.entries, dropped)
  // Then no row fades by itself: a drop stands where it landed. The phones
  // take a row's `layout` from the draw before, so it is away for the whole
  // of Sort, and back once the list has faded in without its grips.
  const reduced = useMotionPreference(true)
  const [sorted, setSorted] = useState(gripped)
  useEffect(() => {
    if (gripped) {
      setSorted(true)
      return
    }
    const timer = setTimeout(() => {
      setSorted(false)
    }, FADE_OUT_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [gripped])
  const rowLayout =
    reduced && (gripped || sorted) ? undefined : (moved ?? reordered.layout)
  const readBefore = useRef(false)
  useEffect(() => {
    if (divisions.length > 0) readBefore.current = true
  }, [divisions])
  // The last error, drawn while its line collapses.
  const lastError = useRef(error)
  if (error !== '') lastError.current = error
  // One identity each, so a tick draws again only the row it changed.
  const handleGone = rows.gone
  const toggle = useCallback((id: string): void => {
    setSelected(ids =>
      ids.includes(id) ? ids.filter(other => other !== id) : [...ids, id]
    )
  }, [])
  /** Moves the division at `from` in the order arranged to before `to`. */
  const arrange = useCallback((from: number, to: number): void => {
    dropped.current = true
    setOrder(held => (held == null ? held : moveDivision(held, from, to)))
  }, [])
  let index = -1
  const list = (
    <ListCard testID="division-priority-list">
      {reordered.rows.map(({ key, item, shown, fresh }) => {
        if (shown) index += 1
        return (
          <DivisionRow
            key={key}
            id={key}
            division={item}
            index={shown ? index : -1}
            shown={shown}
            appear={fresh && readBefore.current}
            layout={rowLayout}
            types={types}
            editing={editing}
            reordering={reordering}
            gripped={gripped}
            checked={selected.includes(key)}
            onToggle={toggle}
            onMove={arrange}
            onGone={handleGone}
          />
        )
      })}
    </ListCard>
  )
  return (
    <RosterPage page={page}>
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
            {/* As wide as its words, so Sort and Cancel, which differ in
                width, move only its box's edge where it wraps. */}
            <Text style={[s.text, { flexShrink: 1 }]}>
              Select divisions to apply umpire needs.
            </Text>
            {sortable && (
              // Sort and Cancel take each other's place through a fade.
              <Button
                kind="text"
                compact
                fadeLabel="end"
                style={{ marginLeft: 'auto' }}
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
        {/* Drawn whether or not Sort is on, so its rows never remount. */}
        <RosterDragGroup pageScroll={page}>
          <Animated.View style={fade}>{list}</Animated.View>
        </RosterDragGroup>
        <Reveal shown={reordering} gapBefore={gap}>
          <Button
            label={lstrings.umpire_division_priority_save}
            accessibilityLabel={lstrings.umpire_division_priority_save_named}
            disabled={busy || !reordering}
            testID="division-priority-save"
            style={{ alignSelf: 'flex-start' }}
            onPress={() => {
              if (order == null) return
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
        </Reveal>
        <Reveal
          shown={!editing && !reordering && selected.length > 0}
          gapBefore={gap}
        >
          <TextWidthButton
            label="Next"
            color="#1565C0"
            onPress={() => {
              onNext(selected)
            }}
          />
        </Reveal>
        {/* Kept drawn, so it fades out on close as it faded in. */}
        <PickerDialog
          visible={picker != null}
          onClose={() => {
            changePicker(undefined)
          }}
        >
          {shownPicker != null && (
            <>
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
                  // Closed (fading out), it changes nothing.
                  if (picker == null) return
                  if (pickerGeneration.current !== pickerRevision) return
                  if (picker === 'level') setLevelId(levels[n].id)
                  else
                    setCounts(held =>
                      held.map(c =>
                        c.typeId === picker.typeId
                          ? { ...c, [picker.count]: n }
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
            </>
          )}
        </PickerDialog>
        <Reveal shown={error !== ''} gapBefore={gap}>
          <UmpireError error={lastError.current} />
        </Reveal>
      </View>
    </RosterPage>
  )
}
