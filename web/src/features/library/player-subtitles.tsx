import { useQueries, type UseQueryResult } from '@tanstack/react-query'
import { usePlayer } from '@videojs/react/video'
import { useEffect, useRef } from 'react'

import {
  subtitleCuesQuery,
  subtitleLanguageLabel,
  subtitleVersionLabels,
  type SubtitleOffer,
  type SubtitlePlayerCue,
  type SubtitleTrack
} from '@/api/subtitles'

/** Saved choice value for "subtitles off". */
export const SUBTITLES_OFF = 'off'

export function trackSelectionKey(trackID: number) {
  return `track:${trackID}`
}

export function offerSelectionKey(url: string) {
  return `offer:${url}`
}

export type OnlineSubtitleTrack = {
  key: string
  label: string
  language: string
  cues: SubtitlePlayerCue[]
}

const offsets = [-5, -2, -1, -0.5, 0, 0.5, 1, 2, 5]

export const subtitleOffsetOptions = offsets.map(offset => ({
  value: String(offset),
  label: offset === 0 ? '不偏移' : offset > 0 ? `延后 ${offset} 秒` : `提前 ${-offset} 秒`
}))

// Menu labels must tell tracks apart; the format is added only where needed.
export function trackLabels(tracks: SubtitleTrack[]) {
  const base = tracks.map(track =>
    [subtitleLanguageLabel(track.language), subtitleVersionLabels[track.version]]
      .filter(Boolean)
      .join(' · ')
  )
  return tracks.map((track, index) => {
    const label = base[index]
    const shared = base.filter(other => other === label).length > 1
    return shared ? `${label} · ${track.format.toUpperCase()}` : label
  })
}

export function offerLabels(offers: SubtitleOffer[]) {
  const base = offers.map(offer =>
    [
      subtitleLanguageLabel(offer.language),
      subtitleVersionLabels[offer.version],
      offer.provider || '在线'
    ]
      .filter(Boolean)
      .join(' · ')
  )
  const totals = new Map<string, number>()
  for (const label of base) {
    totals.set(label, (totals.get(label) ?? 0) + 1)
  }
  const seen = new Map<string, number>()
  return offers.map((offer, index) => {
    const label = base[index] ?? (offer.provider || '在线')
    if ((totals.get(label) ?? 0) <= 1) return label
    const count = (seen.get(label) ?? 0) + 1
    seen.set(label, count)
    return `${label} #${count}`
  })
}

function shift(cues: SubtitlePlayerCue[], offset: number) {
  if (offset === 0) return cues
  return cues
    .map(cue => ({
      ...cue,
      startTime: Math.max(0, cue.startTime + offset),
      endTime: Math.max(0, cue.endTime + offset)
    }))
    .filter(cue => cue.endTime > cue.startTime)
}

const combineCues = (results: UseQueryResult<SubtitlePlayerCue[]>[]) => ({
  settled: results.every(result => !result.isPending),
  data: results.map(result => result.data)
})

/**
 * Adds a movie's saved subtitle tracks and optional on-demand online subtitle
 * track to the player, keeping selection synchronized with both the settings
 * submenu and the built-in captions button.
 */
export function PlayerSubtitles({
  movieID,
  sourceKey,
  tracks,
  onlineTrack,
  offset,
  selectedKey,
  onSelectedKeyChange
}: {
  movieID: number
  sourceKey: string
  tracks: SubtitleTrack[]
  onlineTrack: OnlineSubtitleTrack | null
  offset: number
  selectedKey: string
  onSelectedKeyChange: (key: string) => void
}) {
  const player = usePlayer()
  const cues = useQueries({
    queries: tracks.map(track => subtitleCuesQuery(movieID, track.id)),
    combine: combineCues
  })
  const selectedKeyRef = useRef(selectedKey)
  // Player track id → selection key, and its inverse for fast switching.
  const addedRef = useRef(new Map<string, string>())
  const keyToHandleRef = useRef(new Map<string, string>())
  // Last track handle id sent to selectSubtitlesTrack, to skip redundant calls.
  const lastAppliedRef = useRef<string | null | undefined>(undefined)
  // The track just selected; the store marks it showing only after the media's
  // asynchronous change event, so intermediate states must not overwrite state.
  const pendingRef = useRef<string | undefined>(undefined)
  // Selecting a track needs the store attached to the media, which happens a
  // commit after mount; a known duration means the media is attached.
  const attached = usePlayer(state => Number.isFinite(state.duration) && state.duration > 0)

  useEffect(() => {
    selectedKeyRef.current = selectedKey
  }, [selectedKey])

  useEffect(() => {
    if (!attached) return
    if (tracks.length > 0 && !cues.settled) return
    const labels = trackLabels(tracks)
    const added: { handle: { id: string; remove(): void }; key: string }[] = []
    tracks.forEach((track, index) => {
      const data = cues.data[index]
      if (!data) return
      const handle = player.addTextTrack({
        kind: 'subtitles',
        label: labels[index],
        language: track.language,
        cues: shift(data, offset)
      })
      added.push({ handle, key: trackSelectionKey(track.id) })
    })
    if (onlineTrack) {
      const handle = player.addTextTrack({
        kind: 'subtitles',
        label: onlineTrack.label,
        language: onlineTrack.language,
        cues: shift(onlineTrack.cues, offset)
      })
      added.push({ handle, key: onlineTrack.key })
    }
    addedRef.current = new Map(added.map(({ handle, key }) => [handle.id, key]))
    keyToHandleRef.current = new Map(added.map(({ handle, key }) => [key, handle.id]))
    const currentKey = selectedKeyRef.current
    const targetID =
      currentKey === SUBTITLES_OFF ? undefined : keyToHandleRef.current.get(currentKey)
    const nextHandle = targetID ?? null
    player.selectSubtitlesTrack(nextHandle)
    lastAppliedRef.current = nextHandle
    pendingRef.current = targetID
    return () => {
      addedRef.current = new Map()
      keyToHandleRef.current = new Map()
      lastAppliedRef.current = undefined
      pendingRef.current = undefined
      for (const { handle } of added) {
        try {
          handle.remove()
        } catch {
          // The player may already be torn down when the dialog closes.
        }
      }
    }
  }, [player, sourceKey, tracks, cues.data, cues.settled, onlineTrack, offset, attached])

  // Switch between already-mounted tracks without tearing down TextTracks.
  useEffect(() => {
    if (!attached) return
    if (addedRef.current.size === 0) return
    const targetID =
      selectedKey === SUBTITLES_OFF ? undefined : keyToHandleRef.current.get(selectedKey)
    const nextHandle = targetID ?? null
    if (lastAppliedRef.current === nextHandle) return
    player.selectSubtitlesTrack(nextHandle)
    lastAppliedRef.current = nextHandle
    pendingRef.current = targetID
  }, [player, selectedKey, attached])

  const showing = usePlayer(
    state =>
      state.textTrackList.find(
        track =>
          (track.kind === 'subtitles' || track.kind === 'captions') && track.mode === 'showing'
      )?.id ?? null
  )

  useEffect(() => {
    if (addedRef.current.size === 0) return
    if (pendingRef.current) {
      if (showing !== pendingRef.current) return
      pendingRef.current = undefined
    }
    const showingKey = showing ? addedRef.current.get(showing) : undefined
    // Ignore tracks this component did not add, such as ones the media carries.
    if (showing && showingKey === undefined) return
    lastAppliedRef.current = showing
    const nextKey = showingKey ?? SUBTITLES_OFF
    // While an on-demand online subtitle is still fetching, the player shows
    // nothing; do not treat that transient state as an explicit "off".
    if (
      nextKey === SUBTITLES_OFF &&
      selectedKeyRef.current !== SUBTITLES_OFF &&
      !keyToHandleRef.current.has(selectedKeyRef.current)
    ) {
      return
    }
    if (nextKey === selectedKeyRef.current) return
    selectedKeyRef.current = nextKey
    onSelectedKeyChange(nextKey)
  }, [showing, onSelectedKeyChange])

  return null
}
