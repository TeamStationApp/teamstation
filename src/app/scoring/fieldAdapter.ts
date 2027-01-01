import { fieldersOf } from '../../common/gameRules/play'
import { rulesOf } from '../../common/scoring/gameRules'
import {
  type GamePlayer,
  isPosition,
  SELF_PITCH,
  SELF_PITCH_ID
} from '../../common/scoring/state'
import { createStartingPlayers } from '../field/batterModel'
import { BASES, createPlayers, type FieldPlayer } from '../field/fieldModel'
import { shortPlayerNames } from './currentSetup'
import { baseIds, fieldingSide } from './scoringSelectors'
import {
  type FielderRef,
  positionsFor,
  type ScoringSessionState
} from './scoringTypes'

/** Every nested vector belongs to the renderer, never to the reducer/history. */
export function fieldPlayersFor(session: ScoringSessionState): FieldPlayer[] {
  const { rules } = rulesOf(session)
  const templates = createPlayers(fieldersOf(rules))
  const line = session.liveData.linescore
  const labels = shortPlayerNames(Object.values(session.gameData.players))
  // The self-pitch stand-in is no player: it is named as the line score
  // names it, in the fielding team's uniform.
  const label = (id: number): string =>
    id === SELF_PITCH_ID ? SELF_PITCH.fullName : (labels.get(id) ?? '')
  const players: FieldPlayer[] = []
  // A position with no field template is not drawn.
  for (const position of positionsFor(rules)) {
    const ref = line.defense[position]
    if (ref == null) continue
    const template = templates.find(player => player.id === position)
    if (template == null) continue
    const player = session.gameData.players[ref.id] as GamePlayer | undefined
    players.push({
      ...template,
      id: `defense-${ref.id}`,
      // The stand-in is no fielder a tap may choose.
      playerId: ref.id === SELF_PITCH_ID ? undefined : ref.id,
      name: label(ref.id),
      displayName: label(ref.id),
      uniformSide:
        player == null
          ? fieldingSide(session)
          : player.teamId === session.gameData.teams.home.id
            ? 'home'
            : 'away',
      jersey: player?.jersey ?? ''
    })
  }
  const occupied = baseIds(session)
  occupied.forEach((id, index) => {
    if (id == null) return
    const player = session.gameData.players[id]
    players.push({
      id: `offense-${id}`,
      playerId: id,
      label: `R${index + 1}`,
      name: label(id),
      displayName: label(id),
      uniformSide:
        player.teamId === session.gameData.teams.home.id ? 'home' : 'away',
      jersey: player.jersey,
      team: 'runner',
      position: { ...BASES[index + 1] },
      target: { ...BASES[index + 1] },
      heading: 0,
      speed: 0,
      stride: 0,
      runnerBase: index + 1
    })
  })
  const batter = line.offense.batter
  if (batter != null && !occupied.includes(batter.id)) {
    const template = createStartingPlayers().find(
      player => player.batting === true
    )
    if (template == null) throw new Error('Missing batter template')
    const player = session.gameData.players[batter.id]
    const side = session.liveData.plays.currentPlay?.matchup.batSide.code ?? 'R'
    const position = { x: side === 'R' ? -4 : 4, z: 0 }
    players.push({
      ...template,
      id: `offense-${batter.id}`,
      playerId: batter.id,
      name: label(batter.id),
      displayName: label(batter.id),
      uniformSide:
        player.teamId === session.gameData.teams.home.id ? 'home' : 'away',
      jersey: player.jersey,
      batSide: side,
      position,
      target: { ...position },
      heading: side === 'R' ? Math.PI / 2 : -Math.PI / 2
    })
  }
  return players
}

/**
 * The field with a nameless stand-in drawn at each empty position the play
 * names: an athlete, not the position's plate, with no name. He plays the
 * ball, throws and catches like anyone; once the play is over the position
 * is an empty plate again.
 */
export function withStandIns(
  players: FieldPlayer[],
  session: ScoringSessionState,
  refs: Iterable<FielderRef | undefined>
): FieldPlayer[] {
  const defense = session.liveData.linescore.defense
  const templates = createPlayers(fieldersOf(rulesOf(session).rules))
  const fielding = fieldingSide(session)
  for (const ref of refs) {
    if (!isPosition(ref) || defense[ref] != null) continue
    if (players.some(player => player.standIn === ref)) continue
    const template = templates.find(player => player.id === ref)
    if (template == null) continue
    players.push({
      ...template,
      id: `empty-${ref}`,
      standIn: ref,
      name: '',
      displayName: '',
      jersey: '',
      uniformSide: fielding
    })
  }
  return players
}
