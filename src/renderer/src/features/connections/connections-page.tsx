import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Alert02Icon, ArrowRight01Icon, Tick02Icon, WechatIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { BotChannelView } from '@shared/bots'
import { pluginText } from '@shared/plugins'
import { Skeleton } from '@renderer/components/ui/skeleton'
import { RingSpinner } from '@renderer/components/ui/spinner'
import { ChannelMark } from '@renderer/features/bots/channel-mark'
import { openPluginPage } from '@renderer/features/marketplace/plugin-landing'
import { Glyph } from '@renderer/features/shell/glyph'
import { isWeb } from '@renderer/lib/platform'
import { cn } from '@renderer/lib/utils'
import { useBotsStore } from '@renderer/stores/bots'

type OpeningStatus = 'checking' | 'offline' | 'error' | 'opened' | 'web' | null

interface PluginConnection {
  pluginId: string
  pluginName: string
  pluginTitle: string
  channel: BotChannelView
  channelNames: string[]
}

/** Registered communication plugins, one entry per plugin with the channels it declares. */
function pluginConnections(
  channels: readonly BotChannelView[],
  locale: string,
): PluginConnection[] {
  const grouped = new Map<string, BotChannelView[]>()
  for (const channel of channels) {
    const group = grouped.get(channel.pluginId)
    if (group) group.push(channel)
    else grouped.set(channel.pluginId, [channel])
  }
  return [...grouped.values()].map((group) => {
    const first = group[0]!
    return {
      pluginId: first.pluginId,
      pluginName: first.pluginName,
      pluginTitle: first.pluginTitle,
      channel: first,
      channelNames: group.map((channel) => pluginText(channel.title, channel.pluginTitle, locale)),
    }
  })
}

export default function ConnectionsPage() {
  const { t, i18n } = useTranslation('sidebar')
  const channels = useBotsStore((s) => s.channels)
  const [reading, setReading] = useState(true)
  const [status, setStatus] = useState<OpeningStatus>(null)

  useEffect(() => {
    let alive = true
    void useBotsStore
      .getState()
      .refreshChannels()
      .finally(() => {
        if (alive) setReading(false)
      })
    return () => {
      alive = false
    }
  }, [])

  const plugins = useMemo(
    () => pluginConnections(channels, i18n.language),
    [channels, i18n.language],
  )

  async function openWechat() {
    if (isWeb) {
      setStatus('web')
      return
    }
    setStatus('checking')
    try {
      setStatus((await window.kettu.app.openWechatBridge()) ? 'opened' : 'offline')
    } catch {
      setStatus('error')
    }
  }

  return (
    <div className="k-scroll">
      <div aria-hidden className="k-drag app-region-drag" />
      <div className="ui-as-page mx-auto w-full max-w-3xl">
        <header>
          <h1 className="ui-as-page-title">{t('nav.connections')}</h1>
          <p className="ui-as-page-sub">{t('connections.hint')}</p>
        </header>
        <ul
          className="mt-6 flex flex-col divide-y divide-border-subtle overflow-hidden rounded-xl bg-card shadow-card"
          aria-label={t('nav.connections')}
        >
          <li>
            <ConnectionRow
              icon={<Glyph icon={WechatIcon} size={20} />}
              title={t('connections.wechat')}
              description={t('connections.wechatDescription')}
              busy={status === 'checking'}
              onClick={() => void openWechat()}
            />
          </li>
          {reading
            ? [0, 1].map((index) => (
                <li key={index} aria-hidden className="flex items-center gap-3.5 px-4 py-3.5">
                  <Skeleton className="size-10 shrink-0 rounded-lg" />
                  <span className="flex min-w-0 flex-1 flex-col gap-2">
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-3 w-56 max-w-full" />
                  </span>
                </li>
              ))
            : plugins.map((plugin) => (
                <li key={plugin.pluginId}>
                  <ConnectionRow
                    icon={<ChannelMark channel={plugin.channel} size={20} />}
                    title={plugin.pluginTitle || plugin.pluginName}
                    description={plugin.channelNames.join(' · ')}
                    actionLabel={t('connections.openPlugin', {
                      name: plugin.pluginTitle || plugin.pluginName,
                    })}
                    onClick={() => openPluginPage(plugin.pluginId, { hostId: null })}
                  />
                </li>
              ))}
        </ul>
        {reading && (
          <p role="status" className="sr-only">
            {t('connections.loading')}
          </p>
        )}
        {status && (
          <p
            role="status"
            className={cn(
              'mt-3 flex items-start gap-2 px-1 text-small leading-normal',
              status === 'error' ? 'text-danger' : 'text-secondary',
            )}
          >
            {status === 'offline' && (
              <Glyph icon={Alert02Icon} size={15} className="mt-0.5 shrink-0 text-warning" />
            )}
            {status === 'error' && (
              <Glyph icon={Alert02Icon} size={15} className="mt-0.5 shrink-0" />
            )}
            {status === 'opened' && (
              <Glyph icon={Tick02Icon} size={15} className="mt-0.5 shrink-0 text-success" />
            )}
            <span>{t(`connections.${status}`)}</span>
          </p>
        )}
        {!reading && plugins.length === 0 && (
          <p className="mt-4 px-1 text-small leading-normal text-tertiary">
            {t('connections.empty')} {t('connections.footnote')}
          </p>
        )}
      </div>
    </div>
  )
}

function ConnectionRow({
  icon,
  title,
  description,
  busy = false,
  actionLabel,
  onClick,
}: {
  icon: ReactNode
  title: string
  description: string
  busy?: boolean
  actionLabel?: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-label={actionLabel}
      disabled={busy}
      onClick={onClick}
      className="group flex w-full items-center gap-3.5 px-4 py-3.5 text-left transition-colors outline-none hover:bg-hover focus-visible:bg-hover focus-visible:focus-ring active:bg-selected disabled:cursor-default disabled:opacity-70 motion-reduce:transition-none"
    >
      <span
        aria-hidden
        className="grid size-10 shrink-0 place-items-center rounded-lg bg-subtle text-icon"
      >
        {icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-ui font-medium text-primary">{title}</span>
        <span className="truncate text-small text-secondary">{description}</span>
      </span>
      <span
        aria-hidden
        className="grid size-7 shrink-0 place-items-center rounded-lg text-tertiary transition-colors group-hover:bg-subtle group-hover:text-primary motion-reduce:transition-none"
      >
        {busy ? <RingSpinner className="size-4" /> : <Glyph icon={ArrowRight01Icon} size={16} />}
      </span>
    </button>
  )
}
