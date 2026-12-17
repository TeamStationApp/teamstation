import React, { useState } from 'react'

import { useModalsOpen } from '../components/modalPresence'
import { useSceneShown } from '../components/sceneShown'
import { useScreenBottom } from '../components/Screen'
import { SEARCH_FIELD_HEIGHT } from '../components/SearchField'
import { dismissKeyboard } from '../screens/SearchDock'
import {
  SearchFieldClearance,
  SearchFieldDock,
  searchFieldOnTop
} from '../screens/SearchFieldDock'

/** These league screens own their vertical scroller inside Screen's padded
 * column. Keep its horizontal margins and extend native search panes down to
 * the window foot so the dock tracks the keyboard in window coordinates. */
export function useLeagueSearchField(field: React.ReactElement): {
  inline: React.ReactElement | null
  dock: React.ReactElement | null
  clearance: React.ReactElement | null
  handleScrollBeginDrag?: () => void
} {
  const bottom = useScreenBottom()
  const shown = useSceneShown()
  const modals = useModalsOpen()
  const [height, setHeight] = useState(SEARCH_FIELD_HEIGHT)
  if (searchFieldOnTop()) return { inline: field, dock: null, clearance: null }
  return {
    inline: null,
    dock: (
      <SearchFieldDock
        bottom={bottom}
        active={shown && modals === 0}
        side={{ left: 0, right: 0 }}
        field={field}
        onHeight={setHeight}
      />
    ),
    clearance: <SearchFieldClearance dockHeight={height} under={bottom} />,
    handleScrollBeginDrag: dismissKeyboard
  }
}
