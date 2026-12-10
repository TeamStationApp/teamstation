import { execFile } from 'node:child_process'
import { cpus, loadavg } from 'node:os'
import { promisify } from 'node:util'

/**
 * What a rig reads of the machine the run is on, kept in the framework as
 * `video.ts`'s tools are: a command run here for its standard output (the
 * Chrome sampler's `ps`), and this machine's load. Nothing here drives a
 * device: every device action is a call on an attached Mason device.
 */

/** Runs a command on this machine and gives its standard output. */
export type LocalExec = (command: string, args: string[]) => Promise<string>

const run = promisify(execFile)

export const localExec: LocalExec = async (command, args) =>
  (await run(command, args, { maxBuffer: 512 * 1024 * 1024 })).stdout

/** The machine running a soak: its one-minute load average, and how many cores it has. */
export interface Machine {
  load: () => number
  cores: number
}

export const THIS_MACHINE: Machine = {
  load: () => loadavg()[0],
  cores: cpus().length
}
