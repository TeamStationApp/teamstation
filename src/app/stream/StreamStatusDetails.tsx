import React from 'react'
import { Pressable, Text, View } from 'react-native'

import type { LiveStream } from '../../common/api'
import { ButtonIcon } from '../components/ButtonIcon'
import { GivesWay } from '../components/GivesWay'
import { Reveal } from '../components/Reveal'
import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

export interface StreamStatusDetailsProps {
  status: NonNullable<LiveStream['status']>
  open: boolean
  onToggle: () => void
}

/**
 * "Stream status" under one of the viewer's own cameras in a browser: what
 * the ingest last reported of it, opened and closed by its title.
 */
export function StreamStatusDetails({
  status,
  open,
  onToggle
}: StreamStatusDetailsProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const { ingress, outputs } = status
  return (
    <View style={styles.box}>
      <Pressable
        accessibilityRole="button"
        aria-expanded={open}
        style={styles.title}
        hitSlop={theme.rem(theme.spaceSmRem)}
        onPress={onToggle}
      >
        <View style={styles.marker}>
          <GivesWay id={open ? 'open' : 'closed'}>
            <View style={open && styles.markerOpen}>
              <ButtonIcon
                name="chevron_right"
                size={1}
                color={theme.secondaryTextColor}
              />
            </View>
          </GivesWay>
        </View>
        <Text style={styles.detail}>{lstrings.stream_status_details}</Text>
      </Pressable>
      <Reveal shown={open}>
        <Text style={styles.detail}>
          {ingress.receivingPackets
            ? `Receiving ${((ingress.bytesPerSecond * 8) / 1e6).toFixed(1)} Mbit/s`
            : ingress.publishing
              ? 'Connected, but no video is arriving'
              : 'Nothing is streaming to this yet'}
        </Text>
        {outputs.map(output => (
          <Text key={output.label} style={styles.detail}>
            {output.kind === 'hls' ? 'TeamStation' : 'Relay'} · {output.state}
            {output.recordedSec != null
              ? ` · ${Math.floor(output.recordedSec)} s`
              : ''}
            {output.restartCount > 0
              ? ` · reconnected ${output.restartCount}×`
              : ''}
            {output.lastError != null ? ` · ${output.lastError}` : ''}
          </Text>
        ))}
      </Reveal>
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  box: {
    paddingVertical: theme.rem(0.25),
    paddingHorizontal: theme.rem(0.5)
  },
  title: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start'
  },
  marker: {
    width: theme.rem(1),
    height: theme.rem(1)
  },
  markerOpen: {
    transform: [{ rotate: '90deg' }]
  },
  detail: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  }
}))
