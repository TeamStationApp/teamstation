import { closeSync, mkdtempSync, openSync, readSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'

import { currentRun } from './runScope'

/**
 * How much of a child's output the harness keeps in memory and decodes, per
 * stream: far below V8's longest string (0x1fffffe8 characters), so no read
 * of a tool's output can fail building its text (L112). What is larger is
 * kept on disk (`video.ts`'s runTool) or dropped with a marker (`machine.ts`'s
 * execMason), never decoded whole.
 */
export const TOOL_TEXT_CAP = 64 * 1024 * 1024

/**
 * The text of an output `total` bytes long of which `kept` holds the first
 * and last `cap / 2` bytes (or all of it, when it is no longer than `cap`):
 * the head, a `[… <n> bytes in <where> …]` line for the bytes between, and
 * the tail.
 */
export function headTail(
  kept: Buffer,
  total: number,
  cap: number,
  where: string
): string {
  if (total <= cap) return kept.toString('utf8')
  const half = Math.floor(cap / 2)
  const head = kept.subarray(0, half)
  const tail = kept.subarray(Math.max(half, kept.length - half))
  const between = total - head.length - tail.length
  return `${head.toString('utf8')}\n[… ${between} bytes in ${where} …]\n${tail.toString('utf8')}`
}

/** What a dropped tail chunk's slot holds, so the chunk itself can be freed. */
const NOTHING = Buffer.alloc(0)

let fallbackDir: string | undefined

/**
 * Where a tool's output files go: the run's own `tool-output/`
 * (`harness.ts` sets it for each scenario), else, outside a run (unit tests,
 * the CLI, a rig run on its own), one temporary directory made once for
 * this process.
 */
export function toolOutputDir(): string {
  const own = currentRun()?.toolOutputDir
  if (own != null) return own
  fallbackDir ??= mkdtempSync(join(tmpdir(), 'e2e-tool-output-'))
  return fallbackDir
}

/**
 * One stream's output held to `cap` bytes as it comes: its first `cap / 2`
 * bytes, and a rolling tail of chunks that holds at least the last `cap / 2`
 * bytes and at most that plus one chunk. A chunk is kept by reference, never
 * copied, and the parts are joined once, in `text()`, so the work is linear
 * in the bytes fed.
 */
export class CappedBytes {
  private readonly half: number
  private readonly head: Buffer[] = []
  private headBytes = 0
  private readonly tail: Buffer[] = []
  /**
   * The first chunk of `tail` still kept. A dropped chunk's slot is emptied
   * at once; the slots themselves are spliced out in batches.
   */
  private first = 0
  private tailBytes = 0
  private skipped = 0

  constructor(
    private readonly cap = TOOL_TEXT_CAP,
    private readonly concat: (parts: Buffer[]) => Buffer = parts =>
      Buffer.concat(parts)
  ) {
    this.half = Math.floor(cap / 2)
  }

  /** The bytes held now, head and tail. */
  get keptBytes(): number {
    return this.headBytes + this.tailBytes
  }

  /** The tail's bytes held now. */
  get tailKept(): number {
    return this.tailBytes
  }

  push(bytes: Buffer): void {
    let chunk = bytes
    if (this.headBytes < this.half) {
      const room = this.half - this.headBytes
      if (chunk.length <= room) {
        this.head.push(chunk)
        this.headBytes += chunk.length
        return
      }
      this.head.push(chunk.subarray(0, room))
      this.headBytes += room
      chunk = chunk.subarray(room)
    }
    this.tail.push(chunk)
    this.tailBytes += chunk.length
    while (
      this.tail.length - this.first > 1 &&
      this.tailBytes - this.tail[this.first].length >= this.half
    ) {
      const dropped = this.tail[this.first].length
      this.tailBytes -= dropped
      this.skipped += dropped
      // Let the chunk go now; only the array's slots wait for the batch.
      this.tail[this.first] = NOTHING
      this.first++
    }
    if (this.first > 1024 && this.first * 2 > this.tail.length) {
      this.tail.splice(0, this.first)
      this.first = 0
    }
  }

  /** The stream's text: whole under the cap, else head, marker and tail. */
  text(where = 'dropped'): string {
    const total = this.headBytes + this.skipped + this.tailBytes
    const kept = this.concat([...this.head, ...this.tail.slice(this.first)])
    return headTail(kept, total, this.cap, where)
  }
}

/**
 * Hands each line of the file at `path` to `onLine`, read `chunkBytes` at a
 * time: a line split across two chunks is handed whole, and the file is
 * never one string.
 */
export function eachLineOfFile(
  path: string,
  onLine: (line: string) => void,
  chunkBytes = 1 << 20
): void {
  const fd = openSync(path, 'r')
  try {
    const decoder = new StringDecoder('utf8')
    const buffer = Buffer.alloc(chunkBytes)
    let partial = ''
    for (;;) {
      const read = readSync(fd, buffer, 0, chunkBytes, null)
      if (read === 0) break
      const lines = (partial + decoder.write(buffer.subarray(0, read))).split(
        '\n'
      )
      partial = lines.pop() ?? ''
      for (const line of lines) onLine(line)
    }
    const rest = partial + decoder.end()
    if (rest !== '') onLine(rest)
  } finally {
    closeSync(fd)
  }
}
