import type { SpaceSettings } from '../../../src/server/media/spacesHls'
import { type MachineRemote, machineRemote } from '../../core/machine'
import { BlockedError } from '../../core/result'
import type { E2eContext } from '../../core/spec'
import {
  requireStreamingHandle,
  type StreamingHandle
} from '../../core/streamingStack'

type RemoteFor = (machine: string) => MachineRemote

/** Where a stack's droplet runs the branch, built, with its own config. */
export const STACK_APP = '/srv/e2e/app'

/** The attached stack's handle, or blocked: these scenarios need a droplet. */
export function stackHandle(ctx: E2eContext): StreamingHandle {
  const attached = ctx.stack.attached
  if (attached == null) {
    throw new BlockedError('needs an attached e2e stack (--stack <id>)')
  }
  return requireStreamingHandle(attached)
}

/** Runs a shell command on the stack's machine over mason ssh and answers its output. */
export async function onStack(
  handle: StreamingHandle,
  command: string,
  options: { timeoutMs?: number; remoteFor?: RemoteFor } = {}
): Promise<string> {
  return await (options.remoteFor ?? machineRemote)(handle.machine).run(
    command,
    { timeoutMs: options.timeoutMs ?? 600_000 }
  )
}

/**
 * The stack's own Space, read out of the droplet's server config into memory.
 * Never logged or written anywhere: it carries the Space's secret key.
 */
export async function stackSpace(
  handle: StreamingHandle,
  options: { remoteFor?: RemoteFor } = {}
): Promise<SpaceSettings> {
  const text = await onStack(
    handle,
    `cat ${STACK_APP}/serverConfig.json`,
    options
  )
  const space = (JSON.parse(text) as { space?: SpaceSettings }).space
  if (space?.bucket == null || space.bucket === '') {
    throw new BlockedError('the stack has no Space configured')
  }
  return space
}
