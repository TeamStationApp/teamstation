import { expect } from 'chai'
import { JSDOM } from 'jsdom'

import {
  MEMBER_SEARCH,
  memberSearchInPage,
  type PageDom,
  readMemberSearch
} from './memberSearch'

const FIELD = '<input aria-label="Search members">'
const page = (fields: string): string =>
  `<div data-testid="chat-picker-content">${fields}</div>`

const failure = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work
  } catch (error) {
    return (error as Error).message
  }
  throw new Error('It must fail')
}

describe('the member Search', function () {
  /** The chat UI's `dom` on this test's own window, the function run where coverage counts it. */
  const here: PageDom = {
    dom: async () =>
      memberSearchInPage(MEMBER_SEARCH) as unknown as Record<string, unknown>
  }
  const field = (): HTMLInputElement =>
    document.querySelector<HTMLInputElement>(MEMBER_SEARCH)!

  beforeEach(function () {
    delete (window as any).__memberSearchIds
    document.body.innerHTML = page(FIELD)
    field().focus()
  })
  afterEach(function () {
    delete (window as any).__memberSearchIds
    document.body.innerHTML = ''
  })

  it('is the same element after typing, with its value and caret', async function () {
    const before = await readMemberSearch(here)
    field().value = 'Bobby'
    field().setSelectionRange(5, 5)
    const after = await readMemberSearch(here)
    expect(after).deep.equals({
      count: 1,
      value: 'Bobby',
      focused: true,
      connected: true,
      start: 5,
      end: 5,
      element: before.element
    })
    expect(before.value).equals('')
  })

  it('is another element once an identical field replaced it', async function () {
    const before = await readMemberSearch(here)
    document.body.innerHTML = page(FIELD)
    field().focus()
    const after = await readMemberSearch(here)
    expect(after.element).not.equals(before.element)
  })

  it('must be there, once', async function () {
    document.body.innerHTML = page('')
    expect(await failure(readMemberSearch(here))).includes(
      'Unique actual member Search required'
    )
    document.body.innerHTML = page(FIELD + FIELD)
    field().focus()
    expect(await failure(readMemberSearch(here))).includes(
      'Unique actual member Search required'
    )
  })

  it('must keep the focus', async function () {
    field().blur()
    expect(await failure(readMemberSearch(here))).includes(
      'Member Search must retain focus'
    )
  })

  it('must have an element id', async function () {
    const nameless: PageDom = {
      dom: async () => ({ ...memberSearchInPage(MEMBER_SEARCH), element: null })
    }
    expect(await failure(readMemberSearch(nameless))).includes(
      'Actual member Search DOM node required'
    )
  })

  it('runs in a page as source, and a reloaded page gives another id', async function () {
    const sent: string[] = []
    // The chat UI wraps the script the same way and reads its JSON answer.
    const loaded = (): PageDom => {
      const { window: opened } = new JSDOM(page(FIELD), {
        url: 'https://chat.example.test/',
        runScripts: 'outside-only'
      })
      Object.defineProperty(opened, 'crypto', { value: globalThis.crypto })
      opened.document.querySelector<HTMLInputElement>(MEMBER_SEARCH)!.focus()
      return {
        dom: async script => {
          sent.push(script)
          return JSON.parse(
            opened.eval(`JSON.stringify((() => {${script}})())`) as string
          )
        }
      }
    }
    const first = loaded()
    const before = await readMemberSearch(first)
    expect((await readMemberSearch(first)).element).equals(before.element)
    expect((await readMemberSearch(loaded())).element).not.equals(
      before.element
    )
    expect(sent.join('\n')).not.match(/_optionalChain|_nullishCoalesce/)
  })
})
