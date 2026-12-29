/**
 * The copies of photos and videos handed to other apps in this session, the
 * newest first. A start of the app deletes the files of the last one.
 */
let copies: Array<{ folder: string; size: number }> = []

/** The copies before the newest that stay, for an app still reading one. */
const KEPT = 2
/** What they may take together with the newest. */
const KEPT_BYTES = 120 * 1024 * 1024

/** The folders to delete before a copy of `size` is written. */
export function copiesToDrop(size: number): string[] {
  let total = size
  return copies
    .filter((copy, index) => {
      total += copy.size
      return index >= KEPT || total > KEPT_BYTES
    })
    .map(({ folder }) => folder)
}

export function addCopy(folder: string, size: number): void {
  copies.unshift({ folder, size })
}

export function dropCopy(folder: string): void {
  copies = copies.filter(copy => copy.folder !== folder)
}

/** Forgets them all, which whoever calls this deletes. */
export function forgetCopies(): void {
  copies = []
}
