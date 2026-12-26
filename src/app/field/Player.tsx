/* eslint-disable react/no-unknown-property -- React Three Fiber elements describe Three.js objects, not HTML. */
import { useFrame, useThree } from '@react-three/fiber'
import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { type Group, type Material, Mesh, type Texture } from 'three'

import { AthleteRig } from './AthleteRig'
import { BattingPose, DroppedBat } from './BattingPose'
import {
  advancePlayerFrame,
  advancingMotion,
  type FieldPlayer,
  onHisWay,
  takeUp
} from './fieldModel'
import { fieldPalette as p } from './fieldPalette'
import type { FigureMotion } from './figureMotion'
import { makePlayerLabel } from './playerLabels'
import { PLAYER_SCALE } from './playerPresentation'
import { uniformColor } from './teamUniform'
import { TERRAIN } from './terrain'

function Part({
  position,
  size,
  color,
  rounded = false,
  map
}: {
  position: [number, number, number]
  size: [number, number, number]
  color: string
  rounded?: boolean
  map?: Texture
}): React.ReactElement {
  return (
    <mesh position={position} scale={size}>
      {rounded ? (
        <sphereGeometry args={[0.5, 10, 8]} />
      ) : (
        <boxGeometry args={[1, 1, 1]} />
      )}
      <meshStandardMaterial color={color} map={map} roughness={0.85} />
    </mesh>
  )
}

interface Painted {
  opacity: number
  transparent: boolean
}
/** A figure's strength once it has turned translucent. */
const DIMMED = 0.5

/**
 * Draws everything under `root` at `strength` of its own opacity, and his
 * number, which a translucent figure does not wear, at `number` of it.
 * `own` keeps what each material was before, until it is whole again.
 */
function paint(
  root: Group,
  own: Map<Material, Painted>,
  strength: number,
  number: number
): void {
  root.traverse(object => {
    if (!(object instanceof Mesh)) return
    const share = object.name === 'jersey-number' ? number : strength
    for (const material of [object.material].flat() as Material[]) {
      const was = own.get(material) ?? {
        opacity: material.opacity,
        transparent: material.transparent
      }
      if (share < 1) own.set(material, was)
      else own.delete(material)
      material.opacity = was.opacity * share
      const transparent = share < 1 || was.transparent
      if (material.transparent === transparent) continue
      material.transparent = transparent
      material.needsUpdate = true
    }
  })
}

/** Procedural articulated players: all geometry and animation also work in R3F/native. */
export function Player({
  player,
  selected,
  fabric,
  onMovementComplete,
  paused = false,
  activeMotionTime = false,
  motion: figureMotion,
  figure = player.id,
  leaving = false
}: {
  player: FieldPlayer
  /** Draws him on his way when he comes, goes or changes places at once. */
  motion?: FigureMotion
  /** The key `motion` knows this figure by. */
  figure?: string
  /** Off the field and fading out: nothing finds him by name. */
  leaving?: boolean
  selected: boolean
  paused?: boolean
  /** Let a continuing commanded movement use the whole elapsed frame time. */
  activeMotionTime?: boolean
  fabric?: Texture
  onMovementComplete?: (id: string, generation: number) => void
}): React.ReactElement {
  const batting = player.batting === true
  const invalidate = useThree(state => state.invalidate)
  // Made again only when the number shown changes: the pitch presentation
  // hands over players whose `suppressed` is unset rather than false, and
  // keying on the flag itself made every player's number again, with its
  // upload and its shader, on every pitch.
  const shownJersey =
    player.jersey === '' || (player.suppressed === true && figureMotion == null)
      ? null
      : player.jersey
  const labels = useMemo(
    () => ({
      jersey: shownJersey == null ? null : makePlayerLabel(shownJersey)
    }),
    [shownJersey]
  )
  useEffect(
    () => () => {
      labels.jersey?.dispose()
    },
    [labels]
  )
  const root = useRef<Group>(null)
  const body = useRef<Group>(null)
  const leftArm = useRef<Group>(null)
  const rightArm = useRef<Group>(null)
  const batPose = useRef<Group>(null)
  const leftLeg = useRef<Group>(null)
  const rightLeg = useRef<Group>(null)
  const target = useRef<Mesh>(null)
  const [parts] = useState<PlayerParts>(() => ({
    root,
    body,
    leftArm,
    rightArm,
    batPose,
    leftLeg,
    rightLeg,
    target
  }))
  const [own] = useState(() => new Map<Material, Painted>())
  /** How he was last painted: '' while he has a part that is not. */
  const painted = useRef('')
  // Without a motion to ease it, he is as he is asked to be at once.
  useEffect(() => {
    if (root.current != null && figureMotion == null)
      paint(root.current, own, player.suppressed === true ? DIMMED : 1, 1)
    invalidate()
  }, [player.suppressed, figureMotion, own, invalidate])
  const shirt = uniformColor(player)
  const moving = useRef(false)
  const motionId = player.motion?.id
  const generation = player.motion?.generation
  useLayoutEffect(() => {
    // A new command or a pause can start and end between drawn frames.
    moving.current = false
    if (!paused && motionId != null) invalidate()
  }, [motionId, generation, paused, invalidate])
  useFrame((_, dt) => {
    const motion = paused ? undefined : advancingMotion(player)
    let arrived = false
    if (!paused) {
      arrived = advancePlayerFrame(player, dt, motion != null && moving.current)
      if (arrived && motion != null)
        onMovementComplete?.(motion.id, motion.generation)
      // A first frame with a zero delta still needs another frame to move.
      if (
        player.speed > 0 ||
        (motion != null && !arrived) ||
        (player.pose?.run == null && onHisWay(player))
      )
        invalidate()
    }
    // Only a frame that leaves the command unfinished continues it.
    moving.current = activeMotionTime && motion != null && !arrived
    if (root.current == null || body.current == null) return
    const look = figureMotion?.look(figure, player)
    root.current.position.set(
      look?.x ?? player.position.x,
      TERRAIN.players,
      look?.z ?? player.position.z
    )
    if (look != null) {
      const strength = look.shown * (1 - (1 - DIMMED) * look.dimmed)
      const number = look.shown * (1 - look.dimmed)
      const key = `${strength} ${number}`
      if (key !== painted.current) paint(root.current, own, strength, number)
      painted.current = key
    }
    body.current.visible = player.pose?.athlete == null
    body.current.rotation.y = player.heading
    const running = player.pose?.run ?? Math.min(1, player.speed / 5)
    const swing = Math.sin(player.stride) * 0.8 * running
    if (leftArm.current != null) leftArm.current.rotation.x = swing
    if (rightArm.current != null) rightArm.current.rotation.x = -swing
    if (leftLeg.current != null) leftLeg.current.rotation.x = -swing
    if (rightLeg.current != null) rightLeg.current.rotation.x = swing
    body.current.position.y = batting
      ? -0.09
      : Math.abs(Math.cos(player.stride)) * 0.13 * running
    body.current.rotation.x = running * 0.12
    if (player.pose != null) {
      const {
        windup,
        catch: catching,
        throwSide,
        swing: batSwing
      } = player.pose
      const throwingArm = throwSide === 'R' ? rightArm.current : leftArm.current
      if (throwingArm != null) throwingArm.rotation.x -= windup * 2.7
      if (leftArm.current != null) leftArm.current.rotation.x -= catching * 0.8
      body.current.rotation.x -= windup * 0.18
      if (batPose.current != null) {
        batPose.current.rotation.y = batSwing * 0.4
        const bat = batPose.current.getObjectByName('held-bat')
        if (bat != null) {
          bat.rotation.x = -1.4 * batSwing
          bat.rotation.z = 0.35 * (1 - batSwing)
        }
      }
    } else if (batPose.current != null) {
      batPose.current.rotation.y = 0
      const bat = batPose.current.getObjectByName('held-bat')
      if (bat != null) {
        bat.rotation.x = 0
        bat.rotation.z = 0.35
      }
    }
    if (target.current != null) {
      target.current.position.set(
        player.target.x,
        TERRAIN.players + 0.03,
        player.target.z
      )
      target.current.visible = selected && player.speed > 0.1
    }
  })
  // The player's position, pose and motion move him from frame to frame
  // (`useFrame` above, and the rig's); his body is drawn again only when
  // what it is made of changes. Reconciling every player's forty-odd parts on
  // each change of the field cost a phone about 15 ms of the frame a pitch
  // starts on.
  const latest = useRef(player)
  latest.current = player
  const x = player.position.x
  const z = player.position.z
  const placed = useRef({ x, z })
  const drawn = useRef<FieldPlayer | undefined>(undefined)
  useLayoutEffect(() => {
    takeUp(player, drawn.current)
    drawn.current = player
  }, [player])
  useLayoutEffect(() => {
    if (placed.current.x === x && placed.current.z === z) return
    placed.current = { x, z }
    const { position } = latest.current
    root.current?.position.set(position.x, TERRAIN.players, position.z)
    invalidate()
  }, [x, z, invalidate])
  // A standing player given somewhere else to be needs a frame to set off.
  const targetX = player.target.x
  const targetZ = player.target.z
  useLayoutEffect(() => {
    const { position } = latest.current
    if (!paused && (position.x !== targetX || position.z !== targetZ))
      invalidate()
  }, [targetX, targetZ, paused, invalidate])
  return (
    <PlayerBody
      name={leaving ? `leaving-${player.id}` : `player-${player.id}`}
      start={placed.current}
      shirt={shirt}
      fabric={fabric}
      jersey={labels.jersey}
      batting={batting}
      batSide={player.batSide}
      team={player.team}
      hasBall={player.hasBall === true}
      receivingBall={player.receivingBall === true}
      selected={selected}
      droppedX={player.droppedBat?.x}
      droppedZ={player.droppedBat?.z}
      droppedHeading={player.droppedBat?.heading}
      source={latest}
      parts={parts}
      painted={painted}
    />
  )
}

interface PlayerParts {
  root: React.RefObject<Group | null>
  body: React.RefObject<Group | null>
  leftArm: React.RefObject<Group | null>
  rightArm: React.RefObject<Group | null>
  batPose: React.RefObject<Group | null>
  leftLeg: React.RefObject<Group | null>
  rightLeg: React.RefObject<Group | null>
  target: React.RefObject<Mesh | null>
}

interface PlayerBodyProps {
  name: string
  /** Where he stood when first drawn; `Player` moves him from there. */
  start: { x: number; z: number }
  shirt: string
  fabric?: Texture
  jersey: Texture | null
  batting: boolean
  batSide?: FieldPlayer['batSide']
  team: FieldPlayer['team']
  hasBall: boolean
  receivingBall: boolean
  selected: boolean
  droppedX?: number
  droppedZ?: number
  droppedHeading?: number
  source: { current: FieldPlayer }
  parts: PlayerParts
  /** Emptied as his parts are drawn: a new one is painted as the rest are. */
  painted: { current: string }
}

/** Everything but where he stands: `start` is read only when first drawn. */
function samePlayerBody(a: PlayerBodyProps, b: PlayerBodyProps): boolean {
  for (const key of Object.keys(a) as Array<keyof PlayerBodyProps>)
    if (key !== 'start' && a[key] !== b[key]) return false
  return true
}

const PlayerBody = React.memo(function PlayerBody({
  name,
  start,
  shirt,
  fabric,
  jersey,
  batting,
  batSide,
  team,
  hasBall,
  receivingBall,
  selected,
  droppedX,
  droppedZ,
  droppedHeading,
  source,
  parts,
  painted
}: PlayerBodyProps): React.ReactElement {
  useLayoutEffect(() => {
    painted.current = ''
  })
  const { root, body, leftArm, rightArm, batPose, leftLeg, rightLeg, target } =
    parts
  const droppedBat =
    droppedX == null || droppedZ == null || droppedHeading == null
      ? null
      : { x: droppedX, z: droppedZ, heading: droppedHeading }
  return (
    <>
      <group
        name={name}
        ref={root}
        position={[start.x, TERRAIN.players, start.z]}
      >
        {(hasBall || receivingBall) &&
          [0, 1, 2, 3].map(index => (
            <mesh
              key={`possession-${index}`}
              name={receivingBall ? 'receiving-ring' : 'possession-ring'}
              rotation={[-Math.PI / 2, 0, 0]}
              position={[0, 0.04 + index * 0.003, 0]}
            >
              <ringGeometry args={[2 + index, 2.35 + index, 48]} />
              <meshBasicMaterial
                color="#ffffff"
                transparent
                opacity={1 - index * 0.17}
                depthWrite={false}
              />
            </mesh>
          ))}
        {selected &&
          [0, 1, 2, 3].map(index => (
            <mesh
              key={index}
              name="active-grab-ring"
              rotation={[-Math.PI / 2, 0, 0]}
              position={[0, 0.02 + index * 0.002, 0]}
            >
              <ringGeometry args={[1.3 + index, 2.3 + index, 48]} />
              <meshBasicMaterial
                color={p.selection}
                transparent
                opacity={0.15 + index * 0.2}
                depthWrite={false}
              />
            </mesh>
          ))}
        <AthleteRig source={source} shirt={shirt} jersey={jersey} />
        <group ref={body} scale={[PLAYER_SCALE, PLAYER_SCALE, PLAYER_SCALE]}>
          <mesh
            name="jersey-torso"
            position={[0, 1.57, 0]}
            scale={[1, 1, 0.62]}
          >
            <cylinderGeometry args={[0.43, 0.33, 0.97, 10]} />
            <meshStandardMaterial color={shirt} map={fabric} roughness={0.85} />
          </mesh>
          {jersey != null &&
            [-1, 1].map(side => (
              <mesh
                key={side}
                name="jersey-number"
                position={[0, 1.63, side * 0.32]}
                rotation={[0, side === -1 ? Math.PI : 0, 0]}
              >
                <planeGeometry args={[0.6, 0.65]} />
                <meshBasicMaterial
                  map={jersey}
                  transparent
                  alphaTest={0.1}
                  polygonOffset
                  polygonOffsetFactor={-2}
                  polygonOffsetUnits={-2}
                  depthWrite={false}
                  toneMapped={false}
                />
              </mesh>
            ))}
          <Part
            position={[0, 1.08, 0]}
            size={[0.82, 0.16, 0.5]}
            color={p.shoes}
          />
          <group rotation={[0, batting ? Math.PI / 2 : 0, 0]}>
            <mesh position={[0, 2.34, 0]}>
              <sphereGeometry args={[0.35, 12, 10]} />
              <meshStandardMaterial color={p.skin} />
            </mesh>
            <mesh position={[0, 2.52, 0]}>
              <sphereGeometry
                args={[0.37, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2]}
              />
              <meshStandardMaterial color={shirt} />
            </mesh>
            <Part
              position={[0, 2.51, 0.27]}
              size={[0.65, 0.09, 0.45]}
              color={shirt}
            />
          </group>
          {batting && (
            <group ref={batPose} scale={[batSide === 'L' ? -1 : 1, 1, 1]}>
              <BattingPose />
            </group>
          )}
          <group visible={!batting}>
            <group ref={leftArm} position={[-0.56, 1.93, 0]}>
              <Part
                position={[0, -0.22, 0]}
                size={[0.36, 0.6, 0.4]}
                rounded
                map={fabric}
                color={shirt}
              />
              <Part
                position={[0, -0.6, 0.13]}
                size={[0.29, 0.5, 0.29]}
                rounded
                color={p.skin}
              />
              {team === 'defense' && (
                <Part
                  position={[0, -0.84, 0.17]}
                  size={[0.5, 0.4, 0.45]}
                  rounded
                  color={p.dirt}
                />
              )}
            </group>
            <group ref={rightArm} position={[0.56, 1.93, 0]}>
              {hasBall && (
                <mesh name="possession-ball" position={[0, -0.84, 0.17]}>
                  <sphereGeometry args={[0.25, 12, 8]} />
                  <meshStandardMaterial color="#fff7de" />
                </mesh>
              )}
              <Part
                position={[0, -0.22, 0]}
                size={[0.36, 0.6, 0.4]}
                rounded
                map={fabric}
                color={shirt}
              />
              <Part
                position={[0, -0.6, 0.13]}
                size={[0.29, 0.5, 0.29]}
                rounded
                color={p.skin}
              />
            </group>
          </group>
          <group
            ref={leftLeg}
            position={[batting ? -0.38 : -0.23, 1.02, 0]}
            rotation={[0, 0, batting ? -0.1 : 0]}
          >
            <Part
              position={[0, -0.42, 0]}
              size={[0.4, 1.02, 0.43]}
              rounded
              map={fabric}
              color={p.pants}
            />
            <Part
              position={[0, -0.9, 0.12]}
              size={[0.43, 0.27, 0.68]}
              rounded
              color={p.shoes}
            />
          </group>
          <group
            ref={rightLeg}
            position={[batting ? 0.38 : 0.23, 1.02, 0]}
            rotation={[0, 0, batting ? 0.1 : 0]}
          >
            <Part
              position={[0, -0.42, 0]}
              size={[0.4, 1.02, 0.43]}
              rounded
              map={fabric}
              color={p.pants}
            />
            <Part
              position={[0, -0.9, 0.12]}
              size={[0.43, 0.27, 0.68]}
              rounded
              color={p.shoes}
            />
          </group>
        </group>
      </group>
      {droppedBat != null && <DroppedBat {...droppedBat} />}
      <mesh ref={target} visible={false} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.8, 1.1, 24]} />
        <meshBasicMaterial color={p.selection} />
      </mesh>
    </>
  )
}, samePlayerBody)
