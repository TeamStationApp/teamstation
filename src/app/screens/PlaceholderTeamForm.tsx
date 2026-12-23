import React, { useRef, useState } from 'react'
import { Text } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { CreateGroup, GroupPicture } from '../../common/groupCreation'
import type { Locality } from '../../common/locality'
import type { PublicGroup } from '../../common/publicGroups'
import { Button, Card, TextField } from '../components'
import { CancelAction } from '../components/CancelAction'
import { FadingReveal } from '../components/FadingText'
import { GroupPictureChooser } from '../components/GroupPictureChooser'
import { LocationRow } from '../components/LocationRow'
import { Modal, useKeptModal } from '../components/Modal'
import { useMotionPreference } from '../components/useMotionPreference'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { LocationScreen } from './LocationScreen'

/** A team on one side of a game, and a placeholder still to be made. */
export interface TeamChoice {
  group: PublicGroup
  canManage: boolean
  /** Who keeps it, for a placeholder: its administrators answer for it. */
  custodian?: PublicGroup | null
  /** Created when the game is saved; until then `group.id` is a draft id. */
  placeholder?: CreateGroup
}

/** What the custodian of a new placeholder is chosen around. */
export interface CustodianPreference {
  sourceTeamId?: string
  participantIds: string[]
  divisionIds: string[]
}

/**
 * The groups that may keep a new placeholder, best first: the team the game
 * was started from, a team in the game, the game's division, then any other
 * group the person administers. Placeholders never keep placeholders.
 */
export function orderCustodians(
  administered: PublicGroup[],
  prefer: CustodianPreference
): PublicGroup[] {
  const kept = administered.filter(group => !group.external)
  const rank = (group: PublicGroup): number =>
    group.kind === 'team' && group.id === prefer.sourceTeamId
      ? 0
      : group.kind === 'team' && prefer.participantIds.includes(group.id)
        ? 1
        : group.kind === 'division' && prefer.divisionIds.includes(group.id)
          ? 2
          : 3
  return kept
    .map((group, index) => ({ group, index }))
    .sort((a, b) =>
      rank(a.group) !== rank(b.group)
        ? rank(a.group) - rank(b.group)
        : a.index - b.index
    )
    .map(({ group }) => group)
}

let draftCount = 0
const draftKey = (): string =>
  `placeholder-${Date.now()}-${++draftCount}-${Math.random().toString(36).slice(2)}`

type Step = 'name' | 'location' | 'logo'

/**
 * Create Placeholder Team, in Create Team's steps: a name, then an optional
 * location and logo. Nothing is written here; the game creates it on Save.
 * Each step gives way to the next in place, the card's height easing.
 */
export function PlaceholderTeamForm({
  client,
  custodian,
  onUse,
  onCancel
}: {
  client: TeamStationClient
  custodian: PublicGroup
  onUse: (choice: TeamChoice) => void
  onCancel: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [step, setStep] = useState<Step>('name')
  const [name, setName] = useState('')
  const [locality, setLocality] = useState<Locality | undefined>(
    custodian.locality ?? undefined
  )
  // Which opening of the location scene is up, so that each starts anew.
  const [locating, setLocating] = useState<number>()
  const openings = useRef(0)
  const location = useKeptModal(locating)
  const reduced = useMotionPreference(true)
  const closeLocation = (): void => {
    setLocating(undefined)
  }
  const [picture, setPicture] = useState<GroupPicture>()
  const trimmed = name.trim()
  const named = trimmed.length > 0 && trimmed.length <= 120
  const use = (chosen: GroupPicture | undefined): void => {
    const idempotencyKey = draftKey()
    onUse({
      canManage: true,
      placeholder: {
        kind: 'team',
        name: trimmed,
        external: true,
        custodian: { kind: custodian.kind, id: custodian.id },
        ...(locality == null ? {} : { locality }),
        picture: chosen ?? { initials: true },
        idempotencyKey
      },
      group: {
        id: `draft-${idempotencyKey}`,
        kind: 'team',
        name: trimmed,
        imageUrl: null,
        locality: locality ?? null,
        startsOn: null,
        endsOn: null,
        timezone: locality?.timezone ?? 'UTC',
        external: true,
        parentNames: [],
        leagueId: null,
        leaguePictureUrl: null
      }
    })
  }
  const back = (): void => {
    if (step === 'name') onCancel()
    else setStep(step === 'logo' ? 'location' : 'name')
  }
  const previous = (
    <Button label="Previous step" kind="secondary" onPress={back} />
  )
  const steps: Record<Step, React.ReactElement> = {
    name: (
      <>
        <TextField
          label="Team name"
          value={name}
          onChangeText={setName}
          placeholder="Hawks"
          maxLength={120}
        />
        <Button
          label="Continue"
          disabled={!named}
          onPress={() => {
            setStep('location')
          }}
        />
        <CancelAction onPress={back} />
      </>
    ),
    location: (
      <>
        <Text style={styles.hint}>
          Optional. Choose where this team plays, or skip it.
        </Text>
        <LocationRow
          value={locality ?? null}
          onPress={() => {
            setLocating(++openings.current)
          }}
        />
        <Button
          label="Continue"
          disabled={locality == null}
          onPress={() => {
            setStep('logo')
          }}
        />
        <Button
          label="Skip"
          kind="text"
          onPress={() => {
            setLocality(undefined)
            setStep('logo')
          }}
        />
        {previous}
      </>
    ),
    logo: (
      <>
        <GroupPictureChooser
          fitInitials
          group={{ kind: 'team', id: null }}
          client={client}
          name={trimmed}
          value={picture}
          onChange={setPicture}
        />
        <Button
          label="Use Placeholder Team"
          onPress={() => {
            use(picture)
          }}
        />
        <Button
          label="Skip"
          kind="text"
          onPress={() => {
            use(undefined)
          }}
        />
        {previous}
      </>
    )
  }
  return (
    <>
      <Card style={styles.card}>
        <Text style={styles.title} accessibilityRole="header">
          Create Placeholder Team
        </Text>
        <Text style={styles.hint}>Kept by {custodian.name}</Text>
        <FadingReveal testID="placeholder-step" id={step} style={styles.card}>
          {steps[step]}
        </FadingReveal>
      </Card>
      {location.kept != null && (
        <Modal
          key={location.kept}
          visible={location.visible}
          animationType={reduced ? 'fade' : 'slide'}
          presentationStyle="fullScreen"
          onDismiss={() => {
            location.onDismiss()
          }}
          onRequestClose={closeLocation}
        >
          <LocationScreen
            client={client}
            current={locality ?? null}
            onSave={async value => {
              setLocality(value)
              closeLocation()
            }}
            onCancel={closeLocation}
          />
        </Modal>
      )}
    </>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  card: { gap: theme.rem(1) },
  title: {
    fontSize: theme.rem(1.5),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  hint: {
    fontSize: theme.rem(0.875),
    lineHeight: theme.rem(1.35),
    color: theme.secondaryTextColor
  }
}))
