/** Native focus/back are handled by accessible views and BackHandler. */
import type { PrepareFiles } from './chatFileTypes'
import type { ChatBounds } from './chatInteractionModel'
export { useEffect as useChatOverlayCommit } from 'react'
export function readDocumentActive(): boolean {
  return true
}
export function watchReadDocumentActive(
  _update: (active: boolean) => void
): () => void {
  return () => {}
}
export const immediatePressProps = {}
export const messageTooltipProps = (_label: string): object => ({})
export function bindMessageTooltips(_view: unknown): () => void {
  return () => {}
}
export function isRestoringPopupFocus(): boolean {
  return false
}
export function bindAttachmentMenu(
  _view: unknown,
  _toggle: unknown,
  _returnToField: () => void,
  _dismiss: () => void
): undefined {}
/** Files come from the pickers alone. */
export function bindAttachmentPaste(
  _view: unknown,
  _onPrepare: PrepareFiles
): () => void {
  return () => {}
}
export function watchComposerWidth(_view: unknown): undefined {}
/** Hidden views leave the accessibility tree, and the focus with it. */
export function leaveHidden(_rest: unknown): undefined {}
export function bindPopupKeys(
  _view: unknown,
  _close: () => void,
  _trap = true,
  _initialField = false,
  _rowSelector?: string,
  _returnFocus?: unknown
): () => void {
  return () => {}
}
export function bindViewerKeys(
  _view: unknown,
  _on: { close: () => void; page: (by: 1 | -1) => void }
): () => void {
  return () => {}
}
export function bindPageTouches(
  _view: unknown,
  _enlarged: boolean
): () => void {
  return () => {}
}
export function drawView(view: unknown, drawn: boolean): void {
  const node = view as { setNativeProps?: (props: object) => void } | null
  node?.setNativeProps?.({ opacity: drawn ? 1 : 0 })
}
export function focusView(_view: unknown): void {}
export function focusWithin(_view: unknown): boolean {
  return false
}
export function isFinePointer(): boolean {
  return false
}
/** The native multiline input measures its own text. */
export function sizeComposerText(_view: unknown): void {}
export function bindComposerKeys(
  _view: unknown,
  _onSend: () => void,
  _onShortcut?: (key: string) => boolean,
  _interrupt?: () => void
): () => void {
  return () => {}
}
export function bindUserScroll(
  _view: unknown,
  _read: () => void,
  _position?: (offset: number) => void,
  _motion?: () => void
): () => void {
  return () => {}
}
/** Native rows are measured relative to the native scroll viewport instead. */
export function readMessageScrollPosition(
  _view: unknown,
  _rows: ReadonlyMap<string, unknown>
):
  | {
      offset: number
      anchor: { id: string; relativeY: number } | undefined
      geometry?: { height: number; content: number }
    }
  | undefined {
  return undefined
}
export function cancelUserScroll(_view: unknown): void {}
export function bindMessageHover(
  _view: unknown,
  _update: (visible: boolean) => void
): () => void {
  return () => {}
}
export function watchMessageAnchor(
  _view: unknown,
  _update: (bounds: ChatBounds) => void,
  _close: () => void
): () => void {
  return () => {}
}

export function focusPopupControl(_view: unknown): void {}

export function watchVisualViewport(
  _update: (value: { bottom: number; keyboardOpen: boolean }) => void
): () => void {
  return () => {}
}

export function setComposerSelection(
  view: unknown,
  selection: { start: number; end: number }
): void {
  const input = view as {
    setSelection?: (start: number, end: number) => void
  } | null
  input?.setSelection?.(selection.start, selection.end)
}
