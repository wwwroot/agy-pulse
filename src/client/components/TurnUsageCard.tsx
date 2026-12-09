import React, { useMemo, useState } from 'react'
import type {
  ActivityItem,
  ConversationChatTurn,
  ConversationContextPoint,
  ConversationContextUsage,
} from '../../shared/types.ts'
import styles from '../terminal.module.css'
import { formatCompactNumber, formatUsd } from '../utils/format.ts'

export interface TurnUsageCardProps {
  contextWindow?: ConversationContextUsage | null
  activities?: ActivityItem[]
  onOpenTurnsTab?: () => void
}

export function formatTurnTime(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return ''
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

export function formatWorkedDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  if (ms < 1_000) return '<1s'
  const totalSec = Math.round(ms / 1_000)
  if (totalSec < 60) return `${totalSec}s`
  const min = Math.floor(totalSec / 60)
  const sec = totalSec % 60
  if (min < 60) return sec > 0 ? `${min}m ${sec}s` : `${min}m`
  const hr = Math.floor(min / 60)
  const remMin = min % 60
  return remMin > 0 ? `${hr}h ${remMin}m` : `${hr}h`
}

export function computeTurnCacheHitPct(pt: ConversationContextPoint): number {
  const promptTok = Math.max(0, pt.contextTokens - pt.outputTokens)
  if (promptTok <= 0) return 0
  return Math.min(100, Math.round((pt.cacheReadTokens / promptTok) * 1000) / 10)
}

export function computeChatSavedTokens(
  chat: ConversationChatTurn,
  activities?: ActivityItem[],
): number {
  if (!activities || activities.length === 0) return 0
  const start = chat.startedAt > 0 ? chat.startedAt - 1_500 : 0
  const end = (chat.endedAt > 0 ? chat.endedAt : chat.startedAt) + 3_000
  if (start <= 0 || end <= 0) return 0
  let savedBytes = 0
  for (const act of activities) {
    if (!act.savedBytes || act.savedBytes <= 0) continue
    if (act.startedAt >= start && act.startedAt <= end) {
      savedBytes += act.savedBytes
    }
  }
  return Math.round(savedBytes / 4)
}

export function resolveChatTurns(
  contextWindow?: ConversationContextUsage | null,
): ConversationChatTurn[] {
  if (!contextWindow?.available) return []
  if (Array.isArray(contextWindow.chatTurns) && contextWindow.chatTurns.length > 0) {
    return contextWindow.chatTurns
  }
  if (!Array.isArray(contextWindow.timeline) || contextWindow.timeline.length === 0) {
    return []
  }
  return contextWindow.timeline.map((pt, i) => ({
    index: i + 1,
    stepCount: 1,
    totalTokens: pt.contextTokens,
    uncachedInputTokens:
      pt.uncachedInputTokens ??
      Math.max(0, pt.contextTokens - pt.cacheReadTokens - pt.outputTokens),
    cacheReadTokens: pt.cacheReadTokens,
    cacheCreationInputTokens: pt.cacheCreationInputTokens ?? 0,
    outputTokens: pt.outputTokens,
    peakContextTokens: pt.contextTokens,
    endContextTokens: pt.contextTokens,
    cacheHitPct: computeTurnCacheHitPct(pt),
    model: pt.model ?? contextWindow.model,
    modelLabel: pt.modelLabel ?? contextWindow.modelLabel,
    totalUsd: pt.turnUsd ?? 0,
    startedAt: pt.ts,
    endedAt: pt.ts,
    steps: [pt],
  }))
}

export interface TurnRowItemProps {
  pt: ConversationContextPoint
  stepOrder?: number
  prevContextTokens?: number
  prevTs?: number
  fallbackModel?: string
  isOpen: boolean
  onToggle: () => void
  compact?: boolean
}

export const TurnRowItem: React.FC<TurnRowItemProps> = ({
  pt,
  stepOrder,
  prevContextTokens,
  prevTs,
  fallbackModel,
  isOpen,
  onToggle,
  compact = false,
}) => {
  const cachePct = computeTurnCacheHitPct(pt)
  const uncached =
    typeof pt.uncachedInputTokens === 'number'
      ? pt.uncachedInputTokens
      : Math.max(0, pt.contextTokens - pt.cacheReadTokens - pt.outputTokens)
  const cacheWrite = pt.cacheCreationInputTokens ?? 0
  const timeLabel = formatTurnTime(pt.ts)
  const stepDur = prevTs && pt.ts > prevTs ? formatWorkedDuration(pt.ts - prevTs) : ''
  const modelName = pt.modelLabel ?? pt.model ?? fallbackModel ?? 'Model'
  const delta =
    typeof prevContextTokens === 'number' ? pt.contextTokens - prevContextTokens : null
  const label = stepOrder !== undefined ? `Step ${stepOrder}` : `#${pt.turn}`

  return (
    <div
      className={`${styles.turnRowCard} ${compact ? styles.turnStepCard : ''} ${
        isOpen ? styles.turnRowCardOpen : ''
      }`}
    >
      <button
        type="button"
        className={styles.turnRowBtn}
        onClick={onToggle}
        aria-expanded={isOpen}
      >
        <span className={`${styles.turnRowLeft} ${styles.tabular}`}>
          <span className={styles.turnRowIndex}>{label}</span>
          {timeLabel && <span className={styles.turnRowTime}>{timeLabel}</span>}
          <span className={styles.turnRowTotal}>{formatCompactNumber(pt.contextTokens)} tok</span>
          {stepDur && <span className={styles.turnRowTime}>· {stepDur}</span>}
        </span>
        <span className={`${styles.turnRowRight} ${styles.tabular}`}>
          <span className={cachePct >= 80 ? styles.turnCacheGood : styles.turnCacheMuted}>
            {cachePct}% cache
          </span>
          <span className={styles.turnRowOut}>{formatCompactNumber(pt.outputTokens)} out</span>
          <span
            aria-hidden="true"
            className={`${styles.turnChevron} ${isOpen ? styles.turnChevronOpen : ''}`}
          >
            ▸
          </span>
        </span>
      </button>

      <div className={`${styles.turnCollapse} ${isOpen ? styles.turnCollapseOpen : ''}`}>
        <div className={styles.turnCollapseInner}>
          <div className={`${styles.turnDetailGrid} ${styles.tabular}`}>
            <span className={styles.turnDetailKey}>Model</span>
            <span className={styles.turnDetailValStrong}>{modelName}</span>

            {stepDur && (
              <>
                <span className={styles.turnDetailKey}>Duration</span>
                <span className={styles.turnDetailVal}>{stepDur}</span>
              </>
            )}

            <span className={styles.turnDetailKey}>Cache hit</span>
            <span className={cachePct >= 80 ? styles.turnCacheGood : styles.turnDetailVal}>
              {cachePct}%
            </span>

            <span className={styles.turnDetailKey}>Uncached input</span>
            <span className={styles.turnDetailVal}>{uncached.toLocaleString()} tok</span>

            <span className={styles.turnDetailKey}>Cached input</span>
            <span className={styles.turnDetailVal}>{pt.cacheReadTokens.toLocaleString()} tok</span>

            {cacheWrite > 0 && (
              <>
                <span className={styles.turnDetailKey}>Cache write</span>
                <span className={styles.turnDetailVal}>{cacheWrite.toLocaleString()} tok</span>
              </>
            )}

            <span className={styles.turnDetailKey}>Output / thinking</span>
            <span className={styles.turnDetailVal}>{pt.outputTokens.toLocaleString()} tok</span>

            {delta !== null && delta !== 0 && (
              <>
                <span className={styles.turnDetailKey}>Step delta</span>
                <span className={delta < 0 ? styles.turnCacheGood : styles.turnDetailVal}>
                  {delta > 0 ? `+${formatCompactNumber(delta)}` : formatCompactNumber(delta)} tok
                </span>
              </>
            )}

            {typeof pt.turnUsd === 'number' && pt.turnUsd > 0 && (
              <>
                <span className={styles.turnDetailKey}>Est. API cost</span>
                <span className={styles.turnDetailValStrong}>{formatUsd(pt.turnUsd)}</span>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

export interface ChatTurnRowProps {
  chat: ConversationChatTurn
  savedTokens?: number
  fallbackModel?: string
  isOpen: boolean
  onToggle: () => void
  showNestedSteps?: boolean
}

export const ChatTurnRow: React.FC<ChatTurnRowProps> = ({
  chat,
  savedTokens = 0,
  fallbackModel,
  isOpen,
  onToggle,
  showNestedSteps = false,
}) => {
  const [openStepTurn, setOpenStepTurn] = useState<number | null>(null)
  const timeLabel = formatTurnTime(chat.endedAt || chat.startedAt)
  const workedMs =
    chat.startedAt > 0 && chat.endedAt >= chat.startedAt ? chat.endedAt - chat.startedAt : 0
  const workedLabel = formatWorkedDuration(workedMs)
  const modelName = chat.modelLabel ?? chat.model ?? fallbackModel ?? 'Model'

  return (
    <div className={`${styles.turnRowCard} ${isOpen ? styles.turnRowCardOpen : ''}`}>
      <button
        type="button"
        className={styles.turnRowBtn}
        onClick={onToggle}
        aria-expanded={isOpen}
        title={chat.promptPreview || `#${chat.index}`}
      >
        <span className={`${styles.turnRowLeft} ${styles.tabular}`}>
          <span className={styles.turnRowIndex}>#{chat.index}</span>
          {timeLabel && <span className={styles.turnRowTime}>{timeLabel}</span>}
          <span className={styles.turnRowTotal}>{formatCompactNumber(chat.totalTokens)} tok</span>
          <span className={styles.turnStepPill}>
            {chat.stepCount} {chat.stepCount === 1 ? 'step' : 'steps'}
            {workedLabel ? ` · ${workedLabel}` : ''}
          </span>
        </span>
        <span className={`${styles.turnRowRight} ${styles.tabular}`}>
          <span className={chat.cacheHitPct >= 80 ? styles.turnCacheGood : styles.turnCacheMuted}>
            {chat.cacheHitPct}% cache
          </span>
          <span className={styles.turnRowOut}>{formatCompactNumber(chat.outputTokens)} out</span>
          <span
            aria-hidden="true"
            className={`${styles.turnChevron} ${isOpen ? styles.turnChevronOpen : ''}`}
          >
            ▸
          </span>
        </span>
      </button>

      <div className={`${styles.turnCollapse} ${isOpen ? styles.turnCollapseOpen : ''}`}>
        <div className={styles.turnCollapseInner}>
          {chat.promptPreview && (
            <div className={styles.turnPromptSnippet} title={chat.promptPreview}>
              "{chat.promptPreview}"
            </div>
          )}

          <div className={`${styles.turnDetailGrid} ${styles.tabular}`}>
            <span className={styles.turnDetailKey}>Model</span>
            <span className={styles.turnDetailValStrong}>{modelName}</span>

            {workedLabel && (
              <>
                <span className={styles.turnDetailKey}>Worked</span>
                <span className={styles.turnDetailValStrong}>{workedLabel}</span>
              </>
            )}

            <span className={styles.turnDetailKey}>Steps</span>
            <span className={styles.turnDetailVal}>
              {chat.stepCount} model {chat.stepCount === 1 ? 'call' : 'calls'}
            </span>

            {savedTokens > 0 && (
              <>
                <span className={styles.turnDetailKey}>Tokens saved</span>
                <span className={styles.turnCacheGood}>
                  ~{formatCompactNumber(savedTokens)} tok
                </span>
              </>
            )}

            <span className={styles.turnDetailKey}>Cache hit</span>
            <span className={chat.cacheHitPct >= 80 ? styles.turnCacheGood : styles.turnDetailVal}>
              {chat.cacheHitPct}%
            </span>

            <span className={styles.turnDetailKey}>Uncached input</span>
            <span className={styles.turnDetailVal}>
              {chat.uncachedInputTokens.toLocaleString()} tok
            </span>

            <span className={styles.turnDetailKey}>Cached input</span>
            <span className={styles.turnDetailVal}>
              {chat.cacheReadTokens.toLocaleString()} tok
            </span>

            {chat.cacheCreationInputTokens > 0 && (
              <>
                <span className={styles.turnDetailKey}>Cache write</span>
                <span className={styles.turnDetailVal}>
                  {chat.cacheCreationInputTokens.toLocaleString()} tok
                </span>
              </>
            )}

            <span className={styles.turnDetailKey}>Output / thinking</span>
            <span className={styles.turnDetailVal}>{chat.outputTokens.toLocaleString()} tok</span>

            {chat.totalUsd > 0 && (
              <>
                <span className={styles.turnDetailKey}>Est. API cost</span>
                <span className={styles.turnDetailValStrong}>{formatUsd(chat.totalUsd)}</span>
              </>
            )}
          </div>

          {showNestedSteps && chat.steps.length > 0 && (
            <div className={styles.turnSubList}>
              <div className={styles.turnSubListTitle}>
                Steps ({chat.steps.length})
              </div>
              {chat.steps.map((step, sIdx) => (
                <TurnRowItem
                  key={step.turn}
                  pt={step}
                  stepOrder={sIdx + 1}
                  prevContextTokens={sIdx > 0 ? chat.steps[sIdx - 1].contextTokens : undefined}
                  prevTs={sIdx > 0 ? chat.steps[sIdx - 1].ts : chat.startedAt}
                  fallbackModel={modelName}
                  isOpen={openStepTurn === step.turn}
                  onToggle={() =>
                    setOpenStepTurn((prev) => (prev === step.turn ? null : step.turn))
                  }
                  compact
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export const TurnUsageCard: React.FC<TurnUsageCardProps> = ({
  contextWindow,
  activities,
  onOpenTurnsTab,
}) => {
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null)

  const chatTurns = useMemo(() => resolveChatTurns(contextWindow), [contextWindow])
  const recentChats = useMemo(() => [...chatTurns].reverse().slice(0, 5), [chatTurns])

  if (recentChats.length === 0) {
    return null
  }

  const latest = recentChats[0]
  const fallbackModel = contextWindow?.modelLabel ?? contextWindow?.model

  return (
    <section className={styles.panel} aria-label="Recent turn usage">
      <div className={styles.turnCardHeader}>
        <div className={styles.turnHeaderLeft}>
          <span className={styles.panelTitle}>Turn usage</span>
          {onOpenTurnsTab && (
            <button
              type="button"
              className={styles.turnOpenTabIconBtn}
              onClick={onOpenTurnsTab}
              title={`Open all ${chatTurns.length} turns & analytics`}
              aria-label={`Open all ${chatTurns.length} turns`}
            >
              ↗
            </button>
          )}
        </div>
        <span
          className={`${styles.panelMeta} ${styles.tabular}`}
          title={`Latest #${latest.index}: ${latest.totalTokens.toLocaleString()} total tokens across ${latest.stepCount} step(s)`}
        >
          #{latest.index} · {formatCompactNumber(latest.totalTokens)} tok · {latest.cacheHitPct}% cache
        </span>
      </div>

      <div className={styles.turnCardBody}>
        {recentChats.map((chat) => (
          <ChatTurnRow
            key={chat.index}
            chat={chat}
            savedTokens={computeChatSavedTokens(chat, activities)}
            fallbackModel={fallbackModel}
            isOpen={expandedIndex === chat.index}
            onToggle={() =>
              setExpandedIndex((prev) => (prev === chat.index ? null : chat.index))
            }
          />
        ))}
      </div>
    </section>
  )
}
