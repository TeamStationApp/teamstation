import { expect } from 'chai'
import React, { act } from 'react'
import { View } from 'react-native'

import { PlayDisc } from '../components/PlayDisc'
import { VideoPoster } from '../components/VideoPoster'
import { lstrings } from '../locales/strings'
import { ChatMediaTile, type ChatMediaTileProps } from './ChatMediaTile'
import {
  all,
  find,
  get,
  labelled,
  motionPage,
  press,
  put,
  render,
  watch
} from './chatMotion.test.helpers'

const LONG = `${'spring-schedule-'.repeat(16).slice(0, 251)}.pdf`

describe('the media tile', () => {
  motionPage()

  const images: Array<{
    onload?: (event: object) => void
    onerror?: () => void
  }> = []
  beforeEach(() => {
    images.length = 0
    put(window, 'Image', {
      value: class {
        onload?: (event: object) => void
        onerror?: () => void
        src = ''
        decode = undefined
        constructor() {
          images.push(this)
        }
      }
    })
  })
  const tile = (over: Partial<ChatMediaTileProps> = {}): React.ReactElement => (
    <ChatMediaTile
      testID="tile"
      side={130}
      kind="photo"
      name="field.png"
      {...over}
    />
  )
  const square = (): HTMLElement => get('tile').firstElementChild as HTMLElement
  const line = (): HTMLElement => get('tile').lastElementChild as HTMLElement
  const discs = (node: HTMLElement): HTMLElement[] =>
    [...node.querySelectorAll<HTMLElement>('*')].filter(
      at => getComputedStyle(at).backgroundColor === 'rgba(0, 0, 0, 0.55)'
    )

  it('is a square with its whole name to a screen reader and one line of it underneath', async () => {
    await render(tile({ name: LONG, hint: lstrings.chat_photo_hint }))
    expect([square().style.width, square().style.height]).deep.equals([
      '130px',
      '130px'
    ])
    expect(get('tile').style.width).equals('130px')
    expect(square().getAttribute('aria-label')).equals(LONG)
    expect(LONG).has.length(255)
    expect(line().textContent).equals(LONG)
    const drawn = getComputedStyle(line())
    expect([drawn.textOverflow, drawn.whiteSpace]).deep.equals([
      'ellipsis',
      'nowrap'
    ])
    expect(line().getAttribute('aria-hidden'), 'said once').equals('true')
  })

  it('draws no view that fades until something changes, and none after', async () => {
    await render(tile({ uri: 'blob:photo', pictureID: 'picture' }))
    const cover = (): Element | null => get('picture').nextElementSibling
    expect(cover()?.getAttribute('style') ?? '').not.contains('opacity')
    await act(async () => {
      images.at(-1)?.onload?.({ target: {} })
    })
    const covers = (): number => {
      const over = cover() as HTMLElement | null
      if (over == null) return 0
      return over.style.opacity === '' ? 1 : Number(over.style.opacity)
    }
    const fading = await watch(covers, 300)
    expect(fading.some(at => at > 0 && at < 1)).equals(true)
    expect(fading).deep.equals([...fading].sort((a, b) => b - a))
    expect(cover(), 'gone for good').equals(null)
  })

  it('reports whether its picture was drawn', async () => {
    const drawn: boolean[] = []
    await render(
      tile({ uri: 'blob:photo', onPicture: value => drawn.push(value) })
    )
    await act(async () => {
      images.at(-1)?.onload?.({ target: {} })
    })
    await render(
      tile({ uri: 'blob:broken', onPicture: value => drawn.push(value) })
    )
    await act(async () => {
      images.at(-1)?.onerror?.()
    })
    expect(drawn).deep.equals([true, false])
  })

  it('marks a video with the disc a game’s thumbnail has', async () => {
    await render(tile({ kind: 'video', name: 'clip.mp4' }))
    const [disc] = discs(get('tile'))
    expect([disc.style.width, disc.style.height]).deep.equals(['52px', '52px'])
    const sizes = async (size: 'thumb' | 'hero'): Promise<string[][]> => {
      const read = (id: string): string[] => {
        const [at] = discs(get(id))
        const drawn = getComputedStyle(at)
        const mark = getComputedStyle(at.firstElementChild!)
        return [
          drawn.width,
          drawn.height,
          mark.marginLeft,
          mark.borderTopWidth,
          mark.borderBottomWidth,
          mark.borderLeftWidth
        ]
      }
      await render(
        <>
          <View testID="poster">
            <VideoPoster showPlay size={size} />
          </View>
          <View testID="disc">
            <PlayDisc size={size} />
          </View>
        </>
      )
      return [read('poster'), read('disc')]
    }
    const small = ['28px', '28px', '2px', '6px', '6px', '10px']
    const large = ['44px', '44px', '2px', '9px', '9px', '15px']
    expect(await sizes('thumb')).deep.equals([small, small])
    expect(await sizes('hero')).deep.equals([large, large])
  })

  it('shows a document’s size in its square and its name once, underneath', async () => {
    await render(tile({ kind: 'document', name: 'lineup.pdf', bytes: 2048 }))
    expect(square().textContent).contains('2 KB')
    expect(square().textContent).not.contains('lineup.pdf')
    expect(line().textContent).equals('lineup.pdf')
  })

  it('names what is in it beside a control at its corner', async () => {
    let removed = 0
    const remove = {
      label: 'Remove field.png',
      onPress: () => {
        removed += 1
      }
    }
    await render(tile({ uri: 'blob:photo', pictureID: 'picture', remove }))
    expect(square().getAttribute('aria-label')).equals(null)
    expect(get('picture').getAttribute('aria-label')).equals('field.png')
    const control = labelled('Remove field.png')
    expect([
      control.offsetWidth === 0,
      getComputedStyle(control).width
    ]).deep.equals([true, '44px'])
    await press(control)
    expect(removed).equals(1)
  })

  it('keeps one height while a file is prepared, fails and is staged, and fades its name in', async () => {
    const heights: string[] = []
    const read = (): void => {
      heights.push(
        `${square().style.height} ${getComputedStyle(line().firstElementChild ?? line()).fontSize}`
      )
    }
    await render(tile({ kind: undefined, name: undefined, busy: true }))
    expect(get('tile').querySelector('[role="progressbar"]')).not.equals(null)
    expect(line().textContent?.trim(), 'a line kept for it').equals('')
    expect(line().textContent).not.equals('')
    read()
    await render(tile({ kind: undefined, name: undefined, failed: true }))
    expect(get('tile').textContent).contains(lstrings.chat_attachment_failed)
    read()
    await render(tile({}))
    const name = line().lastElementChild as HTMLElement
    expect(name.textContent).equals('field.png')
    const coming = await watch(() => Number(name.style.opacity), 250)
    expect(coming.some(at => at > 0 && at < 1)).equals(true)
    read()
    expect(new Set(heights).size).equals(1)
    expect(get('tile').textContent).not.contains(
      lstrings.chat_attachment_failed
    )
  })

  it('tells of a failure in the smallest tile with its button at full size', async () => {
    put(window.HTMLElement.prototype, 'clientWidth', { value: 88 })
    // The label at its own 14 points.
    put(window.HTMLElement.prototype, 'scrollWidth', { value: 62 })
    await render(tile({ side: 96, failed: true, onRetry: () => {} }))
    const label = [...get('tile').querySelectorAll<HTMLElement>('*')].find(
      node =>
        node.childElementCount === 0 &&
        node.textContent === lstrings.common_retry
    )!
    expect(getComputedStyle(label).fontSize).equals('14px')
    expect(lstrings.chat_attachment_failed.length, 'two lines').lessThan(24)
  })

  it('bares its name over a page of its own, and fills it over messages', async () => {
    const fill = (): string => getComputedStyle(line()).backgroundColor
    await render(tile({}))
    const bare = fill()
    await render(tile({ nameFill: true }))
    expect(fill()).match(/^rgb\(/)
    expect(fill()).not.equals(bare)
  })

  it('asks for a failed file again, and says no more of what was in the square', async () => {
    let asked = 0
    let opened = 0
    const over: Partial<ChatMediaTileProps> = {
      kind: 'video',
      name: 'clip.mp4',
      label: 'Open clip.mp4',
      onPress: () => {
        opened += 1
      }
    }
    await render(tile(over))
    const button = labelled('Open clip.mp4')
    await press(button)
    expect(opened).equals(1)
    await render(
      tile({
        ...over,
        failed: true,
        onRetry: () => {
          asked += 1
        }
      })
    )
    expect(button.isConnected, 'no longer a button').equals(false)
    await press(labelled(lstrings.common_retry))
    expect([asked, opened]).deep.equals([1, 1])
    expect(all('tile')).has.length(1)
    expect(find('tile')?.querySelector('[data-testid="glass"]')).equals(null)
  })
})
