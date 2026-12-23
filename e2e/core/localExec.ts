import { execFile } from 'node:child_process'
import { cpus, loadavg } from 'node:os'
import { promisify } from 'node:util'

import { TOOL_TEXT_CAP } from './cappedText'

/**
 * What a rig reads of the machine the run is on, kept in the framework as
 * `video.ts`'s tools are: a command run here for its standard output (the
 * Chrome sampler's `ps`), and this machine's load. Nothing here drives a
 * device: every device action is a call on an attached Mason device.
 */

/** Runs a command on this machine and gives its standard output. */
export type LocalExec = (command: string, args: string[]) => Promise<string>

/** How a command is run for its output: `execFile`, promisified, or a stand-in. */
export type RunForOutput = (
  command: string,
  args: string[],
  options: { maxBuffer: number }
) => Promise<{ stdout: string }>

/** A LocalExec over `run`, its output held to TOOL_TEXT_CAP (`cappedText.ts`). */
export const makeLocalExec =
  (run: RunForOutput): LocalExec =>
  async (command, args) =>
    (await run(command, args, { maxBuffer: TOOL_TEXT_CAP })).stdout

export const localExec: LocalExec = makeLocalExec(promisify(execFile))

/** The machine running a soak: its one-minute load average, and how many cores it has. */
export interface Machine {
  load: () => number
  cores: number
}

export const THIS_MACHINE: Machine = {
  load: () => loadavg()[0],
  cores: cpus().length
}
