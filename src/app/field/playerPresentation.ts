import { type PerspectiveCamera, Vector3 } from 'three'

import type { FieldPlayer } from './fieldModel'
import { inkWidth } from './inkWidth'
import { TERRAIN } from './terrain'

export const PLAYER_SCALE = 3.2 * 1.15
/** Head sphere radius in the player's local units, before PLAYER_SCALE. */
export const HEAD_RADIUS = 0.35
export const LABEL_GAP = 0.3048 // One real-world foot, in game metres.
/** Body size of a field name, in CSS pixels. The browser rasterizes it at the display's own pixel ratio. */
export const NAMEPLATE_FONT = 12
/** Jersey number under the name. */
export const NAMEPLATE_NUMBER_FONT = 10
/** Same inset on every side, so the plate hugs the type. */
export const NAMEPLATE_PAD = 4
/** Space between the name and the number under it. */
export const NAMEPLATE_LINE_GAP = 2
export const EMPTY_POSITION_SIZE = 48
export const EMPTY_POSITION_FONT = 26
export function hasPlayerLabel(player: FieldPlayer): boolean {
  // A nameless stand-in at an empty position wears no plate, but for the
  // ball when he holds it.
  if (player.standIn != null) return player.hasBall === true
  // The batter and the pitcher are named on the scoreboard, not on the field.
  return (
    player.emptyPosition === true ||
    (player.batting !== true &&
      player.label !== 'P' &&
      player.label !== 'B' &&
      player.id !== 'P')
  )
}
export interface NameplateLabel {
  name: string
  /** `#` plus the jersey, or empty when the player has no number. */
  number: string
}
export function nameplateLabel(player: FieldPlayer): NameplateLabel {
  const ball = player.hasBall === true ? '⚾ ' : ''
  const jersey = player.jersey.trim()
  return {
    name: `${ball}${player.displayName}`,
    number: jersey === '' ? '' : `#${jersey}`
  }
}
export function nameplateSize(label: NameplateLabel): {
  width: number
  height: number
} {
  const lines =
    label.number === ''
      ? NAMEPLATE_FONT
      : NAMEPLATE_FONT + NAMEPLATE_LINE_GAP + NAMEPLATE_NUMBER_FONT
  return {
    width:
      Math.max(
        inkWidth(label.name, NAMEPLATE_FONT),
        inkWidth(label.number, NAMEPLATE_NUMBER_FONT)
      ) +
      NAMEPLATE_PAD * 2,
    height: lines + NAMEPLATE_PAD * 2
  }
}
export interface NameplatePlacement {
  fitted?: boolean
  emptyPosition?: boolean
  id: string
  /** Where the player plays: a fielding position, or R1–R3 for a runner. */
  position?: string
  name: string
  number: string
  team: FieldPlayer['team']
  uniformSide?: FieldPlayer['uniformSide']
  /** Canvas CSS pixels, origin at the top left. The plate is anchored here. */
  x: number
  y: number
  /** 0 is the left edge of the plate, 1 is the right edge. */
  anchorX: number
  /** 0 is the top edge of the plate, 1 is the bottom edge. */
  anchorY: number
  width: number
  height: number
  visible: boolean
  /** Names this plate apart from another of the same player; his id if unset. */
  key?: string
  /** How much of the plate shows as it comes or goes; whole if unset. */
  opacity?: number
  /** Fading out, and no longer the player's plate. */
  leaving?: boolean
}
/** World-space point the nameplate hangs from, in the same place the old sprite sat. */
export function labelAnchor(
  player: FieldPlayer,
  camera: PerspectiveCamera
): { offset: Vector3; anchorX: number; anchorY: number } {
  const right = new Vector3(1, 0, 0).applyQuaternion(camera.quaternion)
  const up = new Vector3(0, 1, 0).applyQuaternion(camera.quaternion)
  const offset = new Vector3()
  if (player.emptyPosition === true)
    return { offset, anchorX: 0.5, anchorY: 0.5 }
  let anchorX = 0.5
  let anchorY = 1
  if (player.team === 'runner' || player.label === 'C') {
    // Runners, and the catcher, wear the name under their feet.
    anchorY = 0
    offset.copy(up).multiplyScalar(-LABEL_GAP)
  } else if (player.label === '3B' || player.label === '1B') {
    // Above the head. First base grows right from the head's left side.
    // Third base grows left from the head's right side.
    const growRight = player.label === '1B'
    anchorX = growRight ? 0 : 1
    anchorY = 1
    offset.copy(up).multiplyScalar(LABEL_GAP)
    offset.y += 2.9 * PLAYER_SCALE + 0.13
    offset.addScaledVector(
      right,
      (growRight ? -1 : 1) * HEAD_RADIUS * PLAYER_SCALE
    )
  } else {
    offset.copy(up).multiplyScalar(LABEL_GAP)
    offset.y += 2.9 * PLAYER_SCALE + 0.13
  }
  return { offset, anchorX, anchorY }
}
/** Project the nameplate after the camera transform, in CSS pixels. */
export function projectPlayerLabel(
  player: FieldPlayer,
  camera: PerspectiveCamera,
  width: number,
  height: number,
  cardBottom?: number,
  measuredSize?: { width: number; height: number },
  cardInterval?: { left: number; right: number }
): NameplatePlacement {
  const { offset, anchorX, anchorY } = labelAnchor(player, camera)
  const world = offset.add(
    new Vector3(player.position.x, TERRAIN.players, player.position.z)
  )
  const viewZ = world.clone().applyMatrix4(camera.matrixWorldInverse).z
  const ndc = world.project(camera)
  const label = nameplateLabel(player)
  const box =
    measuredSize ??
    (player.emptyPosition === true
      ? { width: EMPTY_POSITION_SIZE, height: EMPTY_POSITION_SIZE }
      : nameplateSize(label))
  // Keep edge positions fully tappable on the narrow scoring field.
  const x = (ndc.x * 0.5 + 0.5) * width
  const y = (0.5 - ndc.y * 0.5) * height
  const fitted =
    cardBottom != null && player.label === 'C' && player.team === 'defense'
  const faceWidth =
    fitted && cardInterval != null
      ? Math.min(box.width, Math.max(0, cardInterval.right - cardInterval.left))
      : box.width
  const edgeInset = EMPTY_POSITION_SIZE / 2 + 2
  return {
    id: player.id,
    position: player.label,
    name: label.name,
    number: label.number,
    team: player.team,
    uniformSide: player.uniformSide,
    emptyPosition: player.emptyPosition,
    x:
      fitted && cardInterval != null
        ? Math.max(
            cardInterval.left + faceWidth / 2,
            Math.min(cardInterval.right - faceWidth / 2, x)
          )
        : player.emptyPosition === true
          ? Math.max(edgeInset, Math.min(width - edgeInset, x))
          : x,
    y:
      player.emptyPosition === true
        ? Math.max(edgeInset, Math.min(height - edgeInset, y))
        : y,
    anchorX,
    anchorY: fitted ? 1 : anchorY,
    ...(fitted ? { y: cardBottom, fitted: true } : {}),
    width: faceWidth,
    height: box.height,
    visible: viewZ < -camera.near && ndc.z >= -1 && ndc.z <= 1
  }
}
export function nameplateContains(
  player: FieldPlayer,
  camera: PerspectiveCamera,
  width: number,
  height: number,
  x: number,
  y: number,
  cardBottom?: number,
  cardInterval?: { left: number; right: number }
): boolean {
  if (player.suppressed === true || !hasPlayerLabel(player)) return false
  const plate = projectPlayerLabel(
    player,
    camera,
    width,
    height,
    cardBottom,
    undefined,
    cardInterval
  )
  if (!plate.visible) return false
  const left = plate.x - plate.anchorX * plate.width
  const top = plate.y - plate.anchorY * plate.height
  return (
    x >= left && x <= left + plate.width && y >= top && y <= top + plate.height
  )
}

/**
 * The key each player's figure is drawn under, in order: a fielder's
 * position (`defense:C`), so whoever fields there next takes that figure in
 * place, and anyone else's id. A swap of home and away changes every
 * fielder; made again, their figures, meshes and numbers took most of a
 * quarter of a second on a phone before the new side was drawn. A figure
 * keeps nothing of its own player: where he stands and how he moves are on
 * the player.
 */
export function figureKeys(players: readonly FieldPlayer[]): string[] {
  const taken = new Set<string>()
  return players.map(player => {
    const slot = `defense:${player.label}`
    if (player.team !== 'defense' || player.label === '' || taken.has(slot))
      return player.id
    taken.add(slot)
    return slot
  })
}
