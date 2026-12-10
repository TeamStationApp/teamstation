// A stand-in for `remote()` in tests: every call is recorded, and `answer`
// decides what each one answers. It reaches no machine and runs no program.
import { MACHINE_ID } from './remote.mjs'

const OK = { code: 0, stdout: '', stderr: '' }

/**
 * `remoteFor(machine)` answers a fake `remote(machine)`; `calls` holds every
 * call as `{ machine, op, args }` (with `options` when `ssh`, `copyTo` or
 * `copyBack` is given them, such as a deadline), `op` one of `ssh`, `copyTo`,
 * `copyBack` and `waitForSsh`. `answer(call)` may answer a result (or a
 * promise of one) for `ssh`, `copyTo` and `copyBack`, throw to fail any
 * call, or answer nothing for success.
 */
export function fakeRemote({ answer = () => undefined } = {}) {
  const calls = []
  const record = async (machine, op, args, options) => {
    const call =
      options == null ? { machine, op, args } : { machine, op, args, options }
    calls.push(call)
    return (await answer(call)) ?? OK
  }
  const remoteFor = machine => {
    if (!MACHINE_ID.test(String(machine)))
      throw new Error(`${machine} is not a Mason test machine id`)
    return {
      machine,
      ssh: async (command, input, options) =>
        await record(
          machine,
          'ssh',
          input == null ? [command] : [command, input],
          options
        ),
      copyTo: async (from, to, options) =>
        await record(machine, 'copyTo', [from, to], options),
      copyBack: async (from, to, options) =>
        await record(machine, 'copyBack', [from, to], options),
      waitForSsh: async (options = {}) => {
        await record(machine, 'waitForSsh', [options])
      }
    }
  }
  return { remoteFor, calls }
}
