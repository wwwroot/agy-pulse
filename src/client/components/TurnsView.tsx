import React, { useEffect, useMemo, useRef, useState } from 'react'
import type {
  ActivityItem,
  ConversationChatTurn,
  ConversationContextUsage,
} from '../../shared/types.ts'
import styles from '../terminal.module.css'
import { formatCompactNumber, formatUsd } from '../utils/format.ts'
import {
  ChatTurnRow,
  computeChatSavedTokens,
  formatWorkedDuration,
  getCacheHitClass,
  resolveChatTurns,
} from './TurnUsageCard.tsx'

export interface TurnsViewProps {
  visible: boolean
  contextWindow: ConversationContextUsage | null
  activities?: ActivityItem[]
}

type ChartMetric = 'total' | 'output' | 'cost'
type TurnFilter = 'all' | 'multi_step' | 'high_out' | 'low_cache' | 'errors'

const HISTORY_PAGE_SIZE = 20

const CHART_H = 148
const DEFAULT_CHART_W = 620
const MIN_CHART_W = 240
const PAD_LEFT = 42
const PAD_RIGHT = 8
const PAD_TOP = 12
const PAD_BOTTOM = 18
const PLOT_H = CHART_H - PAD_TOP - PAD_BOTTOM

function metricValue(chat: ConversationChatTurn, metric: ChartMetric): number {
  if (metric === 'output') return chat.outputTokens
  if (metric === 'cost') return chat.totalUsd
  return chat.totalTokens
}

function formatMetricValue(val: number, metric: ChartMetric): string {
  if (metric === 'cost') return formatUsd(val)
  return formatCompactNumber(Math.round(val))
}

export const TurnsView: React.FC<TurnsViewProps> = ({ visible, contextWindow, activities }) => {
  const [metric, setMetric] = useState<ChartMetric>('total')
  const [filter, setFilter] = useState<TurnFilter>('all')
  const [visibleCount, setVisibleCount] = useState<number>(HISTORY_PAGE_SIZE)
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null)
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null)
  const chartWrapRef = useRef<HTMLDivElement | null>(null)
  const [chartWidth, setChartWidth] = useState<number>(DEFAULT_CHART_W)

  const chatTurns = useMemo(() => resolveChatTurns(contextWindow), [contextWindow])

  useEffect(() => {
    if (!visible) return
    const el = chartWrapRef.current
    if (!el) return
    const updateWidth = () => {
      const next = Math.max(MIN_CHART_W, Math.round(el.clientWidth || DEFAULT_CHART_W))
      setChartWidth((prev) => (prev === next ? prev : next))
    }
    updateWidth()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateWidth)
      return () => window.removeEventListener('resize', updateWidth)
    }
    const observer = new ResizeObserver(() => updateWidth())
    observer.observe(el)
    return () => observer.disconnect()
  }, [visible, chatTurns.length])

  const plotW = Math.max(120, chartWidth - PAD_LEFT - PAD_RIGHT)

  const savedByIndex = useMemo(() => {
    const map = new Map<number, number>()
    for (const c of chatTurns) {
      map.set(c.index, computeChatSavedTokens(c, activities))
    }
    return map
  }, [chatTurns, activities])

  const chartData = useMemo(() => {
    if (chatTurns.length === 0) return null
    const rawMax = chatTurns.reduce((m, c) => Math.max(m, metricValue(c, metric)), 0)
    const yMax = Math.max(rawMax * 1.12, metric === 'cost' ? 0.001 : 100)

    const n = chatTurns.length
    const slotW = plotW / Math.max(1, n)
    const barW = Math.max(4, Math.min(36, slotW * 0.68))

    const bars = chatTurns.map((chat, i) => {
      const val = metricValue(chat, metric)
      const ratio = Math.min(1, Math.max(0, val / yMax))
      const h = Math.max(ratio > 0 ? 2 : 0, ratio * PLOT_H)
      const x = PAD_LEFT + i * slotW + (slotW - barW) * 0.5
      const y = PAD_TOP + PLOT_H - h
      const cacheRatio =
        metric === 'total' && chat.totalTokens > 0
          ? Math.min(1, Math.max(0, chat.cacheReadTokens / chat.totalTokens))
          : 0
      const cachedH = h * cacheRatio
      return { chat, x, y, w: barW, h, cachedH }
    })
    return { yMax, bars }
  }, [chatTurns, metric, plotW])

  const errorTurnCount = useMemo(
    () => chatTurns.filter((c) => (c.errorCount ?? 0) > 0 || (c.canceledCount ?? 0) > 0).length,
    [chatTurns],
  )

  const filteredDesc = useMemo(() => {
    const rev = [...chatTurns].reverse()
    if (filter === 'all') return rev
    if (filter === 'multi_step') return rev.filter((c) => c.stepCount > 1)
    if (filter === 'high_out') return rev.filter((c) => c.outputTokens >= 2_000)
    if (filter === 'errors') {
      return rev.filter((c) => (c.errorCount ?? 0) > 0 || (c.canceledCount ?? 0) > 0)
    }
    return rev.filter((c) => c.cacheHitPct < 80)
  }, [chatTurns, filter])

  const visibleTurns = useMemo(
    () => filteredDesc.slice(0, visibleCount),
    [filteredDesc, visibleCount],
  )
  const remainingCount = Math.max(0, filteredDesc.length - visibleTurns.length)

  useEffect(() => {
    setVisibleCount(HISTORY_PAGE_SIZE)
  }, [filter, contextWindow?.conversationId])

  const activeChat = useMemo(() => {
    if (chatTurns.length === 0) return null
    if (hoveredIndex !== null) {
      return chatTurns.find((c) => c.index === hoveredIndex) ?? chatTurns[chatTurns.length - 1]
    }
    return chatTurns[chatTurns.length - 1]
  }, [chatTurns, hoveredIndex])

  const totalSteps = useMemo(
    () => chatTurns.reduce((sum, c) => sum + c.stepCount, 0),
    [chatTurns],
  )
  const fallbackModel = contextWindow?.modelLabel ?? contextWindow?.model
  const activeWorked =
    activeChat && activeChat.startedAt > 0 && activeChat.endedAt >= activeChat.startedAt
      ? formatWorkedDuration(activeChat.endedAt - activeChat.startedAt)
      : ''
  const activeSaved = activeChat ? savedByIndex.get(activeChat.index) ?? 0 : 0

  return (
    <section
      className={`${styles.overviewView} ${!visible ? styles.hiddenPane : ''}`}
      aria-label="Turn usage analytics and nested step history"
    >
      <div className={styles.overviewInner}>
        {chatTurns.length === 0 ? (
          <div className={styles.panel} style={{ padding: '14px' }}>
            <div className={styles.panelTitle}>Turns</div>
            <div className={styles.panelEmpty} style={{ padding: '8px 0 0' }}>
              No turns recorded yet.
            </div>
          </div>
        ) : (
          <>
            <div className={styles.panel}>
              <div className={styles.turnCardHeader}>
                <div className={styles.turnHeaderLeft}>
                  <span className={styles.panelTitle}>Analytics</span>
                  <span className={`${styles.panelMeta} ${styles.tabular}`}>
                    {chatTurns.length} · {totalSteps} steps
                  </span>
                </div>

                <div className={styles.filterGroup} role="tablist" aria-label="Chart metric">
                  {(
                    [
                      ['total', 'Total'],
                      ['output', 'Output'],
                      ['cost', 'Cost'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={metric === id}
                      className={`${styles.filterPill} ${
                        metric === id ? styles.filterPillActive : ''
                      }`}
                      onClick={() => setMetric(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {activeChat && (
                <div className={`${styles.turnsChartReadout} ${styles.tabular}`}>
                  <span>
                    <strong>#{activeChat.index}</strong>
                    {' · '}
                    {activeChat.stepCount} {activeChat.stepCount === 1 ? 'step' : 'steps'}
                    {activeWorked ? ` · ${activeWorked}` : ''}
                    {' · '}
                    {formatCompactNumber(activeChat.totalTokens)} tok
                    {' · '}
                    <span className={getCacheHitClass(activeChat.cacheHitPct)}>
                      {activeChat.cacheHitPct}% cache
                    </span>
                    {activeSaved > 0 ? ` · ~${formatCompactNumber(activeSaved)} saved` : ''}
                    {(activeChat.errorCount ?? 0) > 0 && (
                      <>
                        {' · '}
                        <span className={styles.turnCacheFatal}>
                          {activeChat.errorCount} err
                        </span>
                      </>
                    )}
                  </span>
                  {activeChat.totalUsd > 0 && (
                    <span className={styles.turnsChartCost}>{formatUsd(activeChat.totalUsd)}</span>
                  )}
                </div>
              )}

              {chartData && (
                <div ref={chartWrapRef} className={styles.turnsChartWrap}>
                  <svg
                    viewBox={`0 0 ${chartWidth} ${CHART_H}`}
                    width="100%"
                    height={CHART_H}
                    className={styles.turnsChartSvg}
                    onMouseLeave={() => setHoveredIndex(null)}
                    role="img"
                    aria-label={`Per-turn ${metric} bar chart`}
                  >
                    <line
                      x1={PAD_LEFT}
                      y1={PAD_TOP}
                      x2={PAD_LEFT + plotW}
                      y2={PAD_TOP}
                      className={styles.contextChartGridLine}
                    />
                    <line
                      x1={PAD_LEFT}
                      y1={PAD_TOP + PLOT_H * 0.5}
                      x2={PAD_LEFT + plotW}
                      y2={PAD_TOP + PLOT_H * 0.5}
                      className={styles.contextChartGridLine}
                    />
                    <line
                      x1={PAD_LEFT}
                      y1={PAD_TOP + PLOT_H}
                      x2={PAD_LEFT + plotW}
                      y2={PAD_TOP + PLOT_H}
                      className={styles.contextChartGridLine}
                    />

                    <text
                      x={PAD_LEFT - 6}
                      y={PAD_TOP + 3}
                      textAnchor="end"
                      className={styles.contextChartLimitLabel}
                    >
                      {formatMetricValue(chartData.yMax, metric)}
                    </text>
                    <text
                      x={PAD_LEFT - 6}
                      y={PAD_TOP + PLOT_H * 0.5 + 3}
                      textAnchor="end"
                      className={styles.contextChartLimitLabel}
                    >
                      {formatMetricValue(chartData.yMax * 0.5, metric)}
                    </text>
                    <text
                      x={PAD_LEFT - 6}
                      y={PAD_TOP + PLOT_H + 3}
                      textAnchor="end"
                      className={styles.contextChartLimitLabel}
                    >
                      0
                    </text>

                    {chartData.bars.map((bar) => {
                      const isActive =
                        hoveredIndex === bar.chat.index || expandedIndex === bar.chat.index
                      return (
                        <g
                          key={bar.chat.index}
                          style={{ cursor: 'pointer' }}
                          onMouseEnter={() => setHoveredIndex(bar.chat.index)}
                          onClick={() =>
                            setExpandedIndex((prev) =>
                              prev === bar.chat.index ? null : bar.chat.index,
                            )
                          }
                        >
                          <rect
                            x={bar.x}
                            y={bar.y}
                            width={bar.w}
                            height={bar.h}
                            rx={2}
                            fill={
                              metric === 'cost' ? 'var(--term-warn)' : 'var(--term-accent)'
                            }
                            opacity={isActive ? 1 : 0.72}
                          />
                          {metric === 'total' && bar.cachedH > 0 && (
                            <rect
                              x={bar.x}
                              y={bar.y + (bar.h - bar.cachedH)}
                              width={bar.w}
                              height={bar.cachedH}
                              rx={2}
                              fill="var(--term-ok)"
                              opacity={isActive ? 0.95 : 0.78}
                            />
                          )}
                          {(bar.chat.errorCount ?? 0) > 0 && (
                            <circle
                              cx={bar.x + bar.w * 0.5}
                              cy={Math.max(PAD_TOP - 4, bar.y - 5)}
                              r={2.5}
                              fill="var(--term-err)"
                            />
                          )}
                        </g>
                      )
                    })}

                    <text
                      x={PAD_LEFT}
                      y={CHART_H - 3}
                      textAnchor="start"
                      className={styles.contextChartLimitLabel}
                    >
                      #{chatTurns[0].index}
                    </text>
                    <text
                      x={PAD_LEFT + plotW}
                      y={CHART_H - 3}
                      textAnchor="end"
                      className={styles.contextChartLimitLabel}
                    >
                      #{chatTurns[chatTurns.length - 1].index}
                    </text>
                  </svg>
                </div>
              )}
            </div>

            <div className={styles.panel}>
              <div className={styles.turnCardHeader}>
                <span className={styles.panelTitle}>
                  History ({filteredDesc.length})
                </span>
                <div className={styles.filterGroup} role="tablist" aria-label="Filter turns">
                  {(
                    [
                      ['all', 'All'],
                      ['multi_step', 'Multi-step'],
                      ['high_out', '2K+ out'],
                      ['low_cache', '<80% cache'],
                      ...(errorTurnCount > 0 ? ([['errors', `Errors (${errorTurnCount})`]] as const) : []),
                    ] as ReadonlyArray<readonly [TurnFilter, string]>
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={filter === id}
                      className={`${styles.filterPill} ${
                        filter === id ? styles.filterPillActive : ''
                      }`}
                      onClick={() => setFilter(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className={styles.turnCardBody}>
                {filteredDesc.length === 0 ? (
                  <div className={styles.panelEmpty}>No turns match this filter.</div>
                ) : (
                  <>
                    {visibleTurns.map((chat) => (
                      <ChatTurnRow
                        key={chat.index}
                        chat={chat}
                        savedTokens={savedByIndex.get(chat.index) ?? 0}
                        fallbackModel={fallbackModel}
                        isOpen={expandedIndex === chat.index}
                        onToggle={() =>
                          setExpandedIndex((prev) => (prev === chat.index ? null : chat.index))
                        }
                        showNestedSteps
                      />
                    ))}
                    {remainingCount > 0 && (
                      <button
                        type="button"
                        className={styles.turnLoadMoreBtn}
                        onClick={() => setVisibleCount((prev) => prev + HISTORY_PAGE_SIZE)}
                      >
                        Load more ({remainingCount} remaining)
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  )
}
