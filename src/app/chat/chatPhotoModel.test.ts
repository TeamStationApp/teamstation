import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { AttachmentRef } from '../../common/chatContent'
import { mediaFileName, photosOf } from './chatPhotoModel'

const name = (fileName: string, contentType: string): string =>
  mediaFileName({ fileName, contentType })

describe('the name a photo or video is handed over by', () => {
  it('is its own where that fits its type', () => {
    expect(name('clip.MOV', 'video/quicktime')).equals('clip.MOV')
    expect(name('IMG 0042.jpeg', 'image/jpeg')).equals('IMG 0042.jpeg')
    expect(name('Praia é bom.heic', 'image/heic')).equals('Praia é bom.heic')
    expect(name('odd.xyz', 'image/x-odd')).equals('odd.xyz')
  })

  it('gains its type’s extension where it has none, or another’s', () => {
    expect(name('IMG_0042', 'image/heic')).equals('IMG_0042.heic')
    expect(name('clip.bin', 'video/mp4')).equals('clip.bin.mp4')
    expect(name('photo.png', 'image/jpeg; charset=x')).equals('photo.png.jpg')
    expect(name('odd', 'image/x-odd')).equals('odd')
  })

  it('leads out of no folder, and is never empty or too long', () => {
    expect(name('../a/b.png', 'image/png')).equals('.._a_b.png')
    expect(name('a\n\u0000b.png', 'image/png')).equals('a__b.png')
    expect(name('..', 'image/png')).equals('Photo.png')
    expect(name('', 'video/mp4')).equals('Video.mp4')
    const long = name('é'.repeat(300) + '.png', 'image/png')
    expect(new TextEncoder().encode(long).length).at.most(200)
    expect(long.endsWith('é.png')).equals(true)
  })
})

describe('the photos of a message', () => {
  it('are its pictures in their order, and nothing else of it', () => {
    const files = [
      ['b.png', 'image/png'],
      ['clip.mp4', 'video/mp4'],
      ['a.heic', 'image/heic'],
      ['plan.pdf', 'application/pdf']
    ].map(([fileName, contentType]) => ({ fileName, contentType }))
    expect(
      photosOf({ attachments: files as AttachmentRef[] }).map(
        ({ fileName }) => fileName
      )
    ).deep.equals(['b.png', 'a.heic'])
    expect(photosOf({ attachments: [] })).deep.equals([])
  })
})
