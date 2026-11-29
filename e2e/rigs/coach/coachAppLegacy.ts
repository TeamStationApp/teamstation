import { BlockedError } from '../../core/result'
import type { E2eContext } from '../../core/spec'

/**
 * What develop's tests in the old vocabulary still take from the coach rig:
 * the develop app's id and the attached stack's database. Each category's
 * conversion drops its uses, and the last one deletes this file.
 */

export const DEVELOP_APP = 'app.teamstation.develop'

/**
 * The attached stack's database URL, for setup that must not go through
 * the API a fault may be breaking. A throwaway stack's database only.
 */
export async function stackDatabaseUrl(ctx: E2eContext): Promise<string> {
  const attached = ctx.stack.attached
  if (attached == null)
    throw new BlockedError('needs an attached stack: --stack <id>')
  const { requireDropletHandle, nodeDatabaseUrl } =
    await import('../../core/dropletStack')
  return nodeDatabaseUrl(requireDropletHandle(attached).databaseUrl)
}
