import { cpus, loadavg } from 'node:os'

/**
 * What a rig reads of the machine the run is on: its load. Nothing here
 * drives a device: every device action is a call on an attached Mason device.
 */

/** The machine running a soak: its one-minute load average, and how many cores it has. */
export interface Machine {
  load: () => number
  cores: number
}

export const THIS_MACHINE: Machine = {
  load: () => loadavg()[0],
  cores: cpus().length
}
