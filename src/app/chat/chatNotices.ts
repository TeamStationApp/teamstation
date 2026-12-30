/**
 * What is told after its own chat was left. The chat on show tells it over its
 * own composer, which the app's notice would cover; with none on show it is
 * the app's to tell.
 */
export type TellNotice = (message: string, tone?: 'error') => void

/** The chats on show; one that comes stands over one that goes. */
const onShow: TellNotice[] = []

/** Tells such notices from now on, until the function returned is called. */
export function tellsNotices(tell: TellNotice): () => void {
  onShow.push(tell)
  return () => {
    const at = onShow.indexOf(tell)
    if (at >= 0) onShow.splice(at, 1)
  }
}

/** Has the chat on show tell a notice. False when none is on show. */
export function tellInChat(message: string, tone?: 'error'): boolean {
  const tell = onShow.at(-1)
  if (tell == null) return false
  tell(message, tone)
  return true
}
