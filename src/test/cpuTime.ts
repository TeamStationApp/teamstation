/**
 * The least CPU time, in milliseconds, this thread spent on one of several
 * runs of `run`: what a speed budget can hold on a loaded machine. Wall time
 * there counts the time other processes hold the core; this thread's own
 * CPU time does not, nor does another thread's (a worker's, the GC's
 * helpers'). The least of several runs leaves out a run a cache miss or a
 * collection slowed, so what is left is the work the algorithm does.
 */
export function leastCpuMs(run: () => unknown, times = 9): number {
  let least = Infinity
  for (let i = 0; i < times; ++i) {
    const before = process.threadCpuUsage()
    run()
    const spent = process.threadCpuUsage(before)
    least = Math.min(least, (spent.user + spent.system) / 1000)
  }
  return least
}
