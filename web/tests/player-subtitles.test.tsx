import { expect, test } from 'vitest'

import {
  offerLabels,
  offerSelectionKey,
  trackLabels,
  trackSelectionKey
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
