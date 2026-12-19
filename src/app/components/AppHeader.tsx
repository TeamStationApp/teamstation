import React, { useState } from 'react'
import { Platform, Pressable, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import { edgeMarginRem } from '../layout/margins'
import { lstrings, sprintf } from '../locales/strings'
import { useInsets } from '../platform/safeArea'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { BuildInfoModal } from './BuildInfoModal'
import { ButtonIcon } from './ButtonIcon'
import { handbackStyle, useHeldBare, useKept } from './glassHandback'
import { GlassView } from './GlassView'
import { HeaderMenu, type HeaderMenuItem } from './HeaderMenu'
import { PersonEmblem } from './PersonEmblem'
import { isHandback, useGlassCarried } from './pinnedGlass'
import { TsMark } from './TsMark'
import { useBreakpoint } from './useBreakpoint'

export interface AppHeaderProps {
  apiBaseUrl?: string
  buildsClient?: TeamStationClient
  /** The name of the screen, centred. Absent on screens that say it below. */
  title?: string
  /**
   * Tab roots, and the sign-in, join, onboarding and OAuth headers. Everywhere
   * else the screen says what it is.
   */
  showMark?: boolean
  /** About is in the wide sidebar; Tess opens from the right of the header. */
  sidebar?: boolean
  onBack?: () => void
  /**
   * What has scrolled out of view, handed up to the header.
   *
   * A team's name, a list's filter pills, a game's score. It takes the middle
   * when it is there, because it is the same information the title would have
   * carried and never both at once.
   */
  handoff?: React.ReactNode
  /** An opt-in two-line identity can grow with accessibility text size. */
  contentHeight?: number
  /** The three destinations, on a wide window. */
  nav?: React.ReactNode
  /** An opt-in minimum for a scene's trailing controls, including scaled labels. */
  navMinWidth?: number
  /** The signed-in person, whose picture at the right opens their menu. */
  account?: {
    userId: string
    name: string
    avatarUrl?: string | null
    onPress: () => void
  }
  /** Measured by the shell, which needs the height for everything it overlays. */
  onHeight?: (height: number) => void
  /** Whether the signed-in person is a site administrator. */
  isAdmin?: boolean
  /** A row in the person's menu, and a dot on their picture when pending. */
  notifications?: { pending: boolean; onPress: () => void }
  /** The person's menu's last row, for a node administrator only. */
  nodeAdministration?: { onPress: () => void }
  /** The mark's menu's row that opens Tess, after About. Absent where she isn't offered. */
  tess?: { onPress: () => void }
  /** Closes an open menu when it changes: the address, say. */
  menuKey?: string
  /** Whether a menu is open, for an owner whose Back has to wait for it. */
  onMenuOpenChange?: (open: boolean) => void
  /**
   * The shell's header, which hands its glass and its lower line to a pinned
   * pill band's pane while one carries them (`pinnedGlass`). Off for every
   * other header — an overlay's keeps its own over whatever is pinned.
   */
  glassHandover?: boolean
  /**
   * Where the scene starts, right of the wide sidebar. A band's pane is only
   * as wide as the scene, so while the header is bare it keeps its glass and
   * its line over the sidebar, left of this.
   */
  sceneLeft?: number
}

/**
 * The bar at the top of every screen, and it says as little as possible.
 *
 * It used to say `TEAMSTATION` and then the name of the screen underneath,
 * which on the home screen meant reading the name of the app twice on a screen
 * that already has the mark in the corner. Now: the mark on tab roots only,
 * the screen's name centred where a screen has one to give, and otherwise nothing
 * at all until something scrolls up into it.
 *
 * It is glass, and it sits **over** the content rather than above it, so the
 * page moves under it. Everything that has to clear it — the content's top
 * padding, the pegged player — measures `onHeight` rather than repeating a
 * number that would then have to be kept in step.
 */
export function AppHeader(props: AppHeaderProps): React.ReactElement {
  const [about, setAbout] = useState(false)
  const {
    title,
    showMark = false,
    onBack,
    handoff,
    nav,
    account,
    onHeight
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  // A pinned pill band's pane carries the glass and the lower line: the
  // header draws neither, except over the sidebar beside the scene.
  const handover = props.glassHandover === true
  const bare = useGlassCarried(handover)
  // The scroll's swap is at once, unseen; a handback (a push over the band,
  // its pop, a Back to it) cross-fades the header's glass and line with the
  // pane's.
  const fade = handover && isHandback()
  const sceneLeft = props.sceneLeft ?? 0
  const sidebarKept = useKept(bare && sceneLeft > 0)
  // Android's header is an opaque fill, which cannot cross-fade with the
  // pane's without the page showing through both: it is held until the
  // pane's has faded in under it.
  const materialBare = useHeldBare(bare, fade && Platform.OS === 'android')
  const breakpoint = useBreakpoint()
  const wide = breakpoint !== 'phone'
  // The glass runs under the status bar and the island, which is what makes it
  // glass; the row inside it starts below them. The height reported through
  // `onHeight` is the whole thing, so the content's top padding and the pegged
  // picture clear the bar and the inset together without either of them
  // knowing an inset exists.
  //
  // Held sideways the insets are at the sides instead, and the margin takes
  // whichever is wider — the design's, or the corner's.
  const insets = useInsets()
  const margin = theme.rem(edgeMarginRem(theme, wide ? 'tablet' : 'phone'))
  const handleTessPress = props.tess?.onPress
  const pending = props.notifications?.pending === true
  const openAbout = (): void => {
    setAbout(true)
  }
  const picture = account != null && (
    // The account's id, so its tile is the colour its rows are.
    <PersonEmblem
      key={account.avatarUrl}
      userId={account.userId}
      name={account.name}
      uri={account.avatarUrl}
      size={2}
    />
  )
  const accountRows: HeaderMenuItem[] =
    account == null
      ? []
      : [
          {
            label: lstrings.header_account,
            icon: picture,
            onPress: account.onPress
          },
          ...(props.notifications == null
            ? []
            : [
                {
                  label: lstrings.header_notifications,
                  hint: pending
                    ? lstrings.header_notifications_waiting
                    : undefined,
                  icon: (
                    <View>
                      <ButtonIcon
                        name="notifications"
                        size={1.5}
                        color={theme.headerTextColor}
                      />
                      {pending && <PendingDot testID="notification-row-dot" />}
                    </View>
                  ),
                  onPress: props.notifications.onPress
                }
              ]),
          ...(props.nodeAdministration == null
            ? []
            : [
                {
                  label: lstrings.header_node_administration,
                  icon: (
                    <ButtonIcon
                      name="settings"
                      size={1.5}
                      color={theme.headerTextColor}
                    />
                  ),
                  onPress: props.nodeAdministration.onPress
                }
              ])
        ]
  const markRows: HeaderMenuItem[] = [
    {
      label: lstrings.about_title,
      icon: (
        <ButtonIcon>
          <TsMark size={1.5} />
        </ButtonIcon>
      ),
      onPress: openAbout
    },
    ...(props.tess == null
      ? []
      : [
          {
            label: lstrings.tess_ask,
            detail: lstrings.tess_ask_detail,
            icon: (
              <ButtonIcon
                name="auto_awesome"
                size={1.5}
                color={theme.headerTextColor}
              />
            ),
            onPress: props.tess.onPress
          }
        ])
  ]
  const markStyle = [styles.mark, wide && styles.markWide]

  return (
    <>
      <GlassView
        bare={materialBare}
        bareFade={handover ? fade : undefined}
        testID="app-header"
        style={[
          styles.header,
          wide && styles.headerWide,
          {
            height:
              Math.max(theme.rem(3), props.contentHeight ?? 0) + insets.top,
            paddingTop: insets.top,
            paddingLeft: Math.max(margin, insets.left),
            paddingRight: Math.max(margin, insets.right)
          }
        ]}
        onLayout={event => {
          onHeight?.(event.nativeEvent.layout.height)
        }}
      >
        {/*
          The header's lower line, in its last row, behind everything else:
          a view rather than a border, so a handback can fade it.
        */}
        <Animated.View
          testID="app-header-line"
          pointerEvents="none"
          style={[styles.line, handbackStyle(!bare, fade)]}
        />
        {/*
          Always this slot, so the columns after it keep their place: the
          glass and the line over the sidebar while the scene's pane carries
          them, behind everything else in the header. Kept once drawn, and
          faded with the rest in a handback; with no sidebar it is kept at no
          width, since glass made again under a hidden parent never draws.
        */}
        {sidebarKept ? (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.sidebarGlass,
              { width: sceneLeft },
              handbackStyle(bare, fade)
            ]}
          >
            <GlassView
              testID="app-header-sidebar-glass"
              pointerEvents="none"
              style={styles.sidebarFill}
            >
              <View style={styles.sidebarLine} />
            </GlassView>
          </Animated.View>
        ) : null}
        {/*
        Three columns of equal weight, so the middle is centred in the header
        rather than in the space left over. With `flex: 1` on the title alone
        it drifted as the left side changed — a chevron on one screen, a mark
        on another, neither on a third.
      */}
        {/*
        Left-justified, beside the mark, which is where every other title in
        the app sits. Centring it looked tidy in isolation and broke the one
        line everything else is aligned to.
      */}
        <View style={styles.side}>
          {onBack != null && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back"
              onPress={onBack}
              style={({ pressed }) => [styles.back, pressed && styles.pressed]}
            >
              {/* `size` is in rem, like every other size in the app: 2.5 is
                double the 1.25 default. */}
              <ButtonIcon
                name="chevron_left"
                size={2.5}
                color={theme.headerTextColor}
              />
            </Pressable>
          )}
          {showMark &&
            // A menu wherever the header has a picture or Tess, however short.
            // Otherwise there is nothing else to offer, so it opens About.
            (props.sidebar === true ? (
              <View style={markStyle} testID="sidebar-header-mark">
                <ButtonIcon>
                  <TsMark size={1.75} />
                </ButtonIcon>
              </View>
            ) : account != null || props.tess != null ? (
              <HeaderMenu
                label={lstrings.header_menu_teamstation}
                align="left"
                closeKey={props.menuKey}
                onOpenChange={props.onMenuOpenChange}
                items={markRows}
                style={({ pressed }: { pressed: boolean }) => [
                  markStyle,
                  pressed && styles.pressed
                ]}
              >
                <ButtonIcon>
                  <TsMark size={1.75} />
                </ButtonIcon>
              </HeaderMenu>
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={lstrings.about_title}
                onPress={openAbout}
                style={({ pressed }) => [markStyle, pressed && styles.pressed]}
              >
                <ButtonIcon>
                  <TsMark size={1.75} />
                </ButtonIcon>
              </Pressable>
            ))}
          {handoff != null ? (
            <View testID="headerHandoff" style={styles.handoffLeft}>
              {handoff}
            </View>
          ) : (
            title != null && (
              <Text style={styles.title} numberOfLines={1}>
                {title}
              </Text>
            )
          )}
        </View>

        <View
          style={[
            styles.side,
            styles.sideEnd,
            props.navMinWidth != null && {
              minWidth: Math.max(theme.rem(3), props.navMinWidth)
            }
          ]}
        >
          {nav}
          {props.sidebar === true && props.tess != null && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={lstrings.tess_ask}
              onPress={handleTessPress}
              style={({ pressed }) => [styles.tess, pressed && styles.pressed]}
            >
              <ButtonIcon name="auto_awesome" color={theme.headerTextColor} />
              <Text style={styles.tessLabel}>{lstrings.tess_ask}</Text>
            </Pressable>
          )}
          {account != null && props.sidebar !== true && (
            <HeaderMenu
              label={
                pending
                  ? sprintf(lstrings.header_account_waiting, account.name)
                  : sprintf(lstrings.header_account_label, account.name)
              }
              align="right"
              items={accountRows}
              closeKey={props.menuKey}
              onOpenChange={props.onMenuOpenChange}
              style={({ pressed }: { pressed: boolean }) => [
                styles.account,
                pressed && styles.pressed
              ]}
            >
              <View>
                {picture}
                {pending && <PendingDot testID="notification-pending-dot" />}
              </View>
            </HeaderMenu>
          )}
        </View>
      </GlassView>
      {about && (
        <BuildInfoModal
          client={props.buildsClient}
          apiBaseUrl={props.apiBaseUrl}
          isAdmin={props.isAdmin}
          onClose={() => {
            setAbout(false)
          }}
        />
      )}
    </>
  )
}

/** On the upper-right corner of whatever it's put in. */
function PendingDot(props: { testID: string }): React.ReactElement {
  const theme = useTheme()
  return (
    <View
      testID={props.testID}
      style={{
        position: 'absolute',
        top: 0,
        right: 0,
        width: theme.rem(0.5),
        height: theme.rem(0.5),
        borderRadius: theme.rem(0.25),
        backgroundColor: theme.dangerColor
      }}
    />
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  tess: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: theme.rem(3),
    paddingHorizontal: theme.rem(0.75),
    gap: theme.rem(0.375)
  },
  tessLabel: {
    color: theme.headerTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875)
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    // A fifth shorter than it was. That height goes to the content, which is
    // what a phone is short of.
    //
    // Fixed, not a minimum: everything downstream measures this — the content's
    // top padding, the pegged player, and the point at which a screen hands its
    // own content up here. A header that grew when it took a row of pills made
    // that hand-over point move as the copy arrived, so the copy never quite
    // left again: a ghost of it sat here at ten per cent for ever.
    height: theme.rem(3),
    overflow: 'hidden',
    // The content column's own margin, from the one place that decides it, so
    // the mark starts where the cards below it start rather than half as far
    // in. It widens above a phone because the column does.
    paddingHorizontal: theme.rem(edgeMarginRem(theme, 'phone')),
    // The lower line's row (`line`): padding, not a border, so the line can
    // fade, and the sidebar's line can be drawn in the same row (a child
    // cannot draw over its parent's border where it clips).
    paddingBottom: 1
  },
  line: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 1,
    backgroundColor: theme.glassBorderColor
  },
  sidebarGlass: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0
  },
  sidebarFill: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    right: 0
  },
  sidebarLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 1,
    backgroundColor: theme.glassBorderColor
  },
  headerWide: {
    paddingHorizontal: theme.rem(edgeMarginRem(theme, 'tablet'))
  },
  side: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minWidth: theme.rem(3)
  },
  // The same margin again on the inside edge of the mark, so `Your Home`, a
  // score, or a row of filter pills stands off it by as much as the mark
  // stands off the window. Spacing that belongs to the mark and not to the row
  // it is in: a back chevron is the alternative to the mark and wants its own,
  // much smaller, because the glyph already sits in a target far wider than it
  // is. Padding rather than a margin, and as tall as the picture, so the mark is
  // as easy to hit and its menu drops to the same height as the picture's.
  mark: {
    flexShrink: 0,
    justifyContent: 'center',
    minHeight: theme.rem(2.75),
    paddingRight: theme.rem(edgeMarginRem(theme, 'phone'))
  },
  markWide: {
    paddingRight: theme.rem(edgeMarginRem(theme, 'tablet'))
  },
  sideEnd: {
    gap: theme.rem(theme.spaceXsRem),
    // Only as wide as the face and the icons in it. Everything else in the
    // header belongs to whatever the screen has handed up — a game's two team
    // names need the room far more than the empty half of a row does.
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: 'auto',
    justifyContent: 'flex-end'
  },

  handoffLeft: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'center'
  },
  back: {
    flexShrink: 0,
    // The glyph doubled, and the target is the whole height of the header and
    // as wide as it is tall. It sits at the edge of a phone, which is where a
    // thumb is least accurate.
    minWidth: theme.rem(3),
    minHeight: theme.rem(3),
    alignItems: 'center',
    justifyContent: 'center',
    // Pulled left by exactly the slack the glyph leaves inside its target, so
    // the chevron's own edge lands on the margin rather than the target's.
    marginLeft: theme.rem(-theme.spaceXsRem),
    marginRight: theme.rem(theme.spaceXsRem)
  },
  title: {
    flexShrink: 1,
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.125),
    fontWeight: '700',
    color: theme.headerTextColor
  },
  account: {
    minWidth: theme.rem(2.75),
    minHeight: theme.rem(2.75),
    alignItems: 'center',
    justifyContent: 'center'
  },
  pressed: {
    opacity: 0.6
  }
}))
