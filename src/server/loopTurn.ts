/**
 * Gives the event loop a turn: whatever else waits for this process runs
 * before the caller goes on. For between two pieces of long synchronous work,
 * and never inside a transaction, whose connection it would hold for longer.
 */
export async function loopTurn(): Promise<void> {
  await new Promise(resolve => setImmediate(resolve))
}
