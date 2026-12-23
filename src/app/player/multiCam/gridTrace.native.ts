import { currentApiBaseUrl } from '../../native/config'

const lines: string[] = []
let timer: ReturnType<typeof setTimeout> | null = null

/** Throwaway: queues a line and sends what is queued to the test server twice a second. */
export function gridTrace(line: () => string): void {
  lines.push(`${new Date().toISOString().slice(11, 23)} ${line()}`)
  timer ??= setTimeout(() => {
    timer = null
    const text = lines.splice(0).join('|')
    fetch(
      `${new URL(currentApiBaseUrl()).origin}/e2e-trace?m=${encodeURIComponent(text)}`
    ).catch(() => {})
  }, 500)
}
