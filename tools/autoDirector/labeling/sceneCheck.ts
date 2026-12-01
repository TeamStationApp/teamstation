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

export function sceneCheck(
  label: SceneLabel,
  game: SceneGame | null | undefined
): Broken[] {
  const phase = label.scene.phase
  const with_ = (test: (box: SceneBox) => boolean): number[] =>
    label.boxes.filter(test).map(box => box.n)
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
