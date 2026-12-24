/**
 * Start copying in the user gesture, and report denial instead of false
 * success. A browser may take its time to refuse, so the second way asks
 * whether the text `may` still be handed over.
 */
export async function copyChatText(
  text: string,
  may: () => boolean = () => true
): Promise<void> {
  if (navigator.clipboard?.writeText != null) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      // Insecure origins and denied clipboard permissions may allow selection.
    }
  }
  if (!may()) throw new Error('No longer available')
  const previous = document.activeElement
  const input = document.createElement('textarea')
  input.value = text
  input.style.position = 'fixed'
  input.style.opacity = '0'
  document.body.appendChild(input)
  try {
    input.select()
    if (!document.execCommand?.('copy')) throw new Error('Copy unavailable')
  } finally {
    input.remove()
    if (previous instanceof HTMLElement && previous.isConnected)
      previous.focus()
  }
}
