import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'

import { BlockedError } from '../../core/result'
import type { HarnessContext, StackControl } from '../../core/spec'

/**
 * The generated media the sponsor scenarios upload, made on the stack by
 * its `remux` route and served on its pages stand-in, as `programme` is
 * (`e2e/rigs/media/stackSpace.ts`), so no test runs FFmpeg itself:
 *
 *   still { width, height, source, path }   a PNG of that size from an
 *                                           FFmpeg lavfi source
 *                                           (`color=c=orange`, `testsrc2`)
 *                                           → { path, bytes }
 *   clip  { width, height, fps, seconds, path }
 *                                           an H.264 MP4, the test pattern
 *                                           → { path, bytes }
 *   blob  { bytes, path }                   a file of that many bytes
 *                                           → { path, bytes }
 *
 * The three are lane 0's item 8. Until the route has them it refuses the
 * action by listing the ones it has, and the scenario is blocked on that.
 */

export const WAITING_ON_MEDIA =
  'waiting on lane 0: remux still and clip actions'

/** What a media action made, served on the pages stand-in at `path`. */
export interface Served {
  path: string
  bytes: number
}

/** The control's refusal of an action it does not have. */
function unknownAction(error: unknown): boolean {
  return (error instanceof Error ? error.message : String(error)).includes(
    'action is one of'
  )
}

async function made(
  control: Pick<StackControl, 'remux'>,
  action: 'still' | 'clip' | 'blob',
  body: Record<string, unknown>
): Promise<Served> {
  try {
    return (await control.remux({ action, ...body })) as Served
  } catch (error) {
    if (unknownAction(error)) throw new BlockedError(WAITING_ON_MEDIA)
    throw error
  }
}

function controlOf(ctx: HarnessContext): StackControl {
  const control = ctx.stack.control
  if (control == null) {
    throw new BlockedError('this stack has no control routes for its media')
  }
  return control
}

/** A fresh path on the pages stand-in for one file. */
function servedPath(name: string): string {
  return `/sponsor-media-${randomUUID()}/${name}`
}

/** The bytes the pages stand-in serves at `served.path`, checked for length. */
export async function fetchServed(
  ctx: HarnessContext,
  served: Served
): Promise<Buffer> {
  const pages = ctx.stack.pagesOrigin
  if (pages == null) throw new BlockedError('this stack has no pages stand-in')
  const response = await fetch(`${pages.replace(/\/+$/, '')}${served.path}`)
  if (!response.ok) {
    throw new Error(
      `the pages stand-in answered ${response.status} for ${served.path}`
    )
  }
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.byteLength !== served.bytes) {
    throw new Error(
      `${served.path} is ${bytes.byteLength} bytes, not the ${served.bytes} made`
    )
  }
  return bytes
}

/** A PNG still `width` × `height` of the lavfi `source`, as bytes. */
export async function still(
  ctx: HarnessContext,
  options: { width: number; height: number; source: string; name: string }
): Promise<Uint8Array> {
  const served = await made(controlOf(ctx), 'still', {
    width: options.width,
    height: options.height,
    source: options.source,
    path: servedPath(options.name)
  })
  return new Uint8Array(await fetchServed(ctx, served))
}

/** An H.264 clip, fetched into the run directory as `name`; answers its path. */
export async function clip(
  ctx: HarnessContext,
  options: {
    width: number
    height: number
    fps: number
    seconds: number
    name: string
  }
): Promise<string> {
  const served = await made(controlOf(ctx), 'clip', {
    width: options.width,
    height: options.height,
    fps: options.fps,
    seconds: options.seconds,
    path: servedPath(options.name)
  })
  const file = ctx.artifact(options.name)
  writeFileSync(file, await fetchServed(ctx, served))
  return file
}

/** A file of `bytes` bytes, fetched into the run directory as `name`. */
export async function blob(
  ctx: HarnessContext,
  options: { bytes: number; name: string }
): Promise<string> {
  const served = await made(controlOf(ctx), 'blob', {
    bytes: options.bytes,
    path: servedPath(options.name)
  })
  const file = ctx.artifact(options.name)
  writeFileSync(file, await fetchServed(ctx, served))
  return file
}
