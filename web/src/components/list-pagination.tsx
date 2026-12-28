import { useId, useState, type FormEvent } from 'react'

import { getPageNumbers, parseJumpPage } from '@/lib/pagination'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious
} from '@/components/ui/pagination'

export function ListPagination({
  page,
  totalPages,
  hasMore,
  disabled,
  scrollToTop = true,
  onPageChange
}: {
  page: number
  totalPages?: number
  hasMore?: boolean
  disabled: boolean
  scrollToTop?: boolean
  onPageChange: (page: number) => void
}) {
  const [jumpValue, setJumpValue] = useState('')
  const jumpInputId = useId()

  function changePage(nextPage: number) {
    onPageChange(nextPage)
    if (scrollToTop) window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const totalBased = totalPages !== undefined
  const lastPage = totalBased ? page >= totalPages : !hasMore
  const singlePage = page <= 1 && (totalBased ? totalPages <= 1 : !hasMore)
  if (singlePage) return null

  const compactStart = Math.max(1, Math.min(page - 2, (totalPages ?? page) - 4))

  function renderPage(item: number) {
    const active = item === page
    const compact = item >= compactStart && item < compactStart + 5
    return (
      <PaginationItem key={item} className={compact ? undefined : 'max-sm:hidden'}>
        <PaginationLink
          size="default"
          className="min-w-8 px-2 tabular-nums"
          isActive={active}
          disabled={disabled}
          onClick={active ? undefined : () => changePage(item)}
        >
          {item}
        </PaginationLink>
      </PaginationItem>
    )
  }

  const items = totalPages === undefined ? [page] : getPageNumbers(page, totalPages)
  const jumpTarget = totalBased ? parseJumpPage(jumpValue, totalPages) : null

  function handleJumpSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (disabled || jumpTarget === null) return
    setJumpValue('')
    if (jumpTarget !== page) changePage(jumpTarget)
  }

  return (
    <Pagination className="flex-wrap items-center gap-x-4 gap-y-2 py-3">
      <PaginationContent>
        <PaginationItem>
          <PaginationPrevious
            text="上一页"
            disabled={page <= 1 || disabled}
            onClick={() => changePage(page - 1)}
          />
        </PaginationItem>

        {items.map(item =>
          typeof item === 'number' ? (
            renderPage(item)
          ) : (
            <PaginationItem key={item} className="max-sm:hidden">
              <PaginationEllipsis />
            </PaginationItem>
          )
        )}

        <PaginationItem>
          <PaginationNext
            text="下一页"
            disabled={disabled || lastPage}
            onClick={() => changePage(page + 1)}
          />
        </PaginationItem>
      </PaginationContent>

      {totalBased && (
        <form
          onSubmit={handleJumpSubmit}
          className="flex items-center gap-1.5 text-sm text-muted-foreground"
        >
          <label htmlFor={jumpInputId} className="whitespace-nowrap">
            跳至
          </label>
          <Input
            id={jumpInputId}
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            value={jumpValue}
            onChange={event => setJumpValue(event.target.value.replace(/\D/g, ''))}
            placeholder={String(page)}
            aria-label="跳转页码"
            disabled={disabled}
            className="h-8 w-16 px-2 text-center tabular-nums"
          />
          <span className="whitespace-nowrap tabular-nums">/ {totalPages} 页</span>
          <Button
            type="submit"
            variant="outline"
            size="default"
            disabled={disabled || jumpTarget === null}
          >
            跳转
          </Button>
        </form>
      )}
    </Pagination>
  )
}
