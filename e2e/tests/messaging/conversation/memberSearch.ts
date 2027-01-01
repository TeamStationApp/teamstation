import assert from 'node:assert/strict'

/** The member chooser's Search field, as the page holds it. */
export const MEMBER_SEARCH =
  '[data-testid="chat-picker-content"] input[aria-label="Search members"]'

/** What the page answers of the fields `selector` finds, the first one read. */
export interface MemberSearchRead {
  count: number
  value: string | null
  focused: boolean
  connected: boolean
  start: number | null
  end: number | null
  /** The page's own id for this very DOM node; another node, or a reloaded page, has another. */
  element: string | null
}

/**
 * Page code, sent as source: it closes over nothing and uses no `?.` or `??`.
 * The id is a UUID, not a count, so a page that was reloaded cannot give a
 * new node the id an earlier one had.
 */
export function memberSearchInPage(selector: string): MemberSearchRead {
  const page = window as any
  const fields = document.querySelectorAll<HTMLInputElement>(selector)
  const field = fields[0]
  if (field === undefined)
    return {
      count: 0,
      value: null,
      focused: false,
      connected: false,
      start: null,
      end: null,
      element: null
    }
  if (page.__memberSearchIds === undefined)
    page.__memberSearchIds = new WeakMap<Element, string>()
  const ids: WeakMap<Element, string> = page.__memberSearchIds
  if (!ids.has(field)) ids.set(field, crypto.randomUUID())
  return {
    count: fields.length,
    value: field.value,
    focused: document.activeElement === field,
    connected: field.isConnected,
    start: field.selectionStart,
    end: field.selectionEnd,
    element: ids.get(field)!
  }
}

/** A UI that runs a script's body in its page: the chat UI's `dom`. */
export interface PageDom {
  dom: (script: string) => Promise<Record<string, unknown>>
}

/** Reads the one member Search, which must be focused and in the page. */
export async function readMemberSearch(ui: PageDom): Promise<MemberSearchRead> {
  const state = (await ui.dom(
    // A bundler's keep-names transform wraps names in `__name(…)`; the page has no such helper.
    'const __name=target=>target;return (' +
      memberSearchInPage.toString() +
      ')(' +
      JSON.stringify(MEMBER_SEARCH) +
      ')'
  )) as unknown as MemberSearchRead
  assert.equal(state.count, 1, 'Unique actual member Search required')
  assert.equal(state.focused, true, 'Member Search must retain focus')
  assert.equal(state.connected, true, 'Member Search must remain connected')
  assert(
    typeof state.element === 'string' && state.element !== '',
    'Actual member Search DOM node required'
  )
  return state
}
