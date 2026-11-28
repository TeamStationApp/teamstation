import { PerspectiveCamera, Vector3 } from 'three'

import {
  applyFieldCamera,
  SCOREBOARD_SCALE,
  SCOREBOARD_Y,
  SCOREBOARD_Z,
  SCORING_BOTTOM_EXTENSION,
  SCORING_CAMERA
} from '../../../src/app/field/cameraModel'
import { BASES, createPlayers } from '../../../src/app/field/fieldModel'
import { FIELD_EDGE_GAP } from '../../../src/app/field/fieldSafeArea'
import {
  BOARD_HEIGHT,
  BOARD_WIDTH,
  COUNT_LAMP_X,
  COUNT_LAMP_Y
} from '../../../src/app/field/scoreboardTexture'
import { scoringFrame } from '../../../src/app/field/scoringFrame'
import { NOTICE_TEXT_AREA } from '../../../src/app/scoring/scoringControlStyle'
import type { Node } from './scorerSheets'

export interface FieldRect {
  x: number
  y: number
  width: number
  height: number
}

interface FieldPoint {
  x: number
  y: number
}
export interface RunnerGeometry {
  rect: FieldRect
  base: (index: number, y?: number) => FieldPoint
  fielder: (position: string, y?: number) => FieldPoint
}

function bounds(nodes: Node[], id: string): FieldRect {
  const rect = nodes.find(node => node.id?.split('/').pop() === id)?.bounds
  if (rect == null || rect.width <= 0 || rect.height <= 0)
    throw new Error(`No bounds for ${id}`)
  return rect
}

/** The native scene has no DOM camera. Rebuild its projection from the
 * field, header and notice strip measured through Mason on this phone. */
export function nativeRunnerGeometry(
  nodes: Node[],
  platform: 'ios' | 'android'
): RunnerGeometry & { outLamps: FieldPoint[] } {
  const screen = bounds(nodes, 'baseball-screen')
  const rect = bounds(nodes, 'scoring-field-holder')
  const strip = bounds(nodes, 'scoring-notice-strip')
  const menu = nodes.find(node =>
    [node.text, node.accessibilityText, node.id].includes('Open scoring menu')
  )?.bounds
  if (menu == null) throw new Error('No scoring menu bounds')
  const top = Math.max(FIELD_EDGE_GAP, menu.y - rect.y)
  const frame = scoringFrame({
    width: screen.width,
    height: screen.height,
    platform,
    insets: {
      top,
      bottom: Math.max(0, strip.height - NOTICE_TEXT_AREA),
      left: 0,
      right: 0
    }
  })
  const camera = new PerspectiveCamera()
  applyFieldCamera(camera, {
    view: 'home',
    width: rect.width,
    height: rect.height,
    zoom: SCORING_CAMERA.zoom,
    tilt: SCORING_CAMERA.cameraTilt,
    heightOffset: SCORING_CAMERA.cameraHeight,
    bottomExtension: SCORING_BOTTOM_EXTENSION,
    frame: frame.camera
  })
  const project = (x: number, z: number, y: number): FieldPoint => {
    const v = new Vector3(x, y, z).project(camera)
    return {
      x: rect.x + ((v.x + 1) * rect.width) / 2,
      y: rect.y + ((1 - v.y) * rect.height) / 2
    }
  }
  const players = createPlayers()
  return {
    rect,
    outLamps: COUNT_LAMP_X.slice(0, 2).map(x =>
      project(
        (x / BOARD_WIDTH - 0.5) * 64 * SCOREBOARD_SCALE,
        SCOREBOARD_Z + 1.02 * SCOREBOARD_SCALE,
        SCOREBOARD_Y +
          (0.5 - COUNT_LAMP_Y[2] / BOARD_HEIGHT) * 16 * SCOREBOARD_SCALE
      )
    ),
    base(index: number, y = 3) {
      const base = BASES[index]
      return project(base.x, base.z, y)
    },
    fielder(position: string, y = 5) {
      const player = players.find(p => p.id === position)
      if (player == null) throw new Error(`Unknown fielder ${position}`)
      return project(player.position.x, player.position.z, y)
    }
  }
}
