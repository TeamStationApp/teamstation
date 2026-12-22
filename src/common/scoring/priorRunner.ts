import {
  BASES,
  destinationBase,
  DESTINATIONS,
  type ScoringAction
} from './actions'
import { type Applied, applyAction } from './apply'
import { baseIds } from './lineup'
import {
  copyGameState,
  type GamePlay,
  type GameState,
  lastPlayed
} from './state'

export interface PriorRunner {
  runner: number
  from: number
  to: number
}

/**
 * Only the immediately preceding play can be corrected from the field, past
 * the outs of any empty spots that came up after it.
 */
export function priorRunners(state: GameState): PriorRunner[] {
  const { allPlays, currentPlay } = state.liveData.plays
  const previous = lastPlayed(allPlays)
  if (
    state.pending != null ||
    state.final ||
    currentPlay == null ||
    previous?.about.inning !== currentPlay.about.inning ||
    previous.about.halfInning !== currentPlay.about.halfInning
  )
    return []
  const bases = baseIds(state)
  const last = new Map(
    previous.runners.map(row => [row.details.runner.id, row])
  )
  return [...last].flatMap(([runner, row]) => {
    const from = row.movement.end
    if (
      currentPlay.runners.some(move => move.details.runner.id === runner) ||
      currentPlay.playEvents.some(
        event =>
          event.isSubstitution === true &&
          (event.player.id === runner || event.replacedPlayer?.id === runner)
      ) ||
      row.movement.isOut ||
      row.movement.forced === true ||
      // A runner who scored has left the field: the home-run batter and his
      // runners, and anyone called safe at home. Undo takes a run back.
      from === 4 ||
      from == null ||
      from < 2 ||
      row.movement.start == null ||
      row.movement.start >= from ||
      bases[from - 1] !== runner ||
      bases[from - 2] != null
    )
      return []
    return [{ runner, from, to: from - 1 }]
  })
}

/** Rewrites the closed segment and preserves later references to its pitches. */
export function returnPriorRunner(
  opening: GameState,
  log: readonly ScoringAction[],
  state: GameState,
  runner: number,
  to: number
): {
  log: ScoringAction[]
  state: GameState
  retainedEvents: Array<{ atBatIndex: number; before: number; after: number }>
} | null {
  const candidate = priorRunners(state).find(
    item => item.runner === runner && item.to === to
  )
  if (candidate == null) return null
  const { allPlays } = state.liveData.plays
  const prior = lastPlayed(allPlays)!
  // The plays up to this one: an empty spot's out may have been filed after
  // the action that closed it.
  const count = allPlays.indexOf(prior) + 1
  let replay = copyGameState(opening)
  let close = -1
  let start = 0
  const starts: number[] = []
  const errorSources = new Map<number, string>()
  const pitchSources = new Map<number, string>()
  const priorIndex = prior.about.atBatIndex
  const priorPlay = (game: GameState): GamePlay | null =>
    game.liveData.plays.allPlays.find(
      play => play.about.atBatIndex === priorIndex
    ) ??
    (game.liveData.plays.currentPlay?.about.atBatIndex === priorIndex
      ? game.liveData.plays.currentPlay
      : null)
  // Identify each event by the original action and its position within that
  // action. Use the filing map on both replays: either play may discard a
  // reservation, and a discarded event no longer has a tag target.
  const replayAction = (
    game: GameState,
    action: ScoringAction,
    source: number | undefined,
    history: boolean,
    eventSources: Array<string | undefined>
  ): Applied => {
    const first = priorPlay(game)?.playEvents.length ?? 0
    const applied = applyAction(game, action, {
      inPlace: true,
      replay: history
    })
    if (applied.problems.length > 0) return applied
    const play = priorPlay(applied.state)
    // One action throws at most one pitch, even when the number of runner
    // events it reserves before that pitch changes during the correction.
    const sourceOf = (before: number, after = before): string | undefined =>
      source == null
        ? undefined
        : `${source}:${play?.playEvents[after]?.isPitch === true ? 'pitch' : before - first}`
    const filed = applied.filedEventIndexes
    if (filed?.atBatIndex === priorIndex) {
      const beforeClose = eventSources.slice()
      eventSources.length = filed.indexes.size
      for (const [before, after] of filed.indexes)
        eventSources[after] =
          before < first ? beforeClose[before] : sourceOf(before, after)
    } else {
      const end = play?.playEvents.length ?? 0
      for (let i = first; i < end; i++) eventSources[i] = sourceOf(i)
    }
    return applied
  }
  const openingSources =
    priorPlay(opening)?.playEvents.map(event => `opening:${event.index}`) ?? []
  const originalSources: Array<string | undefined> = [...openingSources]
  for (let i = 0; i < log.length; i++) {
    const action = log[i]
    if (
      action.type === 'runnerMovement' &&
      action.pitchReference?.atBatIndex === priorIndex
    ) {
      const source = originalSources[action.pitchReference.index]
      if (source == null) return null
      pitchSources.set(i, source)
    }
    // After filing, references into this play use its compacted indexes.
    // The following at-bat cannot add events to the filed play.
    if (close >= 0) continue
    starts[i] = baseIds(replay).indexOf(runner) + 1
    const before = replay.liveData.plays.allPlays.length
    const atBat = replay.liveData.plays.currentPlay?.about.atBatIndex
    if (
      atBat === priorIndex &&
      action.type === 'runnerMovement' &&
      action.errorEvent != null
    ) {
      // A fielder may be charged twice before the next pitch. Keep the
      // specific event this runner joined, including a pitch reservation.
      const source = originalSources[action.errorEvent]
      if (source != null) errorSources.set(i, source)
    }
    const applied = replayAction(replay, action, i, true, originalSources)
    if (applied.problems.length > 0) return null
    replay = applied.state
    if (replay.liveData.plays.allPlays.length >= count && before < count) {
      close = i
    } else if (replay.liveData.plays.allPlays.length > before) start = i + 1
  }
  if (
    close < 0 ||
    log[close].type !== 'gameFlow' ||
    (log[close] as { kind: string }).kind !== 'closePlay'
  )
    return null
  // Retain source positions, including when the same action object occurs twice.
  const entries = log.map((action, source) => ({ action, source }))
  interface Entry {
    action: ScoringAction
    source?: number
  }
  const prefix: Entry[] = entries.slice(0, close)
  const options: Entry[][] = []
  for (let i = prefix.length - 1; i >= start; i--) {
    const { action, source } = prefix[i]
    const replace = (replacement: ScoringAction[]): Entry[] => [
      ...prefix.slice(0, i),
      ...replacement.map(action => ({ action, source })),
      ...prefix.slice(i + 1)
    ]
    if (action.type === 'batteryEvent' && action.advances != null) {
      const index = action.advances.findIndex(
        advance =>
          advance.runner === runner &&
          destinationBase(advance.to) === candidate.from
      )
      if (index < 0) continue
      const remaining = action.advances.filter((_, j) => j !== index)
      options.push(
        replace(
          remaining.length === 0 ? [] : [{ ...action, advances: remaining }]
        )
      )
      options.push(
        replace([
          {
            ...action,
            advances: action.advances.map((advance, j) =>
              j === index ? { ...advance, to: DESTINATIONS[to] } : advance
            )
          }
        ])
      )
      break
    }
    if (
      ((action.type === 'result' && action.eventType === 'manual_placement') ||
        (action.type === 'gameFlow' &&
          action.kind === 'placeRunner' &&
          action.runner === runner)) &&
      action.base != null &&
      destinationBase(action.base) === candidate.from
    ) {
      options.push(replace([{ ...action, base: BASES[to - 1] }]))
      break
    }
    if (
      (action.type !== 'runnerMovement' && action.type !== 'baseRunning') ||
      action.runner !== runner ||
      (action.type === 'runnerMovement'
        ? action.out === true
        : !['steal', 'defensive_indifference'].includes(action.kind)) ||
      (action.to == null
        ? Math.min(4, starts[i] + 1)
        : destinationBase(action.to)) !== candidate.from
    )
      continue
    options.push(replace([]))
    options.push(replace([{ ...action, to: DESTINATIONS[to] }]))
    break
  }
  options.push([
    ...prefix,
    { action: { type: 'runnerMovement', runner, to: DESTINATIONS[to] } }
  ])
  options.push([
    ...prefix,
    {
      action: {
        type: 'runnerMovement',
        runner,
        to: DESTINATIONS[to],
        reason: 'Back'
      }
    }
  ])
  const originalIndexes = new Map<string, number>()
  originalSources.forEach((source, index) => {
    if (source != null) originalIndexes.set(source, index)
  })
  for (const edited of options) {
    const nextLog: ScoringAction[] = []
    const editedSources: Array<string | undefined> = [...openingSources]
    // Each attempt owns one disposable copy. Invalid attempts never touch the
    // caller, and completed plays are not deep-copied again for every pitch.
    let next = copyGameState(opening)
    const promotedErrors = new Map<string, number>()
    let failed = false
    for (const entry of [...edited, ...entries.slice(close)]) {
      let action = entry.action
      const pitchSource =
        entry.source == null ? undefined : pitchSources.get(entry.source)
      if (
        action.type === 'runnerMovement' &&
        action.pitchReference != null &&
        pitchSource != null
      ) {
        const index = editedSources.indexOf(pitchSource)
        // A missing target stays -1 so the scorer rejects this edit instead
        // of using a different pitch at the old index or the latest pitch.
        if (index !== action.pitchReference.index)
          action = {
            ...action,
            pitchReference: { atBatIndex: priorIndex, index }
          }
      }
      const errorSource =
        entry.source == null ? undefined : errorSources.get(entry.source)
      if (action.type === 'runnerMovement' && errorSource != null) {
        const index =
          promotedErrors.get(errorSource) ?? editedSources.indexOf(errorSource)
        if (index < 0) {
          // The original charge was removed. Its first remaining runner
          // records the charge for the rest of the group.
          action = { ...action }
          delete action.errorEvent
        } else if (index !== action.errorEvent)
          action = { ...action, errorEvent: index }
      }
      const applied = replayAction(
        next,
        action,
        entry.source,
        // Saved history keeps the rules it originally replayed under. Only
        // the correction itself is a newly authored scoring decision.
        entry.source != null && entry.action === log[entry.source],
        editedSources
      )
      if (applied.problems.length > 0) {
        failed = true
        break
      }
      next = applied.state
      nextLog.push(action)
      if (
        errorSource != null &&
        action.type === 'runnerMovement' &&
        action.errorEvent == null
      ) {
        const index = priorPlay(next)?.runners.at(-1)?.details.playIndex
        if (index != null) promotedErrors.set(errorSource, index)
      }
    }
    if (failed || baseIds(next)[to - 1] !== runner) continue
    if (
      baseIds(state).some(
        (id, index) =>
          id !== runner && index !== to - 1 && baseIds(next)[index] !== id
      )
    )
      continue
    const current = next.liveData.plays.currentPlay
    const original = state.liveData.plays.currentPlay!
    if (
      next.liveData.plays.allPlays.length !== allPlays.length ||
      current?.matchup.batter.id !== original.matchup.batter.id ||
      JSON.stringify(current.count) !== JSON.stringify(original.count) ||
      JSON.stringify(current.runners) !== JSON.stringify(original.runners) ||
      JSON.stringify(current.playEvents) !== JSON.stringify(original.playEvents)
    )
      continue
    const retainedEvents = editedSources.flatMap((source, after) => {
      const before = source == null ? undefined : originalIndexes.get(source)
      return before == null ? [] : [{ atBatIndex: priorIndex, before, after }]
    })
    return { log: nextLog, state: next, retainedEvents }
  }
  return null
}
