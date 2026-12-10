/**
 * The stack's own Space, for worlds that keep media in it: the guardians
 * world's stills, the pictures and logos of `worldPictures.ts`.
 */
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import type { putObject, UploadAccess } from '../../media/images'
import type { SpaceSettings } from '../../media/spacesHls'

/** Puts one object in the Space: its key and its bytes. */
export type SpaceKeeper = (key: string, body: Buffer) => Promise<void>

/**
 * The server config of the checkout this file is in: on a pool stack, the
 * one the stack's API runs on, which names the stack's own Space.
 */
const CHECKOUT_CONFIG = resolve(__dirname, '../../../../serverConfig.json')

/** Where the keeper finds its Space, and how it puts; a test names its own. */
export interface KeeperSources {
  /** The Space this process's server config names. */
  configured?: SpaceSettings
  /** The checkout's server config file. */
  checkoutConfig?: string
  put?: typeof putObject
}

/**
 * Puts objects of `contentType` (the guardians world's JPEG stills unless
 * named) in the stack's Space, with `access` (a public-read ACL, say), if it
 * has a Space; else null.
 */
export async function stackSpaceKeeper(
  contentType = 'image/jpeg',
  access: UploadAccess = {},
  from: KeeperSources = {}
): Promise<SpaceKeeper | null> {
  const configured =
    from.configured ?? (await import('../../serverConfig')).serverConfig.space
  const space = await stackSpace(
    configured,
    from.checkoutConfig ?? CHECKOUT_CONFIG
  )
  if (space == null) return null
  const put = from.put ?? (await import('../../media/images')).putObject
  return async (key, body) => {
    await put({ space, key, body, contentType, ...access })
  }
}

/**
 * The Space the media go in: `configured`, the one this process's server
 * config names, when it has a bucket and keys; else the one the server config
 * at `checkoutConfig` names; else null. A seed on a pool stack runs from a
 * scratch directory whose config names only the database (the fault server's
 * seed route writes it), while the stack's API runs on its checkout's own
 * config, where its Space is. Nothing about that config is logged: it holds
 * the Space's secret key.
 */
export async function stackSpace(
  configured: SpaceSettings,
  checkoutConfig: string
): Promise<SpaceSettings | null> {
  const { spaceConfigured } = await import('../../media/spacesHls')
  if (spaceConfigured(configured)) return configured
  let space: SpaceSettings
  try {
    const { asServerConfig } = await import('../../serverConfigSchema')
    const text = await readFile(checkoutConfig, 'utf8')
    // The Space alone, with the schema's defaults for what it leaves out.
    space = asServerConfig({
      space: (JSON.parse(text) as { space?: unknown }).space
    }).space
  } catch {
    // No such file, or not a config: its contents stay out of the error.
    return null
  }
  return spaceConfigured(space) ? space : null
}
