import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppState, Linking, Platform, Text, View } from 'react-native'

import {
  type CameraSource,
  canDeleteCameraVideo,
  type GameLiveStreams,
  type LiveStream,
  type StreamAccess,
  type TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import { observeUpload } from '../../common/observability/upload'
import { EasedHolds } from '../components/EasedHolds'
import { InPlaceFade } from '../components/InPlaceFade'
import { Reveal } from '../components/Reveal'
import { SectionHeader } from '../components/SectionHeader'
import { phoneStreamActions } from '../components/streamActions'
import { useReadUntilAnswered } from '../hooks/useReadUntilAnswered'
import { useScreenScope } from '../hooks/useScreenScope'
import { useUserTopic } from '../hooks/useUserTopic'
import { lstrings, sprintf } from '../locales/strings'
import { usePublishingReport } from '../player/useVideoListRefresh'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { AngleNamePrompt } from './AngleNamePrompt'
import {
  type CameraLinks,
  launchCamera,
  type LinkedCamera
} from './cameraDeepLinks'
import { CameraPanelBody, useCameraPanelView } from './CameraPanelBody'
import { CameraRow } from './CameraRow'
import {
  type Angle,
  cameraLimit,
  cameraRefusal,
  type CameraTap,
  isEnded,
  orderAngles
} from './cameraRowRules'
import { CameraSourceSheet } from './CameraSourceSheet'
import { ComingRows } from './ComingRows'
import { ConfirmSheet } from './ConfirmSheet'
import { deviceId as installId } from './deviceId'
import { MovedBelow } from './MovedBelow'
import {
  type PhoneRecording,
  type PhoneStream,
  phoneStream,
  type PhoneStreamCapabilities,
  type UploadProgress,
  useRecordingsOf
} from './phoneStream'
import { RecordingUploadRow, uploadRowState } from './RecordingUploadRow'
import { RevokeSheet } from './RevokeSheet'
import { type RtmpTarget, RtmpUrlSheet } from './RtmpUrlSheet'
import { StreamActionSheet } from './StreamActionSheet'
import { StreamEmptyState } from './StreamEmptyState'
import {
  StreamingScreen,
  type StreamingSession
} from './StreamingScreen.native'
import { StreamPill } from './StreamPill'
import { useLocalCopies } from './useLocalCopies'
import type { AppStateLike } from './useResumePendingUploads'
import { VideoDetailsSheet } from './VideoDetailsSheet'

/**
 * How long a camera's row may take to make its camera and open its app. Nothing
 * else bounds it: a request on Android has no timeout of its own, and neither
 * do the system's answers about the app, and the sheet stays up until it ends.
 */
export const LAUNCH_LIMIT_MS = 30_000

export interface CameraAnglesPanelProps {
  signedIn: boolean | null
  client: TeamStationClient
  gameId: string
  /** The engine; a test hands in one over a stand-in module. */
  phone?: PhoneStream
  /** This install's id; a test hands in its own. */
  deviceId?: () => Promise<string>
  /** The streaming screen, which a test may replace. */
  Screen?: typeof StreamingScreen
  /** The clipboard; a test hands in its own. */
  copy?: (text: string) => void
  /** Opens the camera apps; a test hands in its own. */
  links?: CameraLinks
  /** The videos this game's cameras are publishing to, each time that changes. */
  onPublishing?: (videoIds: string[]) => void
  /** Whether the game has a video to play. Without one the tab says so here. */
  hasVideo: boolean
  /** Plays one of the game's videos in the player above. */
  onPlay?: (videoId: string) => void
  /** The app's state; a test hands in its own. */
  appState?: AppStateLike
  /** How long a row's launch may take; a test hands in its own. */
  launchLimitMs?: number
}

const systemLinks: CameraLinks = {
  canOpenURL: async url => await Linking.canOpenURL(url),
  openURL: async url => {
    await Linking.openURL(url)
  },
  appInstalled: phoneStream.appInstalled,
  openInApp: phoneStream.openInApp
}

/** The sheet up, or the next once iOS has taken the last away. */
type SheetStep =
  | 'name'
  | 'source'
  | 'rtmp'
  | 'revoke'
  | 'details'
  | 'deleteVideo'
  | 'deleteCopy'
  | 'end'

interface OpenCamera {
  session: StreamingSession
  id: string
}

/**
 * Whether a take is being uploaded, or was cut off in its upload: it then
 * takes no new part, so its angle cannot be recorded again until it lands.
 */
function isUploading(
  recording: PhoneRecording,
  progress: UploadProgress | undefined,
  cancelled: boolean
): boolean {
  if (recording.uploadedAt != null || cancelled) return false
  if (recording.hasPendingUpload || recording.uploadRunning) return true
  return (
    progress != null &&
    progress.state !== 'failed' &&
    progress.state !== 'uploaded'
  )
}

/** What the cameras' rows ask of the panel. */
interface CameraRowActs {
  tap: (tap: CameraTap, stream: LiveStream) => void
  choose: (stream: LiveStream, next: SheetStep) => void
  more: (angle: Angle) => void
}

/**
 * A list of the game's cameras. The panel holds it between renders, so what
 * its rows do goes through `acts`, as the panel's last render has it.
 */
function cameraRows(
  angles: Angle[],
  myId: string | undefined,
  acts: { readonly current: CameraRowActs | undefined }
): React.ReactElement {
  return (
    <ComingRows
      rows={angles.map(angle => ({ ...angle, key: angle.stream.id }))}
    >
      {({ stream, mine }) => {
        const elsewhere = myId != null && stream.deviceId !== myId
        return (
          <CameraRow
            stream={stream}
            mine={mine}
            myId={myId}
            note={
              cameraRefusal(stream, mine) ??
              (mine &&
              elsewhere &&
              stream.localRecording === 'recorded' &&
              stream.deviceModel != null
                ? sprintf(
                    lstrings.stream_angle_not_uploaded,
                    stream.deviceModel
                  )
                : undefined)
            }
            onTap={tap => {
              acts.current?.tap(tap, stream)
            }}
            onEnd={
              mine && elsewhere && stream.deviceId != null && !isEnded(stream)
                ? () => {
                    acts.current?.choose(stream, 'end')
                  }
                : undefined
            }
            onDelete={
              mine && canDeleteCameraVideo(stream)
                ? () => {
                    acts.current?.choose(stream, 'deleteVideo')
                  }
                : undefined
            }
            onMore={
              phoneStreamActions(stream, mine).length > 0
                ? () => {
                    acts.current?.more({ stream, mine })
                  }
                : undefined
            }
          />
        )
      }}
    </ComingRows>
  )
}

/**
 * The phone's camera area on a game's Videos tab.
 *
 * - "No videos", while the game has no video and no camera (`StreamEmptyState`).
 * - A row for every camera on the game (`CameraRow`), the caller's first, then
 *   other people's: what it is doing, how long it has run, and what can be
 *   done with it. Ended cameras go at the bottom, below Record Video.
 * - A row for every take on this phone that TeamStation does not have yet,
 *   with Upload Recording.
 * - Record Video, which steps through setup: the angle's name, then this
 *   phone's camera or an external one: its make, then its own app or, for any
 *   other camera, its RTMP URL. Disabled with the reason beside it at either
 *   limit on cameras.
 *
 * It asks `streamAccess` first, and only somebody who may film reads the
 * cameras: anybody else is answered `404` for them. It asks again each time the
 * cameras are read, so a filming role taken away takes Record Video with it. A
 * person who has asked to film is asked for at the same pace, and nothing else
 * is read for them, so their approval brings Record Video up. Anybody else is
 * asked for only when the app comes back to the front. Whoever it is, a read
 * that fails is made again on a timer until one is answered
 * (`useReadUntilAnswered`). Leaving the game takes the panel away, so coming
 * back to it asks afresh.
 */
export function CameraAnglesPanel(
  props: CameraAnglesPanelProps
): React.ReactElement {
  const { signedIn, client, hasVideo } = props
  return signedIn === true ? (
    <SignedInCameraAnglesPanel {...props} />
  ) : (
    <SignedOutCameraAnglesPanel
      signedIn={signedIn}
      client={client}
      hasVideo={hasVideo}
    />
  )
}

/** "No videos", for nobody signed in: it asks and listens for nothing. */
function SignedOutCameraAnglesPanel({
  signedIn,
  client,
  hasVideo
}: {
  signedIn: false | null
  client: TeamStationClient
  hasVideo: boolean
}): React.ReactElement {
  const { view } = useCameraPanelView({
    signedIn,
    access: null,
    camerasRead: false,
    hasCameras: false,
    hasVideo
  })
  return (
    <CameraPanelBody view={view}>
      <StreamEmptyState
        client={client}
        access={null}
        onRecord={() => {}}
        onRequested={() => {}}
      />
    </CameraPanelBody>
  )
}

function SignedInCameraAnglesPanel(
  props: Omit<CameraAnglesPanelProps, 'signedIn'>
): React.ReactElement {
  const {
    client,
    gameId,
    phone = phoneStream,
    deviceId = installId,
    Screen = StreamingScreen,
    copy,
    links = systemLinks,
    hasVideo,
    onPlay,
    appState = AppState,
    launchLimitMs = LAUNCH_LIMIT_MS
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  /** Undefined until it answers; null when it could not. */
  const [access, setAccess] = useState<StreamAccess | null | undefined>(
    undefined
  )
  const [streams, setStreams] = useState<GameLiveStreams | undefined>(undefined)
  const [myId, setMyId] = useState<string | undefined>(undefined)
  const [capabilities, setCapabilities] = useState<
    PhoneStreamCapabilities | undefined
  >(undefined)
  const takesOnPhone = useRecordingsOf(phone)
  const { recordings, refresh } = takesOnPhone
  /** Each upload's latest word, from the engine or from the press itself. */
  const [progress, setProgress] = useState<Record<string, UploadProgress>>({})
  /** Takes whose upload was cancelled here, back to their button. */
  const [cancelled, setCancelled] = useState<Record<string, true>>({})
  const [message, setMessage] = useState<string | undefined>(undefined)
  /** The camera whose "…" sheet is up. */
  const [sheet, setSheet] = useState<Angle | undefined>(undefined)
  /** The one it was last opened for, drawn until it has slid away. */
  const [sheetFor, setSheetFor] = useState<Angle | undefined>(undefined)
  /** Bumped each time it opens, so it starts afresh. */
  const [sheetKey, setSheetKey] = useState(0)
  const [step, setStep] = useState<SheetStep | undefined>(undefined)
  /** The step that waits for iOS to finish taking the last sheet away. */
  const [nextStep, setNextStep] = useState<SheetStep | undefined>(undefined)
  /** Bumped each time the prompt opens, so it opens empty. */
  const [promptKey, setPromptKey] = useState(0)
  /** The angle's name, carried from the prompt to the camera's make. */
  const [angleName, setAngleName] = useState('')
  /** Why the camera's row went nowhere, shown on the sheet that is still up. */
  const [sourceError, setSourceError] = useState<string | undefined>(undefined)
  const [rtmp, setRtmp] = useState<RtmpTarget | undefined>(undefined)
  /** Bumped each time the RTMP sheet opens, so it asks afresh. */
  const [rtmpKey, setRtmpKey] = useState(0)
  const [revoking, setRevoking] = useState<LiveStream | undefined>(undefined)
  /** The camera Video details, delete or End is about. */
  const [chosen, setChosen] = useState<LiveStream | undefined>(undefined)
  /** Where a delete's Cancel goes back to. */
  const [fromDetails, setFromDetails] = useState(false)
  /** The camera to open once the prompt has gone. */
  const [pending, setPending] = useState<OpenCamera | undefined>(undefined)
  const [open, setOpen] = useState<OpenCamera | undefined>(undefined)
  const live = useRef(true)
  /**
   * A row's camera is being made, and its app opened. The sheet stays up with
   * nothing answering until that ends, so no second camera is made, and no app
   * opens over a sheet somebody has left.
   */
  const [launchingSource, setLaunchingSource] = useState<
    CameraSource | undefined
  >(undefined)
  const launchUnderWay = useRef<AbortController | undefined>(undefined)
  /** The sheet up now, for an answer that arrives after the render that asked. */
  const stepNow = useRef(step)
  stepNow.current = step
  const askDeviceId = useRef(deviceId)
  askDeviceId.current = deviceId
  /** The last read of `streamAccess` asked for: an older answer is passed over. */
  const accessRead = useRef(0)
  /** That read failed for some reason other than the game being out of reach. */
  const [accessUnread, setAccessUnread] = useState(false)

  usePublishingReport(streams, props.onPublishing)

  /**
   * Every read of the cameras takes the next number as it starts, and the list
   * a delete answers with takes one as it arrives. `drawn` is the highest
   * whose answer has come: a list numbered below it is older, and passed over.
   */
  const lists = useRef({ last: 0, drawn: 0 })
  const drawList = useCallback((number: number, next: GameLiveStreams) => {
    if (!live.current || number < lists.current.drawn) return
    lists.current.drawn = number
    setStreams(next)
  }, [])
  const readCameras = useCallback(async (): Promise<void> => {
    const number = ++lists.current.last
    drawList(number, await client.liveStreams(gameId))
  }, [client, drawList, gameId])

  // What this person may do, then the cameras for somebody who films. One that
  // fails throws, so that it is made again (`useReadUntilAnswered`).
  const readAll = useCallback(async (): Promise<void> => {
    const reading = ++accessRead.current
    const passedOver = (): boolean =>
      !live.current || reading !== accessRead.current
    try {
      const found = await client.streamAccess(gameId)
      if (passedOver()) return
      setAccess(found)
      setAccessUnread(false)
      if (!found.canFilm) return
    } catch (error) {
      if (!passedOver()) {
        // A weak signal at the field says nothing of what somebody may do, so
        // only a first read that fails, or a game they can no longer see, takes
        // their actions away.
        const unseen = error instanceof HttpError && error.code === 'notFound'
        setAccess(current => (current === undefined || unseen ? null : current))
        setAccessUnread(!unseen)
      }
      throw error
    }
    await readCameras()
  }, [client, gameId, readCameras])
  const { read, failed } = useReadUntilAnswered(readAll, { appState })
  const readAccess = useCallback((): void => {
    read().catch(() => undefined)
  }, [read])
  /** Reads the cameras alone. A failure has the whole read made again. */
  const reloadQuietly = useCallback((): void => {
    readCameras().catch(failed)
  }, [failed, readCameras])
  const { dropCopy } = useLocalCopies({
    client,
    gameId,
    phone,
    streams,
    myId,
    takes: takesOnPhone,
    reload: reloadQuietly
  })

  useEffect(() => {
    live.current = true
    readAccess()
    phone.capabilities().then(
      found => {
        if (live.current) setCapabilities(found)
      },
      () => {}
    )
    askDeviceId.current().then(
      found => {
        if (live.current) setMyId(found)
      },
      () => {}
    )
    return () => {
      live.current = false
      launchUnderWay.current?.abort()
    }
  }, [client, gameId, phone, readAccess])

  useEffect(() => {
    const subscription = appState.addEventListener('change', state => {
      if (state === 'active' && client.token != null) readAccess()
    })
    return () => {
      subscription.remove()
    }
  }, [appState, client, readAccess])

  // Whatever is under way goes on when a filming role is taken away: taking the
  // panel down would take a running camera, or a sheet in use, with it. The
  // next thing they ask of the server says why not.
  const inUse =
    open != null ||
    pending != null ||
    step != null ||
    nextStep != null ||
    sheet != null
  const canFilm = access?.canFilm === true || inUse
  // While the panel is up: what this person may do, and for somebody who
  // films, the cameras and this phone's takes, read again on the game's
  // notices (a camera another phone starts, a recording landing) and the
  // person's bell (a role to film, a request answered), once each. A first
  // read that failed is read again on the next of them, if not before.
  const watches =
    canFilm ||
    access?.requested === true ||
    (access === null && accessUnread && client.token != null)
  const latest = useRef({ watches, canFilm, readAccess, refresh })
  latest.current = { watches, canFilm, readAccess, refresh }
  const readAgain = useCallback(async (): Promise<void> => {
    const now = latest.current
    if (!now.watches) return
    now.readAccess()
    if (now.canFilm) now.refresh()
  }, [])
  const scoped = useScreenScope(readAgain, client)
  useEffect(() => {
    scoped().catch(() => undefined)
  }, [scoped])
  useUserTopic('badge', readAgain, undefined, { readNow: false })

  useEffect(
    () =>
      phone.onUpload(next => {
        setProgress(current => ({ ...current, [next.liveStreamId]: next }))
        if (next.state === 'uploaded') reloadQuietly()
      }),
    [phone, reloadQuietly]
  )

  // iOS presents one modal at a time: the camera waits for the prompt to
  // finish leaving (`onDismiss`). Elsewhere it opens at once.
  useEffect(() => {
    if (step === 'name' || pending == null || Platform.OS === 'ios') return
    setOpen(pending)
    setPending(undefined)
  }, [pending, step])

  const { active, ended } = useMemo(() => orderAngles(streams), [streams])
  // The cameras' rows, held between renders: a take's upload says how far it is
  // four times a second, and draws its own row alone.
  const rowActs = useRef<CameraRowActs | undefined>(undefined)
  const activeRows = useMemo(
    () => cameraRows(active, myId, rowActs),
    [active, myId]
  )
  const endedRows = useMemo(
    () => cameraRows(ended, myId, rowActs),
    [ended, myId]
  )
  const angles = [...active, ...ended]
  const takes = recordings.filter(
    recording =>
      recording.gameId === gameId &&
      recording.uploadedAt == null &&
      recording.liveStreamId !== open?.session.streamId &&
      streams?.discarded.includes(recording.liveStreamId) !== true
  )
  const supported = capabilities?.supported === true
  // While something is in use, the section stays as it was for somebody who
  // films, whatever has been answered since.
  const filmed = useRef<StreamAccess | undefined>(undefined)
  if (access?.canFilm === true) filmed.current = access
  const drawn = useCameraPanelView({
    signedIn: true,
    access: inUse ? (filmed.current ?? access) : access,
    camerasRead: streams != null,
    hasCameras: angles.length + takes.length > 0,
    hasVideo
  })

  const deviceModel = capabilities?.deviceModel ?? ''
  const uploading = (recording: PhoneRecording): boolean =>
    isUploading(
      recording,
      progress[recording.liveStreamId],
      Object.hasOwn(cancelled, recording.liveStreamId)
    )
  /**
   * A take's angle as it is called now. A rename goes to the server, not to the
   * take this phone holds, so the take's own name is only the fallback for a
   * stream the list no longer has.
   */
  const nameOf = (recording: PhoneRecording): string =>
    angles.find(angle => angle.stream.id === recording.liveStreamId)?.stream
      .label ?? recording.angleName
  /**
   * The take of an active camera by this name that is still uploading, if any:
   * asking for that name would film into its stream. An ended camera's take is
   * safe, whatever it is called, as the name now gets a new stream beside it.
   */
  const uploadingNamed = (name: string): boolean =>
    recordings.some(
      recording =>
        recording.gameId === gameId &&
        active.some(angle => angle.stream.id === recording.liveStreamId) &&
        nameOf(recording).toLowerCase() === name.toLowerCase() &&
        uploading(recording)
    )

  /**
   * This phone's stream for an angle: the one it holds under that name, or a
   * new one. Asking without a held stream is what an explicit start is, so a
   * camera somebody ended gets a fresh stream here.
   *
   * `held` is the stream a row stands for. It is asked for by its id, because
   * the name a row shows is not always one the server finds it by: a camera
   * with no stored name is listed by its slot's ("Camera 2").
   */
  const request = async (name: string, held?: string): Promise<OpenCamera> => {
    if (uploadingNamed(name))
      throw new Error(sprintf(lstrings.stream_error_uploading, name))
    const id = myId ?? (await deviceId())
    const { canRecordLocally } = await phone.capabilities()
    const stream = await client.addLiveStream(gameId, name, {
      deviceId: id,
      deviceModel,
      recordsLocally: canRecordLocally,
      ...(held == null ? {} : { heldStreamId: held })
    })
    const url =
      stream.url ?? (await client.revealLiveStream(gameId, stream.id)).url
    if (url == null) throw new Error(lstrings.common_retry)
    return {
      id,
      session: {
        gameId,
        streamId: stream.id,
        url,
        angleName: stream.label,
        localRecording: stream.localRecording
      }
    }
  }

  /** The next sheet, or none. iOS waits for this one to leave (`sheetGone`). */
  const goTo = (next: SheetStep | undefined): void => {
    if (Platform.OS === 'ios' && stepNow.current != null) {
      setStep(undefined)
      setNextStep(next)
    } else setStep(next)
  }

  const sheetGone = (): void => {
    if (nextStep != null) {
      setStep(nextStep)
      setNextStep(undefined)
    }
    if (pending == null) return
    setOpen(pending)
    setPending(undefined)
  }

  const record = (): void => {
    setMessage(undefined)
    setPromptKey(key => key + 1)
    goTo('name')
  }

  const start = async (name: string): Promise<void> => {
    setPending(await request(name))
    goTo(undefined)
  }

  const openRtmp = (target: RtmpTarget): void => {
    setRtmp(target)
    setRtmpKey(key => key + 1)
    goTo('rtmp')
  }

  const launch = (source: LinkedCamera): void => {
    const abort = new AbortController()
    launchUnderWay.current = abort
    setLaunchingSource(source)
    setSourceError(undefined)
    let limit: ReturnType<typeof setTimeout> | undefined
    const tooSlow = new Promise<never>((_resolve, reject) => {
      limit = setTimeout(() => {
        abort.abort()
        reject(new Error(lstrings.stream_source_too_slow))
      }, launchLimitMs)
    })
    Promise.race([
      launchCamera({
        client,
        gameId,
        name: angleName,
        source,
        links,
        os: Platform.OS,
        onCreated: reloadQuietly,
        signal: abort.signal
      }),
      tooSlow
    ])
      .then(
        launched => {
          if (!live.current) return
          if (launched.kind === 'opened') goTo(undefined)
          if (launched.kind === 'sheet') openRtmp(launched.target)
        },
        (error: unknown) => {
          if (!live.current) return
          setSourceError(
            error instanceof Error ? error.message : lstrings.common_retry
          )
        }
      )
      .finally(() => {
        clearTimeout(limit)
        launchUnderWay.current = undefined
        setLaunchingSource(undefined)
      })
  }

  const chooseSource = (source: CameraSource): void => {
    // The sheet takes a moment to slide away, and its rows still answer then.
    // A second tap on Other camera would make a second camera.
    if (step !== 'source' || launchUnderWay.current != null) return
    if (source === 'rtmp') openRtmp({ name: angleName, source })
    else launch(source)
  }

  const reopen = (stream: LiveStream): void => {
    setMessage(undefined)
    const take = recordings.find(one => one.liveStreamId === stream.id)
    if (take != null && uploading(take)) {
      setMessage(sprintf(lstrings.stream_error_uploading, stream.label))
      return
    }
    request(stream.label, stream.id).then(setOpen, (error: unknown) => {
      setMessage(error instanceof Error ? error.message : lstrings.common_retry)
    })
  }

  /** Opens one of the sheets about a camera. */
  const choose = (stream: LiveStream, next: SheetStep): void => {
    setMessage(undefined)
    setChosen(stream)
    setFromDetails(step === 'details')
    goTo(next)
  }

  const tapRow = (tap: CameraTap, stream: LiveStream): void => {
    switch (tap) {
      case 'details':
        choose(stream, 'details')
        break
      case 'play':
        if (stream.playableVideoId != null) onPlay?.(stream.playableVideoId)
        break
      case 'rtmp':
        openRtmp({ stream })
        break
      case 'camera':
        reopen(stream)
        break
      case 'none':
        break
    }
  }

  const upload = (recording: PhoneRecording): void => {
    const id = recording.liveStreamId
    setCancelled(({ [id]: _, ...rest }) => rest)
    setProgress(current => ({
      ...current,
      [id]: {
        liveStreamId: id,
        state: 'exporting',
        fraction: 0,
        bytesSent: 0,
        bytesTotal: 0,
        step: null,
        videoId: null,
        message: null
      }
    }))
    observeUpload(
      async () =>
        await phone.uploadRecording({
          liveStreamId: id,
          apiBase: client.baseUrl,
          token: client.token ?? '',
          title: recording.angleName
        }),
      client.captureAnalytics,
      recording.hasPendingUpload
    ).then(
      () => {
        refresh()
        reloadQuietly()
      },
      (error: unknown) => {
        setProgress(current => ({
          ...current,
          [id]: {
            ...current[id],
            state: 'failed',
            message: error instanceof Error ? error.message : null
          }
        }))
        refresh()
      }
    )
  }

  const cancel = (recording: PhoneRecording): void => {
    const id = recording.liveStreamId
    setCancelled(current => ({ ...current, [id]: true }))
    phone.cancelUpload(id).then(refresh, refresh)
  }

  const limit = cameraLimit(streams)
  /** A camera as the list last gave it, or as it was when it was chosen. */
  const asListed = (stream: LiveStream | undefined): LiveStream | undefined =>
    angles.find(angle => angle.stream.id === stream?.id)?.stream ?? stream
  /** The camera to revoke; the list says whether it went live. */
  const revokeTarget = asListed(revoking)
  const chosenStream = asListed(chosen)
  const chosenTake = recordings.find(
    recording => recording.liveStreamId === chosen?.id
  )
  const takeRows = takes
    .map(recording => ({
      recording,
      state: uploadRowState(
        recording,
        progress[recording.liveStreamId],
        Object.hasOwn(cancelled, recording.liveStreamId)
      ),
      key: recording.liveStreamId
    }))
    .filter(({ state }) => state.kind !== 'done')
  rowActs.current = {
    tap: tapRow,
    choose,
    more: angle => {
      setMessage(undefined)
      setSheet(angle)
      setSheetFor(angle)
      setSheetKey(key => key + 1)
    }
  }

  return (
    <View style={styles.section}>
      <CameraPanelBody view={drawn.view}>
        {drawn.view === 'empty' ? (
          <StreamEmptyState
            client={client}
            access={drawn.access}
            onRecord={record}
            onRequested={() => {
              // A read already on its way predates the request.
              accessRead.current += 1
              setAccess(current =>
                current == null ? current : { ...current, requested: true }
              )
            }}
          />
        ) : (
          <>
            <SectionHeader title={lstrings.stream_cameras_title} />
            {activeRows}
            <ComingRows rows={takeRows}>
              {({ recording, state }) => (
                <RecordingUploadRow
                  recording={recording}
                  name={nameOf(recording)}
                  state={state}
                  onUpload={() => {
                    upload(recording)
                  }}
                  onCancel={() => {
                    cancel(recording)
                  }}
                />
              )}
            </ComingRows>
            {/* On the phones a view fades to its new place whenever it has one,
                whatever moved it, so nothing here names what is above. */}
            <MovedBelow above="" style={styles.section}>
              <EasedHolds>
                <StreamPill
                  label={lstrings.stream_record_video}
                  disabled={limit != null}
                  testID="record-video"
                  onPress={record}
                />
              </EasedHolds>
              <Reveal
                shown={limit != null}
                resizes
                gapBefore={theme.rem(theme.spaceMdRem)}
              >
                <InPlaceFade id={limit ?? ''} hold>
                  <Text style={styles.limit} testID="record-video-limit">
                    {limit}
                  </Text>
                </InPlaceFade>
              </Reveal>
            </MovedBelow>
            {endedRows}
          </>
        )}
      </CameraPanelBody>
      <Reveal
        shown={message != null && drawn.view !== 'nothing'}
        resizes
        gapBefore={theme.rem(theme.spaceMdRem)}
      >
        <InPlaceFade id={message ?? ''} hold>
          <Text style={styles.message} testID="camera-panel-message">
            {message}
          </Text>
        </InPlaceFade>
      </Reveal>
      <AngleNamePrompt
        key={promptKey}
        visible={step === 'name'}
        canRecord={supported}
        onCancel={() => {
          goTo(undefined)
        }}
        onStart={start}
        onExternal={name => {
          setAngleName(name)
          setSourceError(undefined)
          goTo('source')
        }}
        onDismiss={sheetGone}
      />
      <CameraSourceSheet
        visible={step === 'source'}
        onChoose={chooseSource}
        onClose={() => {
          goTo(undefined)
        }}
        onDismiss={sheetGone}
        error={sourceError}
        busy={launchingSource}
      />
      {rtmp != null && (
        <RtmpUrlSheet
          key={`rtmp-${rtmpKey}`}
          visible={step === 'rtmp'}
          client={client}
          gameId={gameId}
          target={rtmp}
          copy={copy}
          onClose={() => {
            goTo(undefined)
            reloadQuietly()
          }}
          onCreated={reloadQuietly}
          onRevoke={stream => {
            setRevoking(stream)
            goTo('revoke')
          }}
          onDismiss={sheetGone}
        />
      )}
      {revoking != null && revokeTarget != null && (
        <RevokeSheet
          visible={step === 'revoke'}
          client={client}
          gameId={gameId}
          stream={revokeTarget}
          onCancel={() => {
            openRtmp({ stream: revoking })
          }}
          onRevoked={() => {
            goTo(undefined)
            reloadQuietly()
          }}
          onDismiss={sheetGone}
        />
      )}
      {chosenStream != null && (
        <>
          <VideoDetailsSheet
            visible={step === 'details'}
            stream={chosenStream}
            take={chosenTake}
            uploading={chosenTake != null && uploading(chosenTake)}
            onPlay={videoId => {
              goTo(undefined)
              onPlay?.(videoId)
            }}
            onDeleteVideo={() => {
              choose(chosenStream, 'deleteVideo')
            }}
            onUpload={take => {
              goTo(undefined)
              upload(take)
            }}
            onDeleteCopy={() => {
              choose(chosenStream, 'deleteCopy')
            }}
            onClose={() => {
              goTo(undefined)
            }}
            onDismiss={sheetGone}
          />
          <ConfirmSheet
            visible={step === 'deleteVideo'}
            title={lstrings.stream_delete_title}
            body={lstrings.stream_delete_body}
            angle={chosenStream.label}
            confirmLabel={lstrings.stream_details_delete}
            id="delete-video"
            onConfirm={async () => {
              const next = await client.discardLiveStream(
                gameId,
                chosenStream.id
              )
              drawList(++lists.current.last, next)
            }}
            onDone={() => {
              goTo(undefined)
              // The list it answered with can be older than what was drawn
              // before it came.
              reloadQuietly()
            }}
            onCancel={() => {
              goTo(fromDetails ? 'details' : undefined)
            }}
            onDismiss={sheetGone}
          />
          <ConfirmSheet
            visible={step === 'deleteCopy'}
            title={lstrings.stream_delete_copy_title}
            body={lstrings.stream_delete_copy_body}
            angle={chosenStream.label}
            confirmLabel={lstrings.stream_details_delete_copy}
            id="delete-copy"
            onConfirm={async () => {
              await dropCopy(chosenStream)
            }}
            onDone={() => {
              goTo('details')
            }}
            onCancel={() => {
              goTo('details')
            }}
            onDismiss={sheetGone}
          />
          <ConfirmSheet
            visible={step === 'end'}
            title={lstrings.stream_end_title}
            body={lstrings.stream_end_body}
            angle={chosenStream.label}
            confirmLabel={lstrings.stream_row_end}
            id="end-camera"
            onConfirm={async () => {
              await client.endLiveStream(gameId, chosenStream.id)
            }}
            onDone={() => {
              goTo(undefined)
              reloadQuietly()
            }}
            onCancel={() => {
              goTo(undefined)
            }}
            onDismiss={sheetGone}
          />
        </>
      )}
      {sheetFor != null && (
        <StreamActionSheet
          key={`actions-${sheetKey}`}
          visible={sheet != null}
          client={client}
          gameId={gameId}
          stream={sheetFor.stream}
          mine={sheetFor.mine}
          elsewhere={sheetFor.stream.deviceId !== myId}
          onClose={() => {
            // An action can finish after another camera's sheet has opened.
            setSheet(current => (current === sheetFor ? undefined : current))
          }}
          onChanged={reloadQuietly}
        />
      )}
      {open != null ? (
        <Screen
          client={client}
          session={open.session}
          deviceId={open.id}
          deviceModel={deviceModel}
          phone={phone}
          onClose={() => {
            setOpen(undefined)
            reloadQuietly()
            refresh()
          }}
        />
      ) : null}
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  section: {
    gap: theme.rem(theme.spaceMdRem)
  },
  limit: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor,
    textAlign: 'center'
  },
  message: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  }
}))
