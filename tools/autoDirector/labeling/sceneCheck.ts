/**
 * The scene rules a frame's labels must keep, checked in code.
 *
 * The labeler is told these rules (`scene-context.md`, section 4), but a
 * frame that still breaks one has a box named wrong, so its boxes go to the
 * panel. Each broken rule names the boxes it involves.
 */

export interface SceneBox {
  n: number
  label: string
  gameBall?: boolean
  /** The detector's box, when known: doubles are merged before counting. */
  xyxy?: number[]
}

export interface SceneLabel {
  scene: { phase: string }
  boxes: SceneBox[]
}

/** The part of an item's scorebook state the rules read. */
export interface SceneGame {
  runnersOn?: number[]
}

export interface Broken {
  rule: string
  boxes: number[]
}

const LIVE = new Set(['set', 'pitch', 'inPlay', 'playAtBase', 'dead'])
const DEFENSE = new Set(['pitcher', 'catcher', 'fielder'])
/** Nine defenders, or ten where youth leagues play four outfielders. */
export const MAX_DEFENDERS = 10
/** A box this much inside a larger box of the same label is the same thing (as the export merges them). */
export const INSIDE = 0.8

function insideShare(small: number[], large: number[]): number {
  const w = Math.min(small[2], large[2]) - Math.max(small[0], large[0])
  const h = Math.min(small[3], large[3]) - Math.max(small[1], large[1])
  const area = (small[2] - small[0]) * (small[3] - small[1])
  return w <= 0 || h <= 0 || area <= 0 ? 0 : (w * h) / area
}

/**
 * The boxes with doubles dropped: the detector sometimes boxes one person
 * twice, a part inside the whole, and the labeler rightly names both alike.
 */
export function merged(boxes: SceneBox[]): SceneBox[] {
  const area = (box: SceneBox): number =>
    box.xyxy == null ? 0 : (box.xyxy[2] - box.xyxy[0]) * (box.xyxy[3] - box.xyxy[1])
  const kept: SceneBox[] = []
  for (const box of [...boxes].sort((a, b) => area(b) - area(a))) {
    const double = kept.some(
      other =>
        other.label === box.label &&
        box.xyxy != null &&
        other.xyxy != null &&
        insideShare(box.xyxy, other.xyxy) >= INSIDE
    )
    if (!double) kept.push(box)
  }
  return boxes.filter(box => kept.includes(box))
}

export function sceneCheck(
  label: SceneLabel,
  game: SceneGame | null | undefined
): Broken[] {
  const phase = label.scene.phase
  const boxes = merged(label.boxes)
  const with_ = (test: (box: SceneBox) => boolean): number[] =>
    boxes.filter(test).map(box => box.n)
  const broken: Broken[] = []
  const add = (rule: string, boxes: number[]): void => {
    if (boxes.length > 0) broken.push({ rule, boxes })
  }
  for (const role of ['pitcher', 'catcher', 'batter']) {
    const found = with_(box => box.label === role)
    if (found.length > 1) add(`two or more ${role}s`, found)
  }
  if (
    (phase === 'set' || phase === 'pitch') &&
    game != null &&
    (game.runnersOn ?? []).length === 0
  ) {
    add(
      `a runner in ${phase} with nobody on base`,
      with_(box => box.label === 'runner')
    )
  }
  if (phase === 'inPlay')
    add('a batter in inPlay', with_(box => box.label === 'batter'))
  const defenders = with_(box => DEFENSE.has(box.label))
  if (defenders.length > MAX_DEFENDERS)
    add(`${defenders.length} defenders`, defenders)
  const gameBalls = with_(box => box.label === 'ball' && box.gameBall === true)
  if (!LIVE.has(phase)) add(`a game ball in ${phase}`, gameBalls)
  else if (gameBalls.length > 1) add(`two game balls in ${phase}`, gameBalls)
  if (phase === 'warmup')
    add('an umpire in warmup', with_(box => box.label === 'umpire'))
  return broken
}
