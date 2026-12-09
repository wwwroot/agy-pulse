import React, { useMemo, useState } from 'react'
import { calculateInputSavingsUsd } from '../../shared/pricing.ts'
import type {
  ActivityItem,
  ConversationContextUsage,
  CostPricingOverrides,
  GoogleAiPlanId,
  QuotaSnapshot,
  SavingsCategory,
  TokenSavingsSummary,
} from '../../shared/types.ts'
import styles from '../terminal.module.css'
import type { SessionScope } from '../utils/api.ts'
import {
  formatBytes,
  formatCompactNumber,
  formatLatency,
  formatUsd,
} from '../utils/format.ts'
import { ContextWindowCard } from './ContextWindowCard.tsx'
import { QuotaCard } from './QuotaCard.tsx'
import { TurnUsageCard } from './TurnUsageCard.tsx'

export interface OverviewViewProps {
  visible: boolean
  scope: SessionScope
  onScopeChange: (scope: SessionScope) => void
  contextWindow: ConversationContextUsage | null
  googleAiPlan: GoogleAiPlanId
  costPricingOverrides?: CostPricingOverrides
  quotas: QuotaSnapshot | null
  refreshingQuotas: boolean
  onRefreshQuotas: () => void
  telemetry: TokenSavingsSummary
  activities?: ActivityItem[]
  dedupEntryCount: number
  now: number
  onClearDedup: () => Promise<void>
  onExportSession: (format: 'markdown' | 'json') => Promise<void>
  onResetTelemetry: () => Promise<void>
  onOpenTurnsTab?: () => void
}

interface MechanismMeta {
  key: SavingsCategory
  label: string
}

const MECHANISMS: MechanismMeta[] = [
  { key: 'read-dedup', label: 'Skipped re-reads' },
  { key: 'outline-read', label: 'Code outlines' },
  { key: 'symbol-read', label: 'Targeted symbols' },
  { key: 'batch-read', label: 'Bundled reads' },
  { key: 'grep-progressive', label: 'Smart search' },
  { key: 'git-compact', label: 'Compact git' },
  { key: 'json-digest', label: 'JSON summary' },
  { key: 'spillover', label: 'Large output trim' },
  { key: 'batch-mutate', label: 'Bundled edits' },
  { key: 'native-doc', label: 'Docs & tables' },
]

export const OverviewView: React.FC<OverviewViewProps> = ({
  visible,
  scope,
  onScopeChange,
  contextWindow,
  googleAiPlan,
  costPricingOverrides,
  quotas,
  refreshingQuotas,
  onRefreshQuotas,
  telemetry,
  activities,
  dedupEntryCount,
  now,
  onClearDedup,
  onExportSession,
  onResetTelemetry,
  onOpenTurnsTab,
}) => {
  const [busyAction, setBusyAction] = useState<string | null>(null)

  const reductionPct = useMemo(() => {
    if (telemetry.totalRawBytes <= 0 || telemetry.totalSavedBytes <= 0) return 0
    return Math.min(100, Math.round((telemetry.totalSavedBytes / telemetry.totalRawBytes) * 100))
  }, [telemetry.totalRawBytes, telemetry.totalSavedBytes])

  const activeRows = useMemo(() => {
    const rawRows = MECHANISMS.map((meta, order) => {
      const stats = telemetry.byCategory?.[meta.key] ?? {
        calls: 0,
        savedBytes: 0,
        estimatedTokensSaved: 0,
      }
      const isTripsOnly =
        stats.savedBytes === 0 && (stats.roundTripsSaved ?? 0) > 0
      const isActive =
        stats.savedBytes > 0 ||
        stats.estimatedTokensSaved > 0 ||
        (stats.roundTripsSaved ?? 0) > 0
      return { meta, stats, order, isActive, isTripsOnly }
    }).filter((r) => r.isActive)

    const maxBytes = rawRows.reduce((max, row) => Math.max(max, row.stats.savedBytes), 0)
    const maxTrips = rawRows.reduce(
      (max, row) => Math.max(max, row.stats.roundTripsSaved ?? 0),
      0,
    )

    return rawRows
      .map((row) => {
        const sharePct =
          telemetry.totalSavedBytes > 0
            ? Math.round((row.stats.savedBytes / telemetry.totalSavedBytes) * 100)
            : 0
        const trips = row.stats.roundTripsSaved ?? 0
        const barWidthPct = row.isTripsOnly
          ? maxTrips > 0
            ? Math.max(6, Math.round((trips / maxTrips) * 100))
            : 0
          : maxBytes > 0
            ? Math.max(
                row.stats.savedBytes > 0 ? 3 : 0,
                Math.round((row.stats.savedBytes / maxBytes) * 100),
              )
            : 0
        return { ...row, sharePct, barWidthPct, trips }
      })
      .sort((a, b) => {
        if (a.isTripsOnly !== b.isTripsOnly) return a.isTripsOnly ? 1 : -1
        if (b.stats.savedBytes !== a.stats.savedBytes) {
          return b.stats.savedBytes - a.stats.savedBytes
        }
        if (b.trips !== a.trips) {
          return b.trips - a.trips
        }
        return a.order - b.order
      })
  }, [telemetry.byCategory, telemetry.totalSavedBytes])

  const pulseSavings = useMemo(
    () =>
      calculateInputSavingsUsd(
        telemetry.estimatedTokensSaved,
        contextWindow?.model,
        now,
        costPricingOverrides,
      ),
    [telemetry.estimatedTokensSaved, contextWindow?.model, now, costPricingOverrides],
  )

  const runQuickAction = async (key: string, fn: () => Promise<void>) => {
    if (busyAction) return
    setBusyAction(key)
    try {
      await fn()
    } finally {
      setBusyAction(null)
    }
  }

  return (
    <section
      className={`${styles.overviewView} ${!visible ? styles.hiddenPane : ''}`}
      aria-label="Context usage, quotas, and token savings"
    >
      <div className={styles.overviewInner}>
        <div className={styles.overviewTopBar}>
          <div className={styles.filterGroup} role="tablist" aria-label="Telemetry scope">
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'conversation'}
              className={`${styles.filterPill} ${
                scope === 'conversation' ? styles.filterPillActive : ''
              }`}
              onClick={() => onScopeChange('conversation')}
            >
              This chat
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'all'}
              className={`${styles.filterPill} ${scope === 'all' ? styles.filterPillActive : ''}`}
              title="Aggregate usage across conversations in this project workspace"
              onClick={() => onScopeChange('all')}
            >
              This project
            </button>
          </div>

          <div className={styles.overviewQuickActions}>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnSm}`}
              disabled={busyAction !== null || dedupEntryCount === 0}
              title="Clear session read-dedup cache"
              onClick={() => void runQuickAction('dedup', onClearDedup)}
            >
              {busyAction === 'dedup' ? 'Clearing…' : 'Clear dedup'}
            </button>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnSm}`}
              disabled={busyAction !== null}
              title="Export session report as Markdown"
              onClick={() => void runQuickAction('md', () => onExportSession('markdown'))}
            >
              .md
            </button>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnSm}`}
              disabled={busyAction !== null}
              title="Export session report as JSON"
              onClick={() => void runQuickAction('json', () => onExportSession('json'))}
            >
              .json
            </button>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnSm}`}
              disabled={busyAction !== null || telemetry.totalCalls === 0}
              title="Reset recorded token savings stats"
              onClick={() => void runQuickAction('reset', onResetTelemetry)}
            >
              {busyAction === 'reset' ? 'Resetting…' : 'Reset'}
            </button>
          </div>
        </div>

        {scope === 'conversation' && (
          <>
            <ContextWindowCard contextWindow={contextWindow} googleAiPlan={googleAiPlan} />
            <TurnUsageCard
              contextWindow={contextWindow}
              activities={activities}
              onOpenTurnsTab={onOpenTurnsTab}
            />
          </>
        )}

        <QuotaCard
          quotas={quotas}
          now={now}
          refreshing={refreshingQuotas}
          onRefresh={onRefreshQuotas}
        />

        <div className={`${styles.summaryBlock} ${styles.savingsSplitCard}`}>
          <div className={styles.savingsSplitLeft}>
            <div className={styles.summaryHero}>
              <div className={styles.summaryFigureRow}>
                <span
                  className={`${styles.summaryFigure} ${styles.tabular}`}
                  title={`${telemetry.estimatedTokensSaved.toLocaleString()} estimated tokens saved`}
                >
                  {formatCompactNumber(telemetry.estimatedTokensSaved)}
                </span>
                <span className={styles.summaryUnit}>saved</span>
                {reductionPct > 0 && (
                  <span className={`${styles.summaryDelta} ${styles.tabular}`}>
                    -{reductionPct}%
                  </span>
                )}
              </div>

              {pulseSavings.usd > 0 && (
                <div
                  className={`${styles.savingsUsdSub} ${styles.tabular}`}
                  title={`Estimated API input savings at $${pulseSavings.rate.inputPerMillion}/1M (${pulseSavings.rate.label})`}
                >
                  ~{formatUsd(pulseSavings.usd)} est. saved
                </div>
              )}

              <div className={styles.summaryBarTrack} aria-hidden="true">
                <div
                  className={styles.summaryBarFill}
                  style={{ width: `${reductionPct}%` }}
                />
              </div>
            </div>

            <div className={`${styles.savingsMiniStats} ${styles.tabular}`}>
              <span title={`Trimmed ${formatBytes(telemetry.totalSavedBytes)} of ${formatBytes(telemetry.totalRawBytes)}`}>
                <strong>{formatBytes(telemetry.totalSavedBytes)}</strong> trimmed
              </span>
              <span
                title={
                  telemetry.medianDurationMs !== undefined
                    ? `Median: ${formatLatency(telemetry.medianDurationMs)}`
                    : `Average: ${formatLatency(telemetry.avgDurationMs)}`
                }
              >
                <strong>{telemetry.totalCalls.toLocaleString()}</strong> calls ·{' '}
                {telemetry.medianDurationMs !== undefined
                  ? formatLatency(telemetry.medianDurationMs)
                  : formatLatency(telemetry.avgDurationMs)}
              </span>
              {telemetry.roundTripsSaved > 0 && (
                <span>
                  <strong>{telemetry.roundTripsSaved.toLocaleString()}</strong> trips saved
                </span>
              )}
              {telemetry.dedupHits > 0 && (
                <span>
                  <strong>{telemetry.dedupHits.toLocaleString()}</strong> skipped
                </span>
              )}
            </div>
          </div>

          <div className={styles.savingsSplitRight}>
            <div className={styles.savingsRightHeader}>
              <span className={styles.savingsRightTitle}>How it saved</span>
              {activeRows.length > 0 && (
                <span className={`${styles.panelMeta} ${styles.tabular}`}>
                  {activeRows.length} active
                </span>
              )}
            </div>

            {activeRows.length === 0 ? (
              <div className={styles.panelEmpty}>
                No savings recorded in {scope === 'all' ? 'this project' : 'this chat'} yet.
              </div>
            ) : (
              <div className={styles.savingsCompactList}>
                {activeRows.map(({ meta, stats, sharePct, barWidthPct, isTripsOnly, trips }) => (
                  <div
                    key={meta.key}
                    className={styles.savingsCompactRow}
                    title={`${meta.label}: ${stats.calls.toLocaleString()}× · ${formatBytes(stats.savedBytes)} (${sharePct}%)`}
                  >
                    <div className={styles.savingsCompactTop}>
                      <span className={styles.savingsCompactName}>{meta.label}</span>
                      <span className={`${styles.savingsCompactVal} ${styles.tabular}`}>
                        {isTripsOnly
                          ? `${trips.toLocaleString()} trips`
                          : formatCompactNumber(stats.estimatedTokensSaved)}
                      </span>
                    </div>
                    <div className={styles.mechBarTrack} aria-hidden="true">
                      <div className={styles.mechBarFill} style={{ width: `${barWidthPct}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
