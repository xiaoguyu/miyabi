import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'

const state = vi.hoisted(() => ({
  movie: { data: undefined as { source?: string; file_sources?: string[] } | undefined },
  offers: [
    {
      provider: 'subtitlecat',
      name: 'ABC-123.zh-CN.srt',
      url: 'https://example.com/sub.srt',
      format: 'srt',
      language: 'zh-CN',
      version: 'standard'
    }
  ]
}))

vi.mock('@/api/library', () => ({
  useLibraryMovie: () => state.movie
}))

vi.mock('@/api/subtitles', () => ({
  subtitleLanguageLabel: (language: string) => language,
  subtitleVersionLabels: {},
  useMovieSubtitles: () => ({ data: [], isPending: false, isError: false, isFetching: false }),
  useSubtitleSearch: () => ({
    data: state.offers,
    isPending: false,
    isError: false,
    isFetching: false
  }),
  usePreviewSubtitle: () => ({ data: undefined, isPending: false, isError: false, isFetching: false }),
  useSaveSubtitle: () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false, isError: false }),
  useUploadSubtitleTo115: () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false, isError: false }),
  useDeleteSubtitle: () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false, isError: false })
}))

import { SubtitleManager } from '@/features/library/subtitle-dialog'

test('renders the upload button next to download when the movie source is 115', () => {
  state.movie = { data: { source: '115', file_sources: ['115'] } }
  const html = renderToStaticMarkup(<SubtitleManager movieID={1} />)
  const downloadIdx = html.indexOf('下载</button>')
  const uploadIdx = html.indexOf('上传</button>')
  expect(downloadIdx).toBeGreaterThan(-1)
  expect(uploadIdx).toBeGreaterThan(downloadIdx)
})

test('renders the upload button when file_sources includes 115 even if primary source differs', () => {
  state.movie = { data: { source: 'local', file_sources: ['local', '115'] } }
  const html = renderToStaticMarkup(<SubtitleManager movieID={1} />)
  expect(html).toContain('上传</button>')
})

test('hides the upload button when the movie source is not 115', () => {
  state.movie = { data: { source: 'local', file_sources: ['local'] } }
  const html = renderToStaticMarkup(<SubtitleManager movieID={1} />)
  expect(html).toContain('下载</button>')
  expect(html).not.toContain('上传</button>')
})
