import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Text } from 'react-native'

import {
  type CameraSource,
  canDeleteCameraVideo,
  type GameLiveStreams,
  type LiveStream,
  type StreamAccess
} from '../../common/api'
import { HttpError } from '../../common/errors'
import { Button } from '../components/Button'
import { EasedHolds } from '../components/EasedHolds'
import { InPlaceFade } from '../components/InPlaceFade'
import { useSceneShown } from '../components/sceneShown'
import { SectionHeader } from '../components/SectionHeader'
import { phoneStreamActions } from '../components/streamActions'
import { useReadUntilAnswered } from '../hooks/useReadUntilAnswered'
import { useScreenScope } from '../hooks/useScreenScope'
import { useUserTopic } from '../hooks/useUserTopic'
import { lstrings, sprintf } from '../locales/strings'
import { usePublishingReport } from '../player/useVideoListRefresh'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { AngleNamePrompt } from './AngleNamePrompt'
import { launchWebCamera } from './cameraDeepLinks'
import { CameraPanelBody, useCameraPanelView } from './CameraPanelBody'
import { CameraRow } from './CameraRow'
import {
  type Angle,
  cameraLimit,
  cameraRefusal,
  isEnded,
  orderAngles
} from './cameraRowRules'
import { CameraSourceSheet } from './CameraSourceSheet'
import { type ComingRow, ComingRows } from './ComingRows'
import { ConfirmSheet } from './ConfirmSheet'
import { MovedBelow, RevealBelow } from './MovedBelow'
import { RevokeSheet } from './RevokeSheet'
import { type RtmpTarget, RtmpUrlSheet } from './RtmpUrlSheet'
import { type SlidingSheetProps, SlidingSheets } from './SlidingSheets'
import { StreamActionSheet } from './StreamActionSheet'
import { StreamEmptyState } from './StreamEmptyState'
import type { StreamFooterProps } from './streamFooterProps'
import { StreamPill } from './StreamPill'
import { StreamStatusDetails } from './StreamStatusDetails'
import { VideoDetailsSheet } from './VideoDetailsSheet'

type Sheet =
  | { kind: 'name' }
  | { kind: 'source'; name: string }
  | { kind: 'rtmp'; target: RtmpTarget }
  | { kind: 'revoke' | 'details' | 'more' | 'end'; id: string }
  | { kind: 'delete'; id: string; fromDetails: boolean }

/** One camera with what is drawn under its row. */
interface CameraEntry extends Angle, ComingRow {
  /** Names what can come and go above it (`MovedBelow`). */
  above: string
  note: string | undefined
  /** Another error of its last publish, which is no refusal. */
  otherError: string | undefined
  /** Its stream status is open. */
  open: boolean
}

/** Web shares the camera rows and sheets with native. Every device camera is remote. */
export function CameraAnglesPanel({
  client,
  gameId,
  hasVideo,
  signedIn,
  onPlay,
  onPublishing
}: StreamFooterProps): React.ReactElement | null {
  const theme = useTheme()
  const styles = getStyles(theme)
  const shown = useSceneShown()
  const [access, setAccess] = useState<StreamAccess | null>()
  const [streams, setStreams] = useState<GameLiveStreams>()
  /** The sheet asked for. Each time one is, it is another (`asking`). */
  const [sheet, setSheet] = useState<Sheet & { asking: number }>()
  const [busy, setBusy] = useState<CameraSource>()
  const [error, setError] = useState<string>()
  /** The cameras whose stream status is open. */
  const [opened, setOpened] = useState<readonly string[]>([])
  const askings = useRef(0)
  const launch = useRef<AbortController | undefined>(undefined)
  const revision = useRef(0)
  const watchChanges = useRef(true)
  const mounted = useRef(false)

  // A newer read, a covered scene, or a changed session invalidates older answers.
  // One that fails throws, so that it is made again (`useReadUntilAnswered`).
  const read = useCallback(async () => {
    if (!mounted.current) return
    const reading = ++revision.current
    try {
      const next = await client.streamAccess(gameId)
      if (revision.current !== reading) return
      watchChanges.current = next.canFilm || next.canRequest || next.requested
      setAccess(next)
      if (!next.canFilm) {
        setStreams(undefined)
        setSheet(undefined)
        launch.current?.abort()
        return
      }
      const cameras = await client.liveStreams(gameId)
      if (revision.current === reading && cameras.gameId === gameId)
        setStreams(cameras)
    } catch (caught) {
      if (revision.current !== reading) throw caught
      if (
        caught instanceof HttpError &&
        (caught.code === 'notFound' ||
          caught.status === 401 ||
          caught.status === 403)
      ) {
        watchChanges.current = false
        setAccess(null)
        setStreams(undefined)
        setSheet(undefined)
        launch.current?.abort()
      } else setAccess(old => (old === undefined ? null : old))
      throw caught
    }
  }, [client, gameId])
  const { read: refresh } = useReadUntilAnswered(read)
  useEffect(() => {
    if (!shown || signedIn !== true) return
    mounted.current = true
    // The first read is the scope's (`scoped` below).
    return () => {
      mounted.current = false
      revision.current++
      launch.current?.abort()
    }
  }, [shown, signedIn, refresh])
  // A camera starting or stopping on the game is its event scope's notice; a
  // role to film given or taken, and a request to film answered, ring the
  // person's bell. Each reads once. Only a read that fails is made again on a
  // timer, until one is answered.
  const scoped = useScreenScope(refresh, client)
  useEffect(() => {
    if (shown && signedIn === true) scoped().catch(() => undefined)
  }, [shown, signedIn, scoped])
  const onBell = useCallback(async (): Promise<void> => {
    if (shown && signedIn === true && watchChanges.current) await refresh()
  }, [shown, signedIn, refresh])
  useUserTopic('badge', onBell, undefined, { readNow: false })

  usePublishingReport(streams, onPublishing)
  const ask = (next: Sheet): void => {
    setSheet({ ...next, asking: ++askings.current })
  }
  const close = (): void => {
    setSheet(undefined)
    setError(undefined)
  }
  const changed = (): void => {
    // A dismissed confirmation can finish after another sheet has opened.
    setSheet(current => (current === sheet ? undefined : current))
    refresh().catch(() => undefined)
  }
  const chooseSource = (source: CameraSource): void => {
    if (sheet?.kind !== 'source' || launch.current != null) return
    const name = sheet.name
    if (source === 'rtmp') {
      ask({ kind: 'rtmp', target: { name, source } })
      return
    }
    const controller = new AbortController()
    launch.current = controller
    setBusy(source)
    setError(undefined)
    const timer = setTimeout(() => {
      if (controller.signal.aborted) return
      controller.abort()
      setError(lstrings.stream_source_too_slow)
    }, 30000)
    controller.signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        if (launch.current === controller) {
          launch.current = undefined
          setBusy(undefined)
        }
      },
      { once: true }
    )
    launchWebCamera(
      {
        client,
        gameId,
        name,
        source,
        onCreated: () => {
          if (!controller.signal.aborted) refresh().catch(() => undefined)
        },
        signal: controller.signal
      },
      link => {
        window.location.assign(link)
      }
    )
      .then(
        result => {
          if (controller.signal.aborted) return
          if (result.kind === 'sheet')
            ask({ kind: 'rtmp', target: result.target })
          else close()
        },
        (caught: unknown) => {
          if (!controller.signal.aborted)
            setError(
              caught instanceof Error ? caught.message : lstrings.common_retry
            )
        }
      )
      .finally(() => {
        clearTimeout(timer)
        if (launch.current === controller) {
          launch.current = undefined
          setBusy(undefined)
        }
      })
  }

  const { active, ended } = orderAngles(streams)
  const chosen =
    sheet != null && 'id' in sheet
      ? [...active, ...ended].find(angle => angle.stream.id === sheet.id)
      : undefined
  const limit = cameraLimit(streams)
  const record = (): void => {
    setError(undefined)
    ask({ kind: 'name' })
  }
  const rtmp = (camera: LiveStream): void => {
    ask({ kind: 'rtmp', target: { stream: camera } })
  }
  const entry = (angle: Angle): Omit<CameraEntry, 'above'> => {
    const { stream: camera, mine } = angle
    const refusal = cameraRefusal(camera, mine)
    return {
      ...angle,
      key: camera.id,
      note:
        refusal ??
        (mine &&
        camera.deviceId != null &&
        camera.localRecording === 'recorded' &&
        camera.deviceModel != null
          ? sprintf(lstrings.stream_angle_not_uploaded, camera.deviceModel)
          : undefined),
      otherError:
        mine && refusal == null ? (camera.lastError ?? undefined) : undefined,
      open: opened.includes(camera.id)
    }
  }
  /** What is drawn from the top of these cameras to their end. */
  const heights = (entries: Array<Omit<CameraEntry, 'above'>>): string =>
    entries
      .map(({ stream: camera, note, otherError, open }) =>
        [camera.id, note, camera.status != null, open, otherError].join(' ')
      )
      .join()
  /** Cameras' rows, below what `above` names. */
  const rows = (angles: Angle[], above: string): CameraEntry[] =>
    angles.map(entry).map((camera, index, all) => ({
      ...camera,
      above: `${above} ${heights(all.slice(0, index))}`
    }))
  const activeRows = rows(active, '')
  const aboveRecord = heights(activeRows)
  const endedRows = rows(ended, `${limit != null} ${aboveRecord}`)
  const row = ({
    stream: camera,
    mine,
    note,
    otherError,
    open,
    above
  }: CameraEntry): React.ReactElement => {
    const id = camera.id
    const remotePhone = mine && camera.deviceId != null
    const belowNote = `${above} ${note}`
    return (
      <>
        <MovedBelow above={above}>
          <CameraRow
            stream={camera}
            mine={mine}
            myId={undefined}
            note={note}
            onTap={tap => {
              if (tap === 'rtmp') rtmp(camera)
              if (tap === 'details') ask({ kind: 'details', id })
              if (tap === 'play' && camera.playableVideoId != null)
                onPlay?.(camera.playableVideoId)
            }}
            onEnd={
              remotePhone && !isEnded(camera)
                ? () => {
                    ask({ kind: 'end', id })
                  }
                : undefined
            }
            onMore={
              phoneStreamActions(camera, mine).length > 0
                ? () => {
                    ask({ kind: 'more', id })
                  }
                : undefined
            }
            onDelete={
              mine && canDeleteCameraVideo(camera)
                ? () => {
                    ask({ kind: 'delete', id, fromDetails: false })
                  }
                : undefined
            }
          />
        </MovedBelow>
        {remotePhone && !isEnded(camera) && (
          <MovedBelow above={belowNote}>
            <Button
              kind="text"
              compact
              label={lstrings.stream_show_url}
              onPress={() => {
                rtmp(camera)
              }}
            />
          </MovedBelow>
        )}
        <RevealBelow above={belowNote} shown={mine && camera.status != null}>
          {camera.status != null && (
            <StreamStatusDetails
              status={camera.status}
              open={open}
              onToggle={() => {
                setOpened(ids =>
                  ids.includes(id)
                    ? ids.filter(one => one !== id)
                    : [...ids, id]
                )
              }}
            />
          )}
        </RevealBelow>
        <RevealBelow
          above={`${belowNote} ${camera.status != null} ${open}`}
          shown={otherError != null}
        >
          <Text style={styles.otherError}>{otherError}</Text>
        </RevealBelow>
      </>
    )
  }

  /** The sheet asked for, while what it is about is there. */
  const asked = (): React.ReactElement<SlidingSheetProps> | null => {
    if (sheet == null) return null
    const key = sheet.asking
    if ('id' in sheet) {
      if (chosen == null) return null
      const { stream, mine } = chosen
      switch (sheet.kind) {
        case 'more':
          return (
            <StreamActionSheet
              key={key}
              visible
              client={client}
              gameId={gameId}
              stream={stream}
              mine={mine}
              elsewhere
              onClose={close}
              onChanged={() => {
                refresh().catch(() => undefined)
              }}
            />
          )
        case 'details':
          return (
            <VideoDetailsSheet
              key={key}
              visible
              stream={stream}
              onPlay={id => {
                close()
                onPlay?.(id)
              }}
              onDeleteVideo={() => {
                ask({ kind: 'delete', id: stream.id, fromDetails: true })
              }}
              onClose={close}
            />
          )
        case 'revoke':
          return (
            <RevokeSheet
              key={key}
              visible
              stream={stream}
              client={client}
              gameId={gameId}
              onCancel={() => {
                rtmp(stream)
              }}
              onRevoked={changed}
            />
          )
        case 'end':
          return (
            <ConfirmSheet
              key={key}
              visible
              title={lstrings.stream_end_title}
              body={lstrings.stream_end_body}
              angle={stream.label}
              confirmLabel={lstrings.stream_row_end}
              id="end-camera"
              onConfirm={async () => {
                await client.endLiveStream(gameId, stream.id)
              }}
              onCancel={close}
              onDone={changed}
            />
          )
        case 'delete':
          return (
            <ConfirmSheet
              key={key}
              visible
              title={lstrings.stream_delete_title}
              body={lstrings.stream_delete_body}
              angle={stream.label}
              confirmLabel={lstrings.stream_details_delete}
              id="delete-video"
              onConfirm={async () => {
                await client.discardLiveStream(gameId, stream.id)
              }}
              onCancel={() => {
                sheet.fromDetails
                  ? ask({ kind: 'details', id: stream.id })
                  : close()
              }}
              onDone={changed}
            />
          )
      }
    }
    switch (sheet.kind) {
      case 'name':
        return (
          <AngleNamePrompt
            key={key}
            visible
            canRecord={false}
            onCancel={close}
            onExternal={name => {
              ask({ kind: 'source', name })
            }}
          />
        )
      case 'source':
        return (
          <CameraSourceSheet
            key={key}
            visible
            onClose={close}
            onChoose={chooseSource}
            busy={busy}
            error={error}
          />
        )
      case 'rtmp':
        return (
          <RtmpUrlSheet
            key={key}
            visible
            client={client}
            gameId={gameId}
            target={sheet.target}
            onClose={changed}
            onCreated={() => {
              refresh().catch(() => undefined)
            }}
            onRevoke={camera => {
              ask({ kind: 'revoke', id: camera.id })
              refresh().catch(() => undefined)
            }}
          />
        )
    }
  }

  const drawn = useCameraPanelView({
    signedIn,
    access,
    camerasRead: streams != null,
    hasCameras: active.length + ended.length > 0,
    hasVideo
  })
  return (
    <>
      <CameraPanelBody view={drawn.view}>
        {drawn.view === 'empty' ? (
          <StreamEmptyState
            client={client}
            access={drawn.access}
            filmingHint={lstrings.stream_empty_external}
            onRecord={record}
            onRequested={() => {
              revision.current++
              setAccess(old =>
                old == null ? old : { ...old, requested: true }
              )
            }}
          />
        ) : (
          <>
            <SectionHeader title={lstrings.stream_cameras_title} />
            <ComingRows rows={activeRows}>{row}</ComingRows>
            <MovedBelow above={aboveRecord}>
              <EasedHolds>
                <StreamPill
                  label={lstrings.stream_record_video}
                  testID="record-video"
                  disabled={limit != null}
                  onPress={record}
                />
              </EasedHolds>
            </MovedBelow>
            <RevealBelow
              above={aboveRecord}
              shown={limit != null}
              resizes
              gapBefore={theme.rem(theme.spaceMdRem)}
            >
              <InPlaceFade id={limit ?? ''} hold>
                <Text style={styles.limit} testID="record-video-limit">
                  {limit}
                </Text>
              </InPlaceFade>
            </RevealBelow>
            <ComingRows rows={endedRows}>{row}</ComingRows>
          </>
        )}
      </CameraPanelBody>
      <SlidingSheets>{asked()}</SlidingSheets>
    </>
  )
}

/** The side of the picture at the front of a camera's row (`Emblem`). */
const EMBLEM_REM = 2.5

const getStyles = cacheStyles((theme: Theme) => ({
  // As the row's own note: its size, under the camera's name.
  otherError: {
    paddingLeft: theme.rem(EMBLEM_REM + theme.spaceSmRem),
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.secondaryTextColor
  },
  limit: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor,
    textAlign: 'center'
  }
}))
