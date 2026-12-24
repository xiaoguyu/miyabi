import { usePlayer } from '@videojs/react/video'
import { useEffect, useEffectEvent, useRef } from 'react'

import {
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

export type ActiveSubtitleTrack = {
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

export type SubtitlePlayerAdapter = {
  addTextTrack: (init: {
    kind: 'subtitles'
    label: string
    language: string
    cues: SubtitlePlayerCue[]
  }) => { id: string; remove: () => void }
  selectSubtitlesTrack: (id: string | null) => void
}

export function mountSubtitleTrack(
  player: SubtitlePlayerAdapter,
  track: ActiveSubtitleTrack,
  offset: number,
  visible: boolean
) {
  const handle = player.addTextTrack({
    kind: 'subtitles',
    label: track.label,
    language: track.language,
    cues: shift(track.cues, offset)
  })
  if (visible) {
    player.selectSubtitlesTrack(handle.id)
  }
  return {
    id: handle.id,
    unmount() {
      try {
        handle.remove()
      } catch {
        // The player may already be torn down when the dialog closes.
      }
    }
  }
}

/**
 * Mounts at most one subtitle track on the player at a time. Switching to a
 * different track unmounts the previous `<track>` element via `handle.remove()`
 * and mounts a fresh one, avoiding Chromium's disabled-track pending-cue stall.
 * Toggling visibility on the same track keeps the track mounted so the built-in
 * captions button can re-enable it in one click.
 */
export function PlayerSubtitles({
  sourceKey,
  track,
  visible,
  offset,
  onVisibleChange
}: {
  sourceKey: string
  track: ActiveSubtitleTrack | null
  visible: boolean
  offset: number
  onVisibleChange: (visible: boolean) => void
}) {
  const player = usePlayer()
  const notifyVisibleChange = useEffectEvent(onVisibleChange)
  const visibleRef = useRef(visible)
  const handleIDRef = useRef<string | null>(null)
  const lastAppliedVisibleRef = useRef<boolean | null>(null)
  // Expected `showing` track id after calling `selectSubtitlesTrack`, so stale
  // asynchronous `change` events cannot bounce the selection back.
  const pendingShowingRef = useRef<string | null | undefined>(undefined)
  // Selecting a track needs the store attached to the media, which happens a
  // commit after mount; a known duration means the media is attached.
  const attached = usePlayer(state => Number.isFinite(state.duration) && state.duration > 0)
  const showing = usePlayer(
    state =>
      state.textTrackList.find(
        item => (item.kind === 'subtitles' || item.kind === 'captions') && item.mode === 'showing'
      )?.id ?? null
  )
  const showingRef = useRef(showing)

  useEffect(() => {
    visibleRef.current = visible
  }, [visible])

  useEffect(() => {
    showingRef.current = showing
  }, [showing])

  const trackKey = track?.key ?? null
  const trackLabel = track?.label ?? ''
  const trackLanguage = track?.language ?? ''
  const trackCues = track?.cues ?? null

  // Unload the previous track and load a fresh one whenever the active track,
  // its cues, the time offset, or the underlying media source changes.
  useEffect(() => {
    if (!attached || !trackKey || !trackCues) return
    const mounted = mountSubtitleTrack(
      player,
      { key: trackKey, label: trackLabel, language: trackLanguage, cues: trackCues },
      offset,
      visibleRef.current
    )
    handleIDRef.current = mounted.id
    if (visibleRef.current) {
      lastAppliedVisibleRef.current = true
      pendingShowingRef.current = showingRef.current === mounted.id ? undefined : mounted.id
    } else {
      // Leave the newly created hidden track alone so @videojs/media can settle
      // and write its cues before transitioning to disabled on its own.
      lastAppliedVisibleRef.current = false
      pendingShowingRef.current = undefined
    }
    return () => {
      handleIDRef.current = null
      lastAppliedVisibleRef.current = null
      pendingShowingRef.current = undefined
      mounted.unmount()
    }
  }, [player, sourceKey, trackKey, trackLabel, trackLanguage, trackCues, offset, attached])

  // Show or hide the currently mounted track without tearing it down.
  useEffect(() => {
    if (!attached) return
    const id = handleIDRef.current
    if (!id) return
    if (lastAppliedVisibleRef.current === visible) return
    const target = visible ? id : null
    player.selectSubtitlesTrack(target)
    lastAppliedVisibleRef.current = visible
    pendingShowingRef.current = showingRef.current === target ? undefined : target
  }, [player, visible, attached])

  useEffect(() => {
    const id = handleIDRef.current
    if (!id) return
    if (pendingShowingRef.current !== undefined) {
      if (showing !== pendingShowingRef.current) return
      pendingShowingRef.current = undefined
    }
    // Ignore tracks this component did not add, such as ones the media carries.
    if (showing !== null && showing !== id) return
    const nextVisible = showing === id
    lastAppliedVisibleRef.current = nextVisible
    if (nextVisible === visibleRef.current) return
    visibleRef.current = nextVisible
    notifyVisibleChange(nextVisible)
  }, [showing])

  return null
}
