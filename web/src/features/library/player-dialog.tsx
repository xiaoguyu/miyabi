import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { HlsJsVideo } from '@videojs/react/media/hlsjs-video'
import { I18nProvider } from '@videojs/react/i18n'
import { usePlayer, Video, VideoPlayer } from '@videojs/react/video'
import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject
} from 'react'
import { toast } from 'sonner'

import { describeApiError } from '@/api/client'
import { useLibraryMovie } from '@/api/library'
import { refreshCardBadges } from '@/api/history'
import { movieLabels } from '@/api/metadata'
import { usePlayQualities } from '@/api/play'
import type { Playback, PlaybackResume } from '@/api/play'
import {
  subtitleCuesQuery,
  subtitleKeys,
  useMovieSubtitles,
  useOfferSubtitleCues,
  useSaveSubtitle,
  useSubtitleSearch,
  useUploadSubtitleTo115,
  type SubtitleOffer,
  type SubtitleTrack
} from '@/api/subtitles'
import { InlineError } from '@/components/error-state'
import { LibraryMovieBadges } from '@/components/movie/movie-badges'
import { MovieStats } from '@/components/movie/movie-stats'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import type {
  SubtitleMenuAction,
  SubtitleMenuConfig
} from '@/components/videojs/ui/subtitle-submenu'
import { VideoSkin } from '@/components/videojs/video/skin'
import {
  offerLabels,
  offerSelectionKey,
  PlayerSubtitles,
  SUBTITLES_OFF,
  subtitleOffsetOptions,
  trackLabels,
  trackSelectionKey,
  type ActiveSubtitleTrack
} from '@/features/library/player-subtitles'
import {
  externalPlayerName,
  externalPlayerPlayLabel,
  launchExternalPlayer
} from '@/lib/external-player'
import { createPlaybackProgressQueue } from './playback-progress'

// The subset of the player store the parent needs to snapshot before a quality
// switch. Kept structural so the ref stays decoupled from the store's full type.
type PlayerControls = {
  state: { currentTime: number; duration: number; paused: boolean; playbackRate: number }
  seek: (time: number) => Promise<number>
  setPlaybackRate: (rate: number) => void
  play: () => Promise<void>
}

// A playhead snapshot to re-apply after the media element remounts on a switch.
type PendingSeek = { time: number; rate: number; paused: boolean }

function progressToastID(movieID: number, fileID: string) {
  return `playback-progress-${movieID}-${fileID}`
}

export function LibraryPlayerBody({
  movieId,
  open,
  surfaceRef,
  playback
}: {
  movieId: number
  open: boolean
  surfaceRef: RefObject<HTMLDivElement | null>
  playback: UseQueryResult<Playback>
}) {
  const detail = useLibraryMovie(movieId)
  const [qualitiesRequested, setQualitiesRequested] = useState(false)
  const [playerKey, setPlayerKey] = useState(0)

  // Saved rendition is restored by deriving the effective label from the resume
  // payload; only a manual pick overrides it. No effect/state sync needed.
  const resume = playback.data?.resume
  const resumeApplies = !!resume && resume.file_id === playback.data?.file_id
  const savedLabel = resumeApplies ? resume?.settings?.quality || 'direct' : 'direct'
  const [selectedLabel, setSelectedLabel] = useState<string | null>(null)
  const effectiveLabel = selectedLabel ?? savedLabel
  // Local files are served directly by this server and have no 115 renditions.
  const isLocal = playback.data?.source?.account_id === 'local'
  const needsQualities = effectiveLabel !== 'direct' && !isLocal

  const qualities = usePlayQualities(
    playback.data?.file_id,
    !!playback.data?.file_id && !isLocal && (qualitiesRequested || needsQualities)
  )
  // Remount the player and refresh playback URLs after a transient read error.
  const retryPlayback = () => {
    void playback.refetch()
    if (needsQualities) void qualities.refetch()
    setPlayerKey(key => key + 1)
  }
  const playerRef = useRef<PlayerControls | null>(null)
  // Shared across media remounts and rendition changes within this playback.
  const progressSequenceRef = useRef(0)
  const pendingSeekRef = useRef<PendingSeek | null>(null)

  // Subtitle preferences are per movie, so they apply whichever file resumes.
  // Online subtitles are never auto-fetched or auto-selected on open.
  const queryClient = useQueryClient()
  const subtitles = useMovieSubtitles(movieId, true)
  const [onlineSearchEnabled, setOnlineSearchEnabled] = useState(false)
  const subtitleSearch = useSubtitleSearch(movieId, onlineSearchEnabled)
  const saveSubtitle = useSaveSubtitle(movieId)
  const uploadSubtitle = useUploadSubtitleTo115(movieId)
  const savedSettings = playback.data?.resume?.settings
  const [manualSubtitleKey, setManualSubtitleKey] = useState<string | null>(null)
  // Remember the last mounted track (saved or online) so toggling off via the
  // captions button keeps that single track mounted for one-click restore.
  const [mountedTarget, setMountedTarget] = useState<
    { kind: 'track'; trackID: number } | { kind: 'offer'; offer: SubtitleOffer } | null
  >(null)
  const [offsetChoice, setOffsetChoice] = useState<number | null>(null)
  const subtitleOffset = offsetChoice ?? savedSettings?.subtitle_offset ?? 0
  const subtitleTracks = useMemo(() => subtitles.data ?? [], [subtitles.data])
  const downloadedUrls = useMemo(
    () => new Set(subtitleTracks.map(track => track.source_url).filter(Boolean)),
    [subtitleTracks]
  )
  const onlineOffers = useMemo(
    () => (subtitleSearch.data ?? []).filter(offer => !downloadedUrls.has(offer.url)),
    [subtitleSearch.data, downloadedUrls]
  )
  const defaultLocalTrack = useMemo(() => {
    if (subtitleTracks.length === 0) return null
    const saved = savedSettings?.subtitle
    return subtitleTracks.find(track => String(track.id) === saved) ?? subtitleTracks[0] ?? null
  }, [subtitleTracks, savedSettings?.subtitle])
  const savedSubtitleKey = useMemo(() => {
    if (!defaultLocalTrack) return SUBTITLES_OFF
    if (savedSettings?.subtitle === SUBTITLES_OFF) return SUBTITLES_OFF
    return trackSelectionKey(defaultLocalTrack.id)
  }, [defaultLocalTrack, savedSettings?.subtitle])
  const effectiveSubtitleKey = manualSubtitleKey ?? savedSubtitleKey
  const subtitleVisible = effectiveSubtitleKey !== SUBTITLES_OFF

  const effectiveTarget = useMemo<
    { kind: 'track'; trackID: number } | { kind: 'offer'; offer: SubtitleOffer } | null
  >(() => {
    if (mountedTarget) {
      if (mountedTarget.kind === 'track') {
        if (subtitleTracks.some(track => track.id === mountedTarget.trackID)) {
          return mountedTarget
        }
      } else {
        return mountedTarget
      }
    }
    return defaultLocalTrack ? { kind: 'track', trackID: defaultLocalTrack.id } : null
  }, [mountedTarget, subtitleTracks, defaultLocalTrack])

  const activeLocalTrack = useMemo(() => {
    if (effectiveTarget?.kind !== 'track') return null
    return subtitleTracks.find(track => track.id === effectiveTarget.trackID) ?? null
  }, [effectiveTarget, subtitleTracks])
  const activeOffer = effectiveTarget?.kind === 'offer' ? effectiveTarget.offer : null
  const selectedOffer =
    effectiveSubtitleKey.startsWith('offer:') &&
    activeOffer?.url === effectiveSubtitleKey.slice('offer:'.length)
      ? activeOffer
      : null
  const selectedLocalTrack =
    effectiveSubtitleKey.startsWith('track:') &&
    activeLocalTrack &&
    String(activeLocalTrack.id) === effectiveSubtitleKey.slice('track:'.length)
      ? activeLocalTrack
      : null

  const localTrackCues = useQuery({
    ...subtitleCuesQuery(movieId, activeLocalTrack?.id ?? 0),
    enabled: activeLocalTrack !== null
  })
  const offerCues = useOfferSubtitleCues(movieId, activeOffer)

  useEffect(() => {
    if (!localTrackCues.isError || !selectedLocalTrack) return
    toast.error('字幕加载失败', {
      id: `local-subtitle-error-${movieId}-${selectedLocalTrack.id}`,
      description: describeApiError(localTrackCues.error)
    })
  }, [movieId, localTrackCues.isError, localTrackCues.error, selectedLocalTrack])

  useEffect(() => {
    if (!offerCues.isError || !selectedOffer) return
    toast.error('在线字幕加载失败', {
      id: `online-subtitle-error-${movieId}-${selectedOffer.url}`,
      description: describeApiError(offerCues.error)
    })
  }, [movieId, offerCues.isError, offerCues.error, selectedOffer])

  const localSubtitleOptions = useMemo(() => {
    const labels = trackLabels(subtitleTracks)
    return subtitleTracks.map((track, index) => ({
      value: trackSelectionKey(track.id),
      label: labels[index] ?? track.name
    }))
  }, [subtitleTracks])

  const onlineSubtitleOptions = useMemo(() => {
    const labels = offerLabels(onlineOffers)
    return onlineOffers.map((offer, index) => ({
      value: offerSelectionKey(offer.url),
      label: labels[index] ?? offer.name,
      badge: offer.format.toUpperCase()
    }))
  }, [onlineOffers])

  const activeTrackKey = activeLocalTrack
    ? trackSelectionKey(activeLocalTrack.id)
    : activeOffer
      ? offerSelectionKey(activeOffer.url)
      : null
  const activeTrackLabel = activeLocalTrack
    ? (localSubtitleOptions.find(item => item.value === activeTrackKey)?.label ??
      activeLocalTrack.name)
    : activeOffer
      ? (onlineSubtitleOptions.find(item => item.value === activeTrackKey)?.label ??
        activeOffer.name)
      : ''
  const activeTrackLanguage = activeLocalTrack?.language ?? activeOffer?.language ?? ''
  const activeTrackCues = activeLocalTrack
    ? localTrackCues.data
    : activeOffer
      ? offerCues.data
      : undefined

  const activeSubtitleTrack = useMemo<ActiveSubtitleTrack | null>(() => {
    if (!activeTrackKey || !activeTrackCues) return null
    return {
      key: activeTrackKey,
      label: activeTrackLabel,
      language: activeTrackLanguage,
      cues: activeTrackCues
    }
  }, [activeTrackKey, activeTrackLabel, activeTrackLanguage, activeTrackCues])

  // Only persist explicit saved-track picks or disabling a saved track;
  // toggling a temporary online subtitle does not overwrite saved preferences.
  const subtitleChoice = useMemo(() => {
    if (manualSubtitleKey === null) return undefined
    if (manualSubtitleKey.startsWith('track:')) {
      return manualSubtitleKey.slice('track:'.length)
    }
    if (manualSubtitleKey === SUBTITLES_OFF && activeOffer === null) {
      return SUBTITLES_OFF
    }
    return undefined
  }, [manualSubtitleKey, activeOffer])

  const is115Source =
    detail.data?.source === '115' || Boolean(detail.data?.file_sources?.includes('115'))
  const subtitleActionBusy = saveSubtitle.isPending || uploadSubtitle.isPending

  const subtitleMenu = useMemo<SubtitleMenuConfig>(() => {
    const promoteSavedTrack = (sourceOfferURL: string, savedTrack: SubtitleTrack) => {
      queryClient.setQueryData<SubtitleTrack[]>(subtitleKeys.tracks(movieId), previous => {
        const list = previous ?? []
        const exists = list.some(item => item.id === savedTrack.id)
        return exists
          ? list.map(item => (item.id === savedTrack.id ? savedTrack : item))
          : [...list, savedTrack]
      })
      // When an existing local-only track of the same kind is kept on disk,
      // UploadTo115 returns it untouched; do not overwrite its cues cache or switch away.
      if (savedTrack.source_url !== sourceOfferURL) return
      if (offerCues.data) {
        queryClient.setQueryData(subtitleKeys.cues(movieId, savedTrack.id), offerCues.data)
      }
      setMountedTarget(previous =>
        previous?.kind === 'offer' && previous.offer.url === sourceOfferURL
          ? { kind: 'track', trackID: savedTrack.id }
          : previous
      )
      setManualSubtitleKey(previous =>
        previous === offerSelectionKey(sourceOfferURL) ? trackSelectionKey(savedTrack.id) : previous
      )
    }

    const handleSubtitleValueChange = (value: string) => {
      if (value.startsWith('offer:')) {
        const url = value.slice('offer:'.length)
        const offer =
          onlineOffers.find(item => item.url === url) ??
          subtitleSearch.data?.find(item => item.url === url) ??
          null
        if (offer) {
          if (activeOffer?.url === offer.url && offerCues.isError) {
            void offerCues.refetch()
          } else {
            setMountedTarget(previous =>
              previous?.kind === 'offer' && previous.offer.url === offer.url
                ? previous
                : { kind: 'offer', offer }
            )
          }
        }
        setManualSubtitleKey(value)
        return
      }
      if (value.startsWith('track:')) {
        const trackID = Number(value.slice('track:'.length))
        if (Number.isFinite(trackID)) {
          if (activeLocalTrack?.id === trackID && localTrackCues.isError) {
            void localTrackCues.refetch()
          } else {
            setMountedTarget(previous =>
              previous?.kind === 'track' && previous.trackID === trackID
                ? previous
                : { kind: 'track', trackID }
            )
          }
        }
      }
      setManualSubtitleKey(value)
    }

    const onlineStatus: SubtitleMenuConfig['onlineStatus'] = !onlineSearchEnabled
      ? 'idle'
      : subtitleSearch.isPending
        ? 'loading'
        : subtitleSearch.isError
          ? 'error'
          : onlineSubtitleOptions.length === 0
            ? 'empty'
            : 'ready'

    const selectedOptionLabel =
      localSubtitleOptions.find(opt => opt.value === effectiveSubtitleKey)?.label ??
      onlineSubtitleOptions.find(opt => opt.value === effectiveSubtitleKey)?.label
    const selectedFetching =
      (selectedOffer !== null && (offerCues.isPending || offerCues.isFetching)) ||
      (selectedLocalTrack !== null && (localTrackCues.isPending || localTrackCues.isFetching))
    const selectedOfferFailed = selectedOffer !== null && offerCues.isError
    const selectedLocalFailed = selectedLocalTrack !== null && localTrackCues.isError
    const selectedOfferReady = selectedOffer !== null && Boolean(offerCues.data)
    const valueLabel =
      effectiveSubtitleKey === SUBTITLES_OFF
        ? '关闭'
        : selectedFetching
          ? '加载中…'
          : selectedOfferFailed || selectedLocalFailed
            ? '加载失败'
            : (selectedOptionLabel ?? '关闭')

    const actions: SubtitleMenuAction[] = []
    if (selectedOfferFailed) {
      actions.push({
        id: 'retry-offer',
        label: offerCues.isFetching ? '正在重新加载…' : '重新加载当前字幕',
        disabled: offerCues.isFetching,
        keepOpen: true,
        onClick: () => void offerCues.refetch()
      })
    } else if (selectedLocalFailed) {
      actions.push({
        id: 'retry-local',
        label: localTrackCues.isFetching ? '正在重新加载…' : '重新加载当前字幕',
        disabled: localTrackCues.isFetching,
        keepOpen: true,
        onClick: () => void localTrackCues.refetch()
      })
    } else if (selectedOfferReady && selectedOffer && !downloadedUrls.has(selectedOffer.url)) {
      const targetOffer = selectedOffer
      actions.push({
        id: 'save-local',
        label: saveSubtitle.isPending ? '正在保存到本地…' : '保存当前字幕到本地',
        disabled: subtitleActionBusy,
        keepOpen: true,
        onClick: () => {
          saveSubtitle.mutate(targetOffer, {
            onSuccess: track => {
              promoteSavedTrack(targetOffer.url, track)
              toast.success(`已保存字幕「${track.name}」`)
            }
          })
        }
      })
      if (is115Source) {
        actions.push({
          id: 'upload-115',
          label: uploadSubtitle.isPending ? '正在上传到 115…' : '上传当前字幕到 115',
          disabled: subtitleActionBusy,
          keepOpen: true,
          onClick: () => {
            uploadSubtitle.mutate(targetOffer, {
              onSuccess: result => {
                promoteSavedTrack(targetOffer.url, result.track)
                toast.success(
                  result.created_folder
                    ? `已创建同名文件夹并移动视频，字幕「${result.file_name}」已上传至 115`
                    : result.moved_video
                      ? `已移入同名文件夹，字幕「${result.file_name}」已上传至 115`
                      : `字幕「${result.file_name}」已上传至 115`
                )
              }
            })
          }
        })
      }
    }

    return {
      value: effectiveSubtitleKey,
      valueLabel,
      onValueChange: handleSubtitleValueChange,
      localOptions: localSubtitleOptions,
      onlineOptions: onlineSubtitleOptions,
      onlineStatus,
      onRetryOnline: () => void subtitleSearch.refetch(),
      actions,
      onOpenChange: open => {
        if (open) setOnlineSearchEnabled(true)
      }
    }
  }, [
    queryClient,
    movieId,
    onlineSearchEnabled,
    onlineOffers,
    subtitleSearch,
    onlineSubtitleOptions,
    localSubtitleOptions,
    effectiveSubtitleKey,
    selectedOffer,
    selectedLocalTrack,
    activeOffer,
    activeLocalTrack,
    offerCues,
    localTrackCues,
    downloadedUrls,
    saveSubtitle,
    uploadSubtitle,
    subtitleActionBusy,
    is115Source
  ])

  const directSource = playback.data?.sources?.find(item => item.type === 'video/mp4')
  const originalSource = directSource ?? playback.data?.sources?.[0]

  // Wait for the rendition list before mounting when a non-original rendition is
  // restored, so we start on it instead of the original then remounting.
  const waitingQuality = needsQualities && !qualities.data && !qualities.isError

  const matchedSource = needsQualities
    ? qualities.data?.sources.find(item => item.label === effectiveLabel)
    : undefined
  const source = matchedSource ?? originalSource
  const qualityValue =
    matchedSource?.src ??
    (directSource ? 'direct' : (qualities.data?.sources?.[0]?.src ?? originalSource?.src ?? ''))
  const qualityOptions = useMemo(() => {
    const options = (qualities.data?.sources ?? []).map(item => ({
      value: item.src,
      label: item.label
    }))
    if (directSource) {
      options.unshift({ value: 'direct', label: '原画' })
    } else if (options.length === 0 && originalSource) {
      options.push({ value: originalSource.src, label: originalSource.label })
    }
    return options
  }, [directSource, originalSource, qualities.data])
  // Persist the rendition only once the list resolved. A saved rendition the
  // list no longer offers is replaced by the original, so later opens stop
  // waiting for the list. While the list is pending or failed, omit it so the
  // backend keeps the previously saved rendition.
  const qualityForSave = needsQualities
    ? qualities.data
      ? (matchedSource?.label ?? 'direct')
      : undefined
    : directSource
      ? 'direct'
      : (originalSource?.label ?? 'direct')

  const handleQualityChange = (value: string) => {
    if (value === qualityValue) return
    // Snapshot the playhead before the media element remounts so the new
    // rendition resumes where the old one left off instead of restarting at 0.
    // Keep an existing snapshot when the new media has not produced a time yet.
    const current = playerRef.current
    if (current) {
      const time = current.state.currentTime
      if (Number.isFinite(time) && time > 0) {
        pendingSeekRef.current = {
          time,
          rate: current.state.playbackRate,
          paused: current.state.paused
        }
      } else if (!pendingSeekRef.current) {
        pendingSeekRef.current = {
          time: 0,
          rate: current.state.playbackRate,
          paused: current.state.paused
        }
      }
    }
    if (value === 'direct') {
      setSelectedLabel('direct')
      return
    }
    const next = qualities.data?.sources.find(item => item.src === value)
    if (next) setSelectedLabel(next.label)
  }
  const error = playback.isError
  const playerReady = !!source && !error && !waitingQuality
  const focusedOnOpen = useRef(false)

  // The player mounts only after the playback source resolves; move focus onto
  // it so keyboard shortcuts work immediately instead of staying on the dialog.
  useEffect(() => {
    if (!open) {
      focusedOnOpen.current = false
      return
    }
    if (!playerReady || focusedOnOpen.current) return
    const skin = surfaceRef.current?.querySelector<HTMLElement>('[data-player-focus]')
    if (!skin) return
    focusedOnOpen.current = true
    skin.focus({ preventScroll: true })
  }, [open, playerReady, surfaceRef])

  const title = detail.data?.title || detail.data?.code || '播放'
  const hls = source?.type.includes('mpegurl') ?? false

  return (
    <>
      <div
        ref={surfaceRef}
        tabIndex={-1}
        className="relative flex aspect-video max-h-[55%] w-full shrink-0 items-center justify-center bg-black outline-none lg:aspect-auto lg:max-h-none lg:min-h-0 lg:w-auto lg:min-w-0 lg:flex-1"
      >
        {playerReady ? (
          <I18nProvider locale="zh-CN">
            <VideoPlayer key={playerKey} title={title}>
              <VideoSkin
                data-player-focus=""
                className="aspect-video max-h-full w-full rounded-none! [font-family:var(--font-sans)] [--media-font-family:var(--font-sans)]"
                qualityOptions={qualityOptions}
                qualityValue={qualityValue}
                onQualityChange={handleQualityChange}
                movieId={movieId}
                movieName={detail.data?.code}
                onRetry={retryPlayback}
                onSettingsOpen={() => {
                  setQualitiesRequested(true)
                  setOnlineSearchEnabled(true)
                }}
                subtitleMenu={subtitleMenu}
                subtitleOffsetMenu={
                  effectiveTarget !== null
                    ? {
                        options: subtitleOffsetOptions,
                        value: String(subtitleOffset),
                        onValueChange: value => setOffsetChoice(Number(value))
                      }
                    : undefined
                }
              >
                {hls ? (
                  <HlsJsVideo
                    source={{
                      src: source.src,
                      type: 'application/vnd.apple.mpegurl',
                      preferPlayback: 'mse'
                    }}
                    playsInline
                    autoPlay
                  />
                ) : (
                  <Video src={source.src} playsInline autoPlay />
                )}
              </VideoSkin>
              {activeSubtitleTrack !== null ? (
                <PlayerSubtitles
                  sourceKey={qualityValue}
                  track={activeSubtitleTrack}
                  visible={subtitleVisible}
                  offset={subtitleOffset}
                  onVisibleChange={nextVisible => {
                    if (!nextVisible) {
                      setManualSubtitleKey(SUBTITLES_OFF)
                      return
                    }
                    setManualSubtitleKey(activeSubtitleTrack.key)
                  }}
                />
              ) : null}
              <PlaybackSync
                movieId={movieId}
                open={open}
                fileID={playback.data?.file_id}
                progressGeneration={playback.data?.progress_generation}
                progressSequenceRef={progressSequenceRef}
                resume={playback.data?.resume}
                sourceKey={qualityValue}
                quality={qualityForSave}
                subtitle={subtitleChoice}
                subtitleOffset={offsetChoice ?? undefined}
                playerRef={playerRef}
                pendingSeekRef={pendingSeekRef}
              />
            </VideoPlayer>
          </I18nProvider>
        ) : error ? (
          <InlineError
            onRetry={() => void playback.refetch()}
            retrying={playback.isFetching}
            retryLabel="重试"
          >
            播放地址加载失败
          </InlineError>
        ) : (
          <div className="flex items-center gap-2 text-sm text-white/70">
            <Spinner />
            正在加载播放地址
          </div>
        )}
      </div>
      <aside className="min-h-0 min-w-0 flex-1 scroll-fade-y overflow-y-auto overscroll-contain border-t bg-background p-5 lg:w-[26rem] lg:flex-none lg:border-t-0 lg:border-l">
        <MovieInfo detail={detail} movieId={movieId} />
      </aside>
    </>
  )
}

function PlaybackSync({
  movieId,
  open,
  fileID,
  progressGeneration,
  progressSequenceRef,
  resume,
  sourceKey,
  quality,
  subtitle,
  subtitleOffset,
  playerRef,
  pendingSeekRef
}: {
  movieId: number
  open: boolean
  fileID?: string
  progressGeneration?: string
  progressSequenceRef: RefObject<number>
  resume?: PlaybackResume
  sourceKey: string
  quality?: string
  /** Undefined until the subtitle tracks report a choice; omitted keeps the saved one. */
  subtitle?: string
  /** Undefined until changed in this session; omitted keeps the saved offset. */
  subtitleOffset?: number
  playerRef: RefObject<PlayerControls | null>
  pendingSeekRef: RefObject<PendingSeek | null>
}) {
  // Bare store access does not subscribe, so the continuously changing
  // currentTime no longer re-renders this component on every frame. Only the
  // low-frequency paused/duration/rate values are subscribed.
  const player = usePlayer()
  // Pause before the dialog's exit animation starts so video decoding does not
  // compete with the closing transition.
  useEffect(() => {
    if (!open) player.pause()
  }, [open, player])
  const paused = usePlayer(state => state.paused)
  const duration = usePlayer(state => state.duration)
  const playbackRate = usePlayer(state => state.playbackRate)
  const queryClient = useQueryClient()
  const resumed = useRef(false)
  // Autoplay can advance before the asynchronous resume seek completes. Until
  // it settles, save the intended resume position rather than that early frame.
  const restoringPositionRef = useRef<number | null>(
    resume && resume.file_id === fileID && resume.position > 0 ? resume.position : null
  )
  const appliedSeekKey = useRef<string | null>(null)
  // The source for which the media has been observed at duration 0, i.e. a
  // fresh load. A carry-over seek waits for this so it never runs against the
  // previous source's still-valid duration.
  const resetForSource = useRef<string | null>(null)
  // The media element is detached before this component's cleanup runs, which
  // resets the player store to its initial zero state. Keep the last valid
  // snapshot in a ref, without subscribing React to currentTime, so the final
  // save still has a position.
  const lastProgress = useRef<{
    currentTime: number
    duration: number
    playbackRate: number
  } | null>(null)
  // Keep retrying after a failed save even while playback is paused.
  const saveFailed = useRef(false)
  const saveRetryDelay = useRef(5000)
  const saveRetryAt = useRef(0)
  const [progressQueue] = useState(createPlaybackProgressQueue)
  const lastSettledSequence = useRef(0)

  // Expose the live player so the parent can snapshot the playhead before it
  // swaps rendition (the media element remounts and would otherwise reset to 0).
  useEffect(() => {
    playerRef.current = player
    return () => {
      playerRef.current = null
    }
  }, [player, playerRef])

  useEffect(() => {
    if (fileID) lastProgress.current = null
    saveFailed.current = false
    saveRetryDelay.current = 5000
    saveRetryAt.current = 0
    const sync = () => {
      const { currentTime, duration, playbackRate } = player.state
      if (!(currentTime > 0) || !(duration > 0)) return
      lastProgress.current = { currentTime, duration, playbackRate }
    }
    sync()
    return player.subscribe(sync)
  }, [fileID, player])

  // Single source of truth for persisting progress and settings. As an effect
  // event it reads the current player state, quality and subtitle at call time
  // while keeping a stable identity for the heartbeat.
  const saveProgress = useEffectEvent(
    async (
      targetFileID = fileID,
      targetMovieID = movieId,
      options?: { keepalive?: boolean }
    ): Promise<boolean> => {
      if (!targetFileID) return true
      const live = player.state
      const progress =
        live.duration > 0
          ? {
              currentTime: live.currentTime,
              duration: live.duration,
              playbackRate: live.playbackRate
            }
          : lastProgress.current
      const snapshot =
        progress && restoringPositionRef.current !== null
          ? {
              ...progress,
              currentTime: Math.min(
                restoringPositionRef.current,
                Math.max(0, progress.duration - 1)
              )
            }
          : progress
      if (!snapshot || !(snapshot.currentTime > 0) || !(snapshot.duration > 0)) return true
      const sequence = ++progressSequenceRef.current
      const toastID = progressToastID(targetMovieID, targetFileID)
      try {
        await progressQueue.save(
          {
            movieID: targetMovieID,
            fileID: targetFileID,
            position: snapshot.currentTime,
            duration: snapshot.duration,
            settings: {
              rate: snapshot.playbackRate,
              ...(quality ? { quality } : {}),
              ...(subtitle ? { subtitle } : {}),
              ...(subtitleOffset !== undefined ? { subtitle_offset: subtitleOffset } : {})
            },
            version: progressGeneration ? { generation: progressGeneration, sequence } : undefined
          },
          options?.keepalive
        )
        if (sequence < lastSettledSequence.current) return true
        lastSettledSequence.current = sequence
        saveFailed.current = false
        saveRetryDelay.current = 5000
        saveRetryAt.current = 0
        toast.dismiss(toastID)
        return true
      } catch (error) {
        if (sequence < lastSettledSequence.current) return false
        lastSettledSequence.current = sequence
        const firstFailure = !saveFailed.current
        saveFailed.current = true
        const delay = saveRetryDelay.current
        saveRetryAt.current = Date.now() + delay
        saveRetryDelay.current = Math.min(delay * 2, 60_000)
        if (firstFailure) {
          toast.error('播放进度保存失败', {
            id: toastID,
            description: describeApiError(error),
            duration: 8000
          })
        }
        return false
      }
    }
  )

  // Restore the saved position and speed once the media is ready.
  useEffect(() => {
    if (resumed.current || !fileID || !resume || resume.file_id !== fileID) return
    if (!Number.isFinite(duration) || duration <= 0) return
    resumed.current = true
    const rate = resume.settings?.rate
    if (rate && rate > 0) player.setPlaybackRate(rate)
    if (resume.position > 0) {
      const finishRestore = () => {
        restoringPositionRef.current = null
      }
      void player
        .seek(Math.min(resume.position, Math.max(0, duration - 1)))
        .then(finishRestore, finishRestore)
    }
  }, [duration, fileID, resume, player])

  // Mark each source that reaches a zero duration so a not-yet-reloaded new
  // source is never mistaken for a ready one.
  useEffect(() => {
    if (!Number.isFinite(duration) || duration <= 0) {
      resetForSource.current = sourceKey
    }
  }, [sourceKey, duration])

  // Re-apply the playhead snapshot after a rendition switch, only once the new
  // source has actually loaded (observed a duration reset, then a duration).
  useEffect(() => {
    const pending = pendingSeekRef.current
    if (!pending || appliedSeekKey.current === sourceKey) return
    if (resetForSource.current !== sourceKey) return
    if (!Number.isFinite(duration) || duration <= 0) return
    const target = Math.min(pending.time, Math.max(0, duration - 1))
    appliedSeekKey.current = sourceKey
    player
      .seek(target)
      .then(() => {
        if (pendingSeekRef.current === pending) pendingSeekRef.current = null
      })
      .catch(() => {
        // Allow a retry on the next duration change.
        appliedSeekKey.current = null
      })
    if (pending.rate > 0) player.setPlaybackRate(pending.rate)
    if (!pending.paused) void player.play().catch(() => {})
  }, [sourceKey, duration, player, pendingSeekRef])

  // Persist speed, quality and subtitle changes promptly; the heartbeat also carries them.
  useEffect(() => {
    void saveProgress()
  }, [playbackRate, quality, subtitle, subtitleOffset])

  useEffect(() => {
    if (!fileID) return
    const timer = setInterval(() => {
      // While paused, retry a failed save with backoff; while playing, the
      // regular heartbeat already carries the latest position.
      if (!player.state.paused || (saveFailed.current && Date.now() >= saveRetryAt.current)) {
        void saveProgress(fileID, movieId)
      }
    }, 5000)
    return () => {
      clearInterval(timer)
      // Closing a dialog stays on the ordinary serial path. Only pagehide
      // bypasses it; its request is independently protected by server versions.
      void saveProgress(fileID, movieId).then(saved => {
        if (saved) void refreshCardBadges(queryClient)
      })
    }
  }, [fileID, movieId, player, queryClient])

  // React cleanup does not run when a tab is closed or navigated away from, so
  // send the final progress with fetch keepalive on pagehide as well.
  useEffect(() => {
    if (!fileID) return
    const saveOnPageHide = () => {
      void saveProgress(fileID, movieId, { keepalive: true })
    }
    window.addEventListener('pagehide', saveOnPageHide)
    return () => window.removeEventListener('pagehide', saveOnPageHide)
  }, [fileID, movieId])

  useEffect(() => {
    if (!paused) return
    void saveProgress()
  }, [paused])

  return null
}

function MovieInfo({
  detail,
  movieId
}: {
  detail: ReturnType<typeof useLibraryMovie>
  movieId: number
}) {
  const movie = detail.data

  if (detail.isError) {
    return (
      <InlineError
        onRetry={() => void detail.refetch()}
        retrying={detail.isFetching}
        retryLabel="重试"
      >
        影片信息加载失败
      </InlineError>
    )
  }

  if (!movie) {
    return <MovieInfoSkeleton />
  }

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="frosted">{movie.code}</Badge>
          <LibraryMovieBadges movie={movie} />
        </div>
        <h2 className="text-xl leading-snug font-bold">{movie.title || movie.code}</h2>
        {movie.origin_title && movie.origin_title !== movie.title ? (
          <p className="text-sm text-muted-foreground">{movie.origin_title}</p>
        ) : null}
        <ExternalPlayerButton movieId={movieId} code={movie.code} />
      </div>

      <MovieStats movie={movie} />

      <InfoRow label={movieLabels.maker}>{movie.maker?.name || movieLabels.empty}</InfoRow>
      <InfoRow label="系列">{movie.series?.name || movieLabels.empty}</InfoRow>

      <InfoRow label="演员">
        {movie.actors.length > 0 ? (
          <span className="flex flex-wrap gap-x-2 gap-y-1">
            {movie.actors.map((actor, index) => (
              <span
                key={`${actor.provider ?? ''}:${actor.id || actor.name}:${index}`}
                className="inline-flex items-center gap-2"
              >
                {index > 0 ? <span className="text-muted-foreground">/</span> : null}
                {actor.name}
              </span>
            ))}
          </span>
        ) : (
          <span className="text-muted-foreground">{movieLabels.empty}</span>
        )}
      </InfoRow>

      <InfoRow label="标签">
        {movie.tags.length > 0 ? (
          <span className="flex flex-wrap gap-1.5">
            {movie.tags.map(tag => (
              <Badge key={`${tag.provider}:${tag.id}`} variant="outline">
                {tag.name}
              </Badge>
            ))}
          </span>
        ) : (
          <span className="text-muted-foreground">{movieLabels.empty}</span>
        )}
      </InfoRow>

      {movie.plot ? (
        <InfoRow label="简介">
          <p className="whitespace-pre-line">{movie.plot}</p>
        </InfoRow>
      ) : null}
    </div>
  )
}

function ExternalPlayerButton({ movieId, code }: { movieId: number; code?: string }) {
  const [launching, setLaunching] = useState(false)

  async function launch() {
    if (launching) return
    setLaunching(true)
    try {
      await launchExternalPlayer(movieId, code)
    } finally {
      setLaunching(false)
    }
  }

  return (
    <Button type="button" size="sm" disabled={launching} onClick={() => void launch()}>
      {launching ? (externalPlayerName() ? '正在唤起…' : '正在复制…') : externalPlayerPlayLabel()}
    </Button>
  )
}

function MovieInfoSkeleton() {
  return (
    <div className="space-y-4" aria-hidden>
      <div className="space-y-2">
        <div className="flex gap-1.5">
          <Skeleton className="h-5 w-16" />
          <Skeleton className="h-5 w-10" />
        </div>
        <Skeleton className="h-6 w-3/4" />
        <Skeleton className="h-4 w-1/2" />
      </div>
      <Skeleton className="h-16 w-full" />
      <div className="space-y-2">
        <Skeleton className="h-3 w-12" />
        <Skeleton className="h-4 w-40" />
      </div>
      <div className="space-y-2">
        <Skeleton className="h-3 w-12" />
        <Skeleton className="h-4 w-32" />
      </div>
      <div className="space-y-2">
        <Skeleton className="h-3 w-12" />
        <Skeleton className="h-4 w-full" />
      </div>
    </div>
  )
}

function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className="text-sm leading-6">{children}</div>
    </div>
  )
}
