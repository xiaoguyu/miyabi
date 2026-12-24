import { captionsText } from '@videojs/core/i18n/text/menu'
import { Menu, Text as TextPrimitive } from '@videojs/react'
import { CaptionsOffIcon } from '@videojs/react/icons'

import type { Choice } from '@/components/videojs/ui/choice-submenu'
import { RadioItem } from '@/components/videojs/ui/radio-item'
import {
  Submenu,
  submenuOptionsClassName,
  submenuValueClassName
} from '@/components/videojs/ui/submenu'
import { cn } from '@/lib/resolve-class-name'

export type SubtitleMenuOption = Choice & { badge?: string }

export type SubtitleMenuAction = {
  id: string
  label: string
  disabled?: boolean
  keepOpen?: boolean
  onClick: () => void
}

export type SubtitleMenuConfig = {
  value: string
  valueLabel: string
  onValueChange: (value: string) => void
  localOptions: SubtitleMenuOption[]
  onlineOptions: SubtitleMenuOption[]
  onlineStatus: 'idle' | 'loading' | 'error' | 'empty' | 'ready'
  onRetryOnline?: () => void
  actions?: SubtitleMenuAction[]
  onOpenChange?: (open: boolean) => void
}

const actionItemClassName = cn(
  'relative flex cursor-pointer items-center gap-1.5 rounded-media-menu-item px-2 py-1.5 text-start whitespace-nowrap select-none',
  'focus-ring-media',
  'media-highlighted:highlight-media',
  'focus-visible:outline-offset-2 focus-visible:outline-media-ring',
  'text-shadow-media',
  'transition-[background-color,color] duration-media-fast ease-in-out',
  'media-anchored:duration-media-instant media-anchored:media-highlighted:duration-media-slow',
  'aria-disabled:pointer-events-none aria-disabled:cursor-not-allowed aria-disabled:opacity-50',
  'media-anchored:data-highlighted:[anchor-name:--media-menu-item-highlight-anchor]',
  'media-anchored:media-highlighted:bg-transparent'
)

const sectionLabelClassName =
  'px-2 pt-1 pb-0.5 text-media-xs text-media-muted-foreground select-none'

const separatorClassName =
  'my-1 block border-b border-media-border media-high-contrast:border-media-foreground/25 shadow-media-separator'

const badgeClassName =
  'rounded-media-control bg-media-accent px-1.5 text-media-xs font-semibold'

export function SubtitleSubmenu({
  value,
  valueLabel,
  onValueChange,
  localOptions,
  onlineOptions,
  onlineStatus,
  onRetryOnline,
  actions,
  onOpenChange
}: SubtitleMenuConfig) {
  return (
    <Menu.Root onOpenChange={onOpenChange}>
      <Submenu
        icon={CaptionsOffIcon}
        label={<TextPrimitive token={captionsText.key}>{captionsText.text}</TextPrimitive>}
        value={<span className={submenuValueClassName}>{valueLabel}</span>}
      >
        <Menu.RadioGroup
          value={value}
          onValueChange={onValueChange}
          className={submenuOptionsClassName}
        >
          <RadioItem value="off">关闭</RadioItem>
          {localOptions.map(option => (
            <RadioItem key={option.value} value={option.value}>
              <span className="max-w-44 truncate">{option.label}</span>
              {option.badge ? <span className={badgeClassName}>{option.badge}</span> : null}
            </RadioItem>
          ))}

          {onlineStatus === 'ready' && onlineOptions.length > 0 ? (
            <>
              <Menu.Separator className={separatorClassName} />
              <div className={sectionLabelClassName}>在线字幕</div>
              {onlineOptions.map(option => (
                <RadioItem key={option.value} value={option.value}>
                  <span className="max-w-44 truncate">{option.label}</span>
                  {option.badge ? <span className={badgeClassName}>{option.badge}</span> : null}
                </RadioItem>
              ))}
            </>
          ) : null}
        </Menu.RadioGroup>

        {onlineStatus !== 'ready' ? (
          <>
            <Menu.Separator className={separatorClassName} />
            <div className={sectionLabelClassName}>在线字幕</div>
            {onlineStatus === 'error' ? (
              <Menu.Item
                className={actionItemClassName}
                onClick={event => {
                  event.preventDefault()
                  onRetryOnline?.()
                }}
              >
                在线字幕搜索失败，点击重试
              </Menu.Item>
            ) : onlineStatus === 'empty' ? (
              <div className="px-2 py-1.5 text-media-xs text-media-muted-foreground select-none">
                未找到在线字幕
              </div>
            ) : (
              <div className="px-2 py-1.5 text-media-xs text-media-muted-foreground select-none">
                正在搜索在线字幕…
              </div>
            )}
          </>
        ) : null}

        {actions && actions.length > 0 ? (
          <>
            <Menu.Separator className={separatorClassName} />
            {actions.map(action => (
              <Menu.Item
                key={action.id}
                disabled={action.disabled}
                className={actionItemClassName}
                onClick={event => {
                  if (action.keepOpen) event.preventDefault()
                  action.onClick()
                }}
              >
                {action.label}
              </Menu.Item>
            ))}
          </>
        ) : null}
      </Submenu>
    </Menu.Root>
  )
}
