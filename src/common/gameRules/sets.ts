import { deepFreeze, type SoftballSet, type SoftballSettings } from './types'

/** What each softball set starts from. */
export const SET_SETTINGS: Readonly<Record<SoftballSet, SoftballSettings>> =
  deepFreeze({
    usaSoftball: {
      homeRunLimit: null,
      overLimit: 'out',
      twoStrikeFoul: 'out',
      startCount: '1-1',
      fielders: 10,
      missingBatter: 'out'
    },
    ipride: {
      homeRunLimit: null,
      overLimit: 'endsInning',
      twoStrikeFoul: 'oneFree',
      startCount: '1-1',
      fielders: 10,
      missingBatter: 'out'
    }
  })
