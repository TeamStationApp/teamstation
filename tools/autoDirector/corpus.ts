import { slotOf, type VideoRow } from '../../src/server/dev/auditVideos'
import { videoPrefix } from '../../src/server/media/videoPrefix'
import type { DoApi } from './doApi'

/**
 * The training corpus: which games, which of their angles, and where each
 * angle's objects are.
 *
 * Only the cameras are angles — first, third and home (`mound` is home under
 * its older name). The primary output is left out because a person already
 * cut it, and training on it would teach the model that person's cuts as if
 * they were a camera; the live recording and the composite are not angles at
 * all. `slotOf` is the audit's own classifier, so the corpus and the audit can
 * never disagree about which video is which.
 *
 * The manifest carries each angle's object prefix, and a prefix with a secret
 * is the read capability for that video's media. The file is written mode
 * 0600 and never logged; the report below names games and counts, nothing
 * that opens a video.
 */

export const ANGLE_SLOTS = ['first', 'third', 'home'] as const
export type AngleSlot = (typeof ANGLE_SLOTS)[number]
export type Split = 'train' | 'validation' | 'test'

export const MAX_GAMES = 30
export const MIN_GAMES = 20
export const TEST_THREE = 2
export const TEST_TWO = 2
export const VALIDATION_GAMES = 4

/** What the read-only query returns for each visible video with a game. */
export interface SourceRow {
  id: string
  title: string
  kind: string
  status: string
  num_cameras: number
  start_at_source: string | null
  duration_sec: number | null
  start_at: string | null
  sync_offset_sec: number
  storage: string
  space_secret: string | null
  game_id: string
}

export interface Angle {
  videoId: string
  slot: AngleSlot
  startAt: string
  syncOffsetSec: number
  durationSec: number
  prefix: string
}

export interface Game {
  gameId: string
  split: Split
  angles: Angle[]
}

export interface Manifest {
  createdAt: string
  seed: number
  games: Game[]
  skipped: Record<string, number>
}

/**
 * One SELECT, run with `default_transaction_read_only` so that nothing it is
 * part of can write. `json_agg` keeps the answer one line of JSON.
 */
export const MANIFEST_SQL = [
  'select coalesce(json_agg(row_to_json(t)), $$[]$$::json) from (',
  'select v.id, v.title, v.kind, v.status, v.num_cameras, v.start_at_source,',
  'v.duration_sec, v.start_at, v.sync_offset_sec, v.storage, v.space_secret,',
  'v.game_id',
  'from videos v',
  'where not v.hidden and v.game_id is not null',
  'order by v.game_id, v.title',
  ') t'
].join(' ')

function bump(counts: Record<string, number>, key: string): void {
  counts[key] = (counts[key] ?? 0) + 1
}

/**
 * Each game's kept angles, and a count of everything left out and why. A
 * game with the same camera twice keeps the longer recording of it.
 */
export function anglesByGame(rows: SourceRow[]): {
  games: Map<string, Angle[]>
  skipped: Record<string, number>
} {
  const games = new Map<string, Angle[]>()
  const skipped: Record<string, number> = {}
  for (const row of rows) {
    const video: VideoRow = {
      id: row.id,
      title: row.title,
      kind: row.kind,
      status: row.status,
      numCameras: row.num_cameras,
      startAtSource: row.start_at_source,
      durationSec: row.duration_sec,
      startAt: row.start_at == null ? null : new Date(row.start_at)
    }
    const { slot } = slotOf(video)
    if (!(ANGLE_SLOTS as readonly string[]).includes(slot)) {
      bump(skipped, `slot ${slot}`)
      continue
    }
    if (row.storage !== 'spaces') {
      bump(skipped, `angle on ${row.storage}`)
      continue
    }
    if (
      row.status !== 'ready' ||
      row.start_at == null ||
      row.duration_sec == null
    ) {
      bump(skipped, 'angle not ready or without a start')
      continue
    }
    const angle: Angle = {
      videoId: row.id,
      slot: slot as AngleSlot,
      startAt: new Date(row.start_at).toISOString(),
      syncOffsetSec: row.sync_offset_sec,
      durationSec: row.duration_sec,
      prefix: videoPrefix({ id: row.id, spaceSecret: row.space_secret })
    }
    const angles = games.get(row.game_id) ?? []
    const same = angles.findIndex(one => one.slot === angle.slot)
    if (same >= 0) {
      bump(skipped, 'duplicate camera')
      if (angles[same].durationSec < angle.durationSec) angles[same] = angle
    } else {
      angles.push(angle)
    }
    games.set(row.game_id, angles)
  }
  for (const angles of games.values()) {
    angles.sort(
      (a, b) => ANGLE_SLOTS.indexOf(a.slot) - ANGLE_SLOTS.indexOf(b.slot)
    )
  }
  return { games, skipped }
}

/** A small seeded generator, so the same seed always makes the same split. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffled<T>(items: T[], random: () => number): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/**
 * The games and their split, by game so that no game's angles are on both
 * sides of it. Test holds two games of each angle count, so the preview shows
 * both layouts; validation holds three-angle games; train takes the rest, up
 * to the cap.
 */
export function splitGames(
  games: Map<string, Angle[]>,
  seed: number,
  max = MAX_GAMES
): Game[] {
  const random = seeded(seed)
  const eligible = shuffled(
    [...games.entries()]
      .filter(([, angles]) => angles.length >= 2)
      .sort(([a], [b]) => a.localeCompare(b)),
    random
  )
  if (eligible.length < MIN_GAMES) {
    throw new Error(
      `only ${eligible.length} games have two or more camera angles; ` +
        `training needs at least ${MIN_GAMES}`
    )
  }
  const three = eligible.filter(([, angles]) => angles.length === 3)
  const two = eligible.filter(([, angles]) => angles.length === 2)
  const test = [...two.slice(0, TEST_TWO), ...three.slice(0, TEST_THREE)]
  // With fewer two-angle games than wanted, three-angle ones fill test.
  for (const one of three.slice(TEST_THREE)) {
    if (test.length >= TEST_TWO + TEST_THREE) break
    test.push(one)
  }
  const taken = new Set(test.map(([id]) => id))
  const validation = three
    .filter(([id]) => !taken.has(id))
    .slice(0, VALIDATION_GAMES)
  for (const [id] of validation) taken.add(id)
  const train = eligible
    .filter(([id]) => !taken.has(id))
    .slice(0, max - test.length - validation.length)

  const game =
    (split: Split) =>
    ([gameId, angles]: [string, Angle[]]): Game => ({
      gameId,
      split,
      angles
    })
  return [
    ...test.map(game('test')),
    ...validation.map(game('validation')),
    ...train.map(game('train'))
  ]
}

export function buildManifest(
  rows: SourceRow[],
  seed: number,
  now: Date,
  max = MAX_GAMES
): Manifest {
  const { games, skipped } = anglesByGame(rows)
  return {
    createdAt: now.toISOString(),
    seed,
    games: splitGames(games, seed, max),
    skipped
  }
}

/**
 * An existing corpus with games taken out and named games put in, each in the
 * split it is given. The other games keep their splits and angles, so their
 * samples, frames and labels stay valid; only an angle's storage prefix is
 * taken from the query, because production moves media and rotates secrets.
 * A game put in must be eligible in the same query rows: two or more kept
 * angles stored in Spaces.
 */
export function editManifest(
  base: Manifest,
  rows: SourceRow[],
  add: Array<{ gameId: string; split: Split }>,
  drop: string[],
  now: Date
): Manifest {
  const { games } = anglesByGame(rows)
  const gone = new Set(drop)
  const prefixes = new Map(
    [...games.values()].flat().map(angle => [angle.videoId, angle.prefix])
  )
  const kept = base.games
    .filter(one => !gone.has(one.gameId))
    .map(one => ({
      ...one,
      angles: one.angles.map(angle => ({
        ...angle,
        prefix: prefixes.get(angle.videoId) ?? angle.prefix
      }))
    }))
  for (const { gameId, split } of add) {
    if (kept.some(one => one.gameId === gameId))
      throw new Error(`${gameId} is already in the corpus`)
    const angles = games.get(gameId) ?? []
    if (angles.length < 2)
      throw new Error(
        `${gameId} has ${angles.length} usable angle(s); it needs two or more`
      )
    kept.push({ gameId, split, angles })
  }
  return { ...base, createdAt: now.toISOString(), games: kept }
}

/** What may be shown and logged: counts and game ids, never a prefix. */
export function report(manifest: Manifest): string {
  const lines = [
    `corpus of ${manifest.games.length} games (seed ${manifest.seed})`
  ]
  for (const split of ['train', 'validation', 'test'] as const) {
    const games = manifest.games.filter(one => one.split === split)
    const angles = games.reduce((sum, one) => sum + one.angles.length, 0)
    const hours = games.reduce(
      (sum, one) => sum + one.angles.reduce((s, a) => s + a.durationSec, 0),
      0
    )
    const byCount = [2, 3]
      .map(
        n => `${games.filter(one => one.angles.length === n).length}×${n}-angle`
      )
      .join(', ')
    lines.push(
      `${split}: ${games.length} games (${byCount}), ${angles} angles, ` +
        `${(hours / 3600).toFixed(1)} angle-hours`
    )
  }
  for (const game of manifest.games.filter(one => one.split === 'test')) {
    lines.push(
      `test game ${game.gameId}: ${game.angles.map(a => a.slot).join(', ')}`
    )
  }
  const skipped = Object.entries(manifest.skipped).sort(([a], [b]) =>
    a.localeCompare(b)
  )
  for (const [why, count] of skipped) lines.push(`skipped ${count}: ${why}`)
  return lines.join('\n')
}

/** The rows the query printed: one line of JSON, or an error naming what came back. */
export function parseRows(output: string): SourceRow[] {
  const text = output.trim()
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(
      `the manifest query did not answer JSON (${text.slice(0, 80)})`
    )
  }
  if (!Array.isArray(parsed))
    throw new Error('the manifest query did not answer a list')
  return parsed as SourceRow[]
}

/** The remote command: psql, read-only, with the URL from the deployed config. */
export function manifestCommand(configPath: string): string {
  if (!/^[A-Za-z0-9_./-]+$/.test(configPath)) {
    throw new Error(`refusing config path ${JSON.stringify(configPath)}`)
  }
  return [
    `PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=60000'`,
    `psql "$(jq -r .databaseUrl ${configPath})" -At -v ON_ERROR_STOP=1`,
    `-c '${MANIFEST_SQL.replace(/'/g, `'\\''`)}'`
  ].join(' ')
}

export interface SpacesKey {
  name: string
  accessKey: string
  secretKey: string
  bucket: string
}

/** A Spaces key that can read one bucket and do nothing else. */
export async function createReadKey(
  api: DoApi,
  bucket: string,
  now: Date
): Promise<SpacesKey> {
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) {
    throw new Error(`refusing bucket name ${JSON.stringify(bucket)}`)
  }
  const name = `autodirector-read-${Math.floor(now.getTime() / 1000)}`
  const { key } = await api.post<{
    key: { name: string; access_key: string; secret_key: string }
  }>('/spaces/keys', { name, grants: [{ bucket, permission: 'read' }] })
  return {
    name: key.name,
    accessKey: key.access_key,
    secretKey: key.secret_key,
    bucket
  }
}

export async function deleteKey(api: DoApi, accessKey: string): Promise<void> {
  await api.del(`/spaces/keys/${encodeURIComponent(accessKey)}`)
}

/** Every `autodirector-read-` key still on the account, by name. */
export async function readKeysLeft(api: DoApi): Promise<string[]> {
  const { keys } = await api.get<{ keys: Array<{ name: string }> }>(
    '/spaces/keys?per_page=200'
  )
  return keys
    .map(one => one.name)
    .filter(name => name.startsWith('autodirector-read-'))
}
