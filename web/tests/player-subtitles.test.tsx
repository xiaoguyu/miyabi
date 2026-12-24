import { expect, test, vi } from 'vitest'

import {
  mountSubtitleTrack,
  offerLabels,
  offerSelectionKey,
  trackLabels,
  trackSelectionKey,
  type ActiveSubtitleTrack
} from '@/features/library/player-subtitles'

test('offerLabels disambiguates duplicate provider and language entries', () => {
  const labels = offerLabels([
    {
      provider: 'subtitlecat',
      name: 'a.srt',
      url: 'https://example.com/a.srt',
      format: 'srt',
      language: 'zh-CN',
      version: 'standard'
    },
    {
      provider: 'subtitlecat',
      name: 'b.srt',
      url: 'https://example.com/b.srt',
      format: 'srt',
      language: 'zh-CN',
      version: 'standard'
    },
    {
      provider: 'xunlei',
      name: 'c.ass',
      url: 'https://example.com/c.ass',
      format: 'ass',
      language: 'zh-TW',
      version: 'uncensored'
    }
  ])

  expect(labels).toEqual([
    '简体中文 · subtitlecat #1',
    '简体中文 · subtitlecat #2',
    '繁体中文 · 无码 · xunlei'
  ])
})

test('trackLabels and selection keys distinguish local tracks and online offers', () => {
  expect(
    trackLabels([
      {
        id: 1,
        name: 'a.srt',
        language: 'zh-CN',
        format: 'srt',
        version: 'standard',
        source: 'online',
        removable: true
      },
      {
        id: 2,
        name: 'a.ass',
        language: 'zh-CN',
        format: 'ass',
        version: 'standard',
        source: 'online',
        removable: true
      }
    ])
  ).toEqual(['简体中文 · SRT', '简体中文 · ASS'])

  expect(trackSelectionKey(7)).toBe('track:7')
  expect(offerSelectionKey('https://example.com/1.srt')).toBe('offer:https://example.com/1.srt')
})

test('mountSubtitleTrack unmounts the old track before reloading a new one and applies offset', () => {
  const events: string[] = []
  let seq = 0
  const player = {
    addTextTrack: vi.fn(init => {
      const id = `app-track-${++seq}`
      events.push(`add:${id}:${init.label}:${init.cues[0]?.startTime}`)
      return {
        id,
        remove: () => {
          events.push(`remove:${id}`)
        }
      }
    }),
    selectSubtitlesTrack: vi.fn(id => {
      events.push(`select:${id}`)
    })
  }

  const trackA: ActiveSubtitleTrack = {
    key: 'track:1',
    label: '简体中文',
    language: 'zh-CN',
    cues: [{ startTime: 2, endTime: 4, text: 'A' }]
  }
  const trackB: ActiveSubtitleTrack = {
    key: 'offer:https://example.com/b.srt',
    label: '繁体中文 · subtitlecat',
    language: 'zh-TW',
    cues: [{ startTime: 5, endTime: 7, text: 'B' }]
  }

  const first = mountSubtitleTrack(player, trackA, 1, true)
  first.unmount()
  const second = mountSubtitleTrack(player, trackB, -1, true)
  second.unmount()

  expect(events).toEqual([
    'add:app-track-1:简体中文:3',
    'select:app-track-1',
    'remove:app-track-1',
    'add:app-track-2:繁体中文 · subtitlecat:4',
    'select:app-track-2',
    'remove:app-track-2'
  ])
})

test('mountSubtitleTrack leaves a hidden track unsettled without forcing disabled', () => {
  const selectSubtitlesTrack = vi.fn()
  const player = {
    addTextTrack: vi.fn(() => ({ id: 'app-track-1', remove: vi.fn() })),
    selectSubtitlesTrack
  }

  mountSubtitleTrack(
    player,
    {
      key: 'track:1',
      label: '简体中文',
      language: 'zh-CN',
      cues: [{ startTime: 1, endTime: 2, text: 'A' }]
    },
    0,
    false
  )

  expect(player.addTextTrack).toHaveBeenCalledTimes(1)
  expect(selectSubtitlesTrack).not.toHaveBeenCalled()
})
