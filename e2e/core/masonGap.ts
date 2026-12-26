import { masonCannot } from './masonCannot'
import { BlockedError } from './result'

/**
 * The reason a row is Blocked on a capability the driver (Mason) lacks:
 * `mason-gap:<capability>: <why>`. The runner's `runner.shortfalls` and a
 * sweep's `summary.json` total Blocked rows by the capability this prefix
 * names, so every driver-gap reason is built here.
 */
export function masonGap(capability: string, why: string): string {
  return `mason-gap:${capability}: ${why}`
}

/**
 * Runs `send`, the Mason device commands named in `commands`. When it throws
 * and `masonCannot` reads the error as Mason lacking one of those commands
 * (or as one of the site's own `also` refusals), the row is Blocked on
 * `capability`; any other error passes through untouched.
 */
export async function masonCommand<T>(
  capability: string,
  options: { commands: readonly string[]; also?: readonly RegExp[] },
  send: () => Promise<T> | T
): Promise<T> {
  try {
    return await send()
  } catch (error) {
    if (masonCannot(error, options))
      throw new BlockedError(masonGap(capability, String(error)))
    throw error
  }
}
