import React, { useId, useMemo } from 'react'
import { getGoogleAiPlan } from '../../shared/pricing.ts'
import type { ConversationContextUsage, GoogleAiPlanId } from '../../shared/types.ts'
import styles from '../terminal.module.css'
import { formatCompactNumber, formatUsd } from '../utils/format.ts'
import { getCacheHitClass } from './TurnUsageCard.tsx'

export interface ContextWindowCardProps {
  contextWindow: ConversationContextUsage | null
  googleAiPlan?: GoogleAiPlanId
}

const WARN_THRESHOLD_PCT = 65
const COMPACT_THRESHOLD_PCT = 85
const PRESSURE_CRITICAL_PCT = 80
const PRESSURE_SEVERE_PCT = 90
const PRESSURE_FATAL_PCT = 95

// Seamless 200-unit-wide sine wave paths (period = 100) for dual-layer parallax loop.
const BACK_WAVE_FILL_PATH =
  'M 0 0 C 12.5 0 12.5 -4 25 -4 C 37.5 -4 37.5 0 50 0 C 62.5 0 62.5 4 75 4 C 87.5 4 87.5 0 100 0 C 112.5 0 112.5 -4 125 -4 C 137.5 -4 137.5 0 150 0 C 162.5 0 162.5 4 175 4 C 187.5 4 187.5 0 200 0 L 200 125 L 0 125 Z'

const FRONT_WAVE_CREST_PATH =
  'M 0 0 C 12.5 0 12.5 -3.5 25 -3.5 C 37.5 -3.5 37.5 0 50 0 C 62.5 0 62.5 3.5 75 3.5 C 87.5 3.5 87.5 0 100 0 C 112.5 0 112.5 -3.5 125 -3.5 C 137.5 -3.5 137.5 0 150 0 C 162.5 0 162.5 3.5 175 3.5 C 187.5 3.5 187.5 0 200 0'

const FRONT_WAVE_FILL_PATH = `${FRONT_WAVE_CREST_PATH} L 200 125 L 0 125 Z`

function getContextSeverity(usagePct: number | null): 'ok' | 'warn' | 'err' {
  if (usagePct !== null && usagePct >= PRESSURE_CRITICAL_PCT) return 'err'
  if (usagePct !== null && usagePct >= WARN_THRESHOLD_PCT) return 'warn'
  return 'ok'
}

function getPressureTier(usagePct: number | null): 0 | 1 | 2 | 3 {
  if (usagePct === null || usagePct < PRESSURE_CRITICAL_PCT) return 0
  if (usagePct >= PRESSURE_FATAL_PCT) return 3
  if (usagePct >= PRESSURE_SEVERE_PCT) return 2
  return 1
}

function formatSignedDelta(delta: number, contextTokens: number): {
  text: string
  tone: 'neutral' | 'ok' | 'warn'
} {
  if (!Number.isFinite(delta) || delta === 0) {
    return { text: '0', tone: 'neutral' }
  }
  if (delta < 0) {
    const abs = Math.abs(delta)
    const isCompaction = abs >= Math.max(8_000, contextTokens * 0.15)
    return {
      text: isCompaction
        ? `-${formatCompactNumber(abs)} compacted`
        : `-${formatCompactNumber(abs)}`,
      tone: 'ok',
    }
  }
  return {
    text: `+${formatCompactNumber(delta)} last turn`,
    tone: delta >= 25_000 ? 'warn' : 'neutral',
  }
}

export const ContextWindowCard: React.FC<ContextWindowCardProps> = ({
  contextWindow,
  googleAiPlan,
}) => {
  const activePlan = getGoogleAiPlan(googleAiPlan)
  const uid = useId().replace(/:/g, '')
  const orbClipId = `${uid}-orb-clip`
  const orbMaskId = `${uid}-orb-mask`
  const orbGradId = `${uid}-orb-grad`

  const hasContext = Boolean(contextWindow && contextWindow.available)
  const usagePct = contextWindow?.usagePct ?? null
  const severity = getContextSeverity(usagePct)
  const pressureTier = getPressureTier(usagePct)

  const orbState = useMemo(() => {
    if (!contextWindow || !contextWindow.available) {
      return {
        fillPct: 0,
        liquidY: 104,
        centerValue: '—',
        isCenterFilled: false,
      }
    }
    const pct = contextWindow.usagePct
    const fillPct =
      pct === null
        ? contextWindow.contextTokens > 0
          ? 35
          : 0
        : Math.min(100, Math.max(0, pct))
    const liquidY =
      fillPct <= 0
        ? 104
        : fillPct >= 100
          ? -8
          : Number((96 - (fillPct / 100) * 96).toFixed(1))

    const centerValue =
      pct !== null ? `${pct.toFixed(1)}%` : formatCompactNumber(contextWindow.contextTokens)
    const isCenterFilled = fillPct >= 52
    return { fillPct, liquidY, centerValue, isCenterFilled }
  }, [contextWindow])

  const breakdown = useMemo(() => {
    if (!contextWindow || !contextWindow.available) return null
    const totalUsed = Math.max(0, contextWindow.contextTokens)
    const limit =
      contextWindow.contextLimit !== null && contextWindow.contextLimit > 0
        ? contextWindow.contextLimit
        : null
    const denom = limit ?? Math.max(totalUsed, 1)
    const inst =
      typeof contextWindow.instructionsTokens === 'number' && contextWindow.instructionsTokens > 0
        ? Math.min(totalUsed, contextWindow.instructionsTokens)
        : 0
    const chat = Math.max(0, totalUsed - inst)
    const free = limit !== null ? Math.max(0, limit - totalUsed) : null

    const instPct = Math.min(100, Math.max(0, (inst / denom) * 100))
    const chatPct = Math.min(100 - instPct, Math.max(0, (chat / denom) * 100))
    return { inst, chat, free, instPct, chatPct, hasLimit: limit !== null }
  }, [contextWindow])

  const compactions = hasContext && Array.isArray(contextWindow!.compactions)
    ? contextWindow!.compactions
    : []
  const compactionCount =
    hasContext && typeof contextWindow!.compactionCount === 'number' && contextWindow!.compactionCount > 0
      ? contextWindow!.compactionCount
      : hasContext &&
          contextWindow!.peakContextTokens > Math.max(0, contextWindow!.contextTokens) * 1.15
        ? 1
        : 0
  const wasCompacted = compactionCount > 0
  const compactionTitle =
    compactions.length > 0
      ? `Compacted ${compactionCount}×: ` +
        compactions
          .map(
            (c, i) =>
              `#${i + 1} (turn ${c.turn}: ${formatCompactNumber(c.fromTokens)} → ${formatCompactNumber(c.toTokens)})`,
          )
          .join(' · ')
      : `Peak ${formatCompactNumber(contextWindow?.peakContextTokens ?? 0)} → ${formatCompactNumber(contextWindow?.contextTokens ?? 0)} after auto-compaction`

  const visibleCompactionOrbs = Math.min(compactionCount, 6)
  const extraCompactions = Math.max(0, compactionCount - visibleCompactionOrbs)

  const deltaInfo = hasContext
    ? formatSignedDelta(contextWindow!.lastTurnDeltaTokens, contextWindow!.contextTokens)
    : { text: '0', tone: 'neutral' as const }

  return (
    <section
      className={`${styles.panel} ${styles.contextInstrument}`}
      aria-label="Conversation context window"
    >
      {!hasContext ? (
        <div className={styles.contextEmptyShell}>
          <div className={styles.contextLedgerHeader}>
            <div className={styles.contextTitleGroup}>
              <span className={styles.contextTitle}>Context window</span>
            </div>
          </div>
          <div className={styles.contextEmpty}>
            Waiting for the first model turn in this chat to track live context usage.
          </div>
        </div>
      ) : (
        <>
          <div className={styles.contextTopZone}>
            <div className={styles.contextOrbColumn}>
              <div
                className={`${styles.contextOrb} ${
                  severity === 'err'
                    ? styles.contextOrbErrRim
                    : severity === 'warn'
                      ? styles.contextOrbWarnRim
                      : ''
                } ${
                  pressureTier === 3
                    ? styles.contextOrbPressure3
                    : pressureTier === 2
                      ? styles.contextOrbPressure2
                      : pressureTier === 1
                        ? styles.contextOrbPressure1
                        : ''
                }`}
                role="img"
                aria-label={`Context window ${orbState.centerValue}${compactionCount > 0 ? `, compacted ${compactionCount} times` : ''}`}
                title={compactionCount > 0 ? compactionTitle : undefined}
              >
              <svg
                className={styles.contextOrbSvg}
                viewBox="0 0 100 100"
                aria-hidden="true"
              >
                <defs>
                  <clipPath id={orbClipId}>
                    <circle cx="50" cy="50" r="50" />
                  </clipPath>

                  <linearGradient id={orbGradId} x1="12%" y1="92%" x2="88%" y2="8%">
                    {severity === 'err' ? (
                      <>
                        <stop offset="0%" stopColor="var(--term-warn)" />
                        <stop offset="100%" stopColor="var(--term-err)" />
                      </>
                    ) : severity === 'warn' ? (
                      <>
                        <stop offset="0%" stopColor="var(--term-accent)" />
                        <stop offset="100%" stopColor="var(--term-warn)" />
                      </>
                    ) : (
                      <>
                        <stop offset="0%" stopColor="var(--term-accent)" />
                        <stop offset="100%" stopColor="var(--term-ok)" />
                      </>
                    )}
                  </linearGradient>

                  <mask id={orbMaskId}>
                    <rect x="0" y="0" width="100" height="100" fill="#000000" />
                    <g
                      className={styles.contextOrbLevelGroup}
                      style={{ transform: `translateY(${orbState.liquidY}px)` }}
                    >
                      <path
                        d={BACK_WAVE_FILL_PATH}
                        fill="rgba(255, 255, 255, 0.48)"
                        className={styles.contextOrbWaveBack}
                      />
                      <path
                        d={FRONT_WAVE_FILL_PATH}
                        fill="#ffffff"
                        className={styles.contextOrbWaveFront}
                      />
                    </g>
                  </mask>
                </defs>

                <g clipPath={`url(#${orbClipId})`}>
                  <rect
                    x="0"
                    y="0"
                    width="100"
                    height="100"
                    fill={`url(#${orbGradId})`}
                    mask={`url(#${orbMaskId})`}
                  />

                  <g
                    className={styles.contextOrbLevelGroup}
                    style={{ transform: `translateY(${orbState.liquidY}px)` }}
                  >
                    <path
                      d={FRONT_WAVE_CREST_PATH}
                      fill="none"
                      stroke="rgba(255, 255, 255, 0.42)"
                      strokeWidth="1.2"
                      className={styles.contextOrbWaveFront}
                    />
                    {orbState.fillPct > 8 && (
                      <>
                        <circle
                          cx="30"
                          cy="42"
                          r="1.4"
                          className={`${styles.contextOrbBubble} ${styles.contextOrbBubbleA}`}
                        />
                        <circle
                          cx="58"
                          cy="52"
                          r="2.1"
                          className={`${styles.contextOrbBubble} ${styles.contextOrbBubbleB}`}
                        />
                        <circle
                          cx="73"
                          cy="38"
                          r="1.6"
                          className={`${styles.contextOrbBubble} ${styles.contextOrbBubbleC}`}
                        />
                        {pressureTier >= 1 && (
                          <>
                            <circle
                              cx="20"
                              cy="66"
                              r="1.2"
                              className={`${styles.contextOrbBubble} ${styles.contextOrbBubbleD}`}
                            />
                            <circle
                              cx="44"
                              cy="74"
                              r="1.7"
                              className={`${styles.contextOrbBubble} ${styles.contextOrbBubbleE}`}
                            />
                            <circle
                              cx="80"
                              cy="64"
                              r="1.3"
                              className={`${styles.contextOrbBubble} ${styles.contextOrbBubbleF}`}
                            />
                          </>
                        )}
                        {pressureTier >= 2 && (
                          <>
                            <circle
                              cx="35"
                              cy="82"
                              r="1.5"
                              className={`${styles.contextOrbBubble} ${styles.contextOrbBubbleG}`}
                            />
                            <circle
                              cx="66"
                              cy="80"
                              r="1.9"
                              className={`${styles.contextOrbBubble} ${styles.contextOrbBubbleH}`}
                            />
                          </>
                        )}
                      </>
                    )}
                  </g>
                </g>

                <circle
                  cx="50"
                  cy="50"
                  r="49.5"
                  fill="none"
                  stroke="rgba(255, 255, 255, 0.08)"
                  strokeWidth="1"
                />

                {pressureTier >= 1 && (
                  <g className={styles.contextOrbCrack} aria-hidden="true">
                    <path
                      d="M 91 79.4 L 82.2 73.2 L 75.8 75.6 L 69.2 70.6 L 75.6 74.4 L 82 72.1 L 90.2 78.2 Z"
                      fill="rgba(255, 255, 255, 0.78)"
                    />
                    <path
                      d="M 82 72.6 L 84.4 64.2 M 75.7 75 L 72.8 80.5"
                      fill="none"
                      stroke="rgba(255, 255, 255, 0.36)"
                      strokeWidth="0.55"
                      strokeLinejoin="miter"
                    />

                    {pressureTier >= 2 && (
                      <>
                        <path
                          d="M 69.2 70.6 L 62.5 72.2 M 82.2 73.2 L 78.6 66.8"
                          fill="none"
                          stroke="rgba(255, 255, 255, 0.3)"
                          strokeWidth="0.45"
                          strokeLinejoin="miter"
                        />
                        <path
                          d="M 9 79.4 L 17.8 73.2 L 24.2 75.6 L 30.8 70.6 L 24.4 74.4 L 18 72.1 L 9.8 78.2 Z"
                          fill="rgba(255, 255, 255, 0.72)"
                        />
                        <path
                          d="M 18 72.6 L 15.6 64.2 M 24.3 75 L 27.2 80.2"
                          fill="none"
                          stroke="rgba(255, 255, 255, 0.34)"
                          strokeWidth="0.5"
                          strokeLinejoin="miter"
                        />
                      </>
                    )}

                    {pressureTier >= 3 && (
                      <>
                        <path
                          d="M 62.2 98.4 L 58.6 88.4 L 62.6 82.4 L 56.4 76.2 L 61.4 82.3 L 57.5 88.2 L 60.8 98.2 Z"
                          fill="rgba(255, 255, 255, 0.76)"
                        />
                        <path
                          d="M 58 88.2 L 50.4 85.2 M 62 82.4 L 67.2 79.2"
                          fill="none"
                          stroke="rgba(255, 255, 255, 0.36)"
                          strokeWidth="0.5"
                          strokeLinejoin="miter"
                        />
                        <path
                          d="M 86.8 20.6 L 78.8 25.4 L 74.2 22.8 L 78.9 24.6 L 86.2 19.9 Z"
                          fill="rgba(255, 255, 255, 0.45)"
                        />
                      </>
                    )}
                  </g>
                )}
              </svg>

              <div
                className={`${styles.contextOrbReadout} ${
                  orbState.isCenterFilled ? styles.contextOrbReadoutFilled : ''
                }`}
              >
                <span className={`${styles.contextOrbValue} ${styles.tabular}`}>
                  {orbState.centerValue}
                </span>
              </div>
            </div>

            {visibleCompactionOrbs > 0 && (
              <div
                className={styles.contextCompactionRow}
                title={compactionTitle}
                aria-label={`Compacted ${compactionCount} times`}
              >
                {Array.from({ length: visibleCompactionOrbs }, (_, idx) => {
                  const ev = compactions[idx]
                  const evTitle = ev
                    ? `Compaction #${idx + 1} (turn ${ev.turn}): ${formatCompactNumber(ev.fromTokens)} → ${formatCompactNumber(ev.toTokens)}`
                    : compactionTitle
                  return (
                    <span
                      key={idx}
                      className={styles.contextMiniFullOrb}
                      title={evTitle}
                    />
                  )
                })}
                {extraCompactions > 0 && (
                  <span className={`${styles.contextCompactionMore} ${styles.tabular}`}>
                    +{extraCompactions}
                  </span>
                )}
              </div>
            )}
            </div>

            <div className={styles.contextLedgerWrap}>
              <div className={styles.contextLedgerHeader}>
                <div className={styles.contextTitleGroup}>
                  <span className={styles.contextTitle}>Context window</span>
                  {wasCompacted && (
                    <span
                      className={styles.contextCompactedBadge}
                      title={compactionTitle}
                    >
                      Compacted ×{compactionCount}
                    </span>
                  )}
                </div>
                {(contextWindow!.modelLabel || contextWindow!.model) && (
                  <span
                    className={styles.contextModelPill}
                    title={contextWindow!.model || contextWindow!.modelLabel}
                  >
                    {contextWindow!.modelLabel || contextWindow!.model}
                  </span>
                )}
              </div>

              <div className={styles.contextLedger}>
                <div className={styles.contextLedgerRow}>
                  <span className={styles.contextLedgerKey}>Used</span>
                  <span className={`${styles.contextLedgerVal} ${styles.tabular}`}>
                    <strong className={styles.contextLedgerStrong}>
                      {formatCompactNumber(contextWindow!.contextTokens)}
                    </strong>
                    {contextWindow!.contextLimit !== null && contextWindow!.contextLimit > 0 && (
                      <span
                        className={styles.contextLedgerSub}
                        title={
                          contextWindow!.limitEstimated
                            ? 'Estimated model context window'
                            : 'Model context window'
                        }
                      >
                        {' '}
                        / {formatCompactNumber(contextWindow!.contextLimit)}
                      </span>
                    )}
                  </span>
                </div>

                <div className={styles.contextLedgerRow}>
                  <span className={styles.contextLedgerKey}>Cache hit</span>
                  <span className={`${styles.contextLedgerVal} ${styles.tabular}`}>
                    <strong
                      className={`${styles.contextLedgerStrong} ${getCacheHitClass(
                        contextWindow!.cacheHitPct,
                      )}`}
                    >
                      {Math.round(contextWindow!.cacheHitPct)}%
                    </strong>
                    <span className={styles.contextLedgerSub}>
                      {' '}
                      · {formatCompactNumber(contextWindow!.cacheReadTokens)}
                    </span>
                  </span>
                </div>

                <div
                  className={styles.contextLedgerRow}
                  title="Total AI responses and generated output/thinking tokens in this chat"
                >
                  <span className={styles.contextLedgerKey}>AI replies</span>
                  <span className={`${styles.contextLedgerVal} ${styles.tabular}`}>
                    {contextWindow!.turnCount.toLocaleString()} turn
                    {contextWindow!.turnCount === 1 ? '' : 's'} ·{' '}
                    {formatCompactNumber(contextWindow!.totalOutputTokens)} out
                  </span>
                </div>

                {contextWindow!.cost && (
                  <div
                    className={styles.contextLedgerRow}
                    title={`${contextWindow!.cost.modelRateLabel} ($${contextWindow!.cost.inputPerMillion}/1M in, $${contextWindow!.cost.cacheReadPerMillion}/1M cached, $${contextWindow!.cost.outputPerMillion}/1M out) — Input ${formatUsd(contextWindow!.cost.inputUsd + contextWindow!.cost.cacheWriteUsd)}, Cached ${formatUsd(contextWindow!.cost.cacheReadUsd)}, Output ${formatUsd(contextWindow!.cost.outputUsd)}${contextWindow!.cost.cacheSavingsUsd >= 0.005 ? ` · Prompt cache discount: ${formatUsd(contextWindow!.cost.cacheSavingsUsd)}` : ''}${activePlan && contextWindow!.cost.totalUsd > 0 ? ` · ${(Math.round((contextWindow!.cost.totalUsd / activePlan.monthlyUsd) * 1000) / 10).toFixed(1)}% of ${activePlan.label}` : ''}`}
                  >
                    <span className={styles.contextLedgerKey}>API cost</span>
                    <span className={`${styles.contextLedgerVal} ${styles.tabular}`}>
                      <strong className={styles.contextLedgerStrong}>
                        {formatUsd(contextWindow!.cost.totalUsd)}
                      </strong>
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {breakdown && (
            <div className={styles.storageBreakdownBox}>
              <div className={styles.storageBreakdownTop}>
                <span
                  className={`${styles.contextDeltaBadge} ${styles.tabular} ${
                    deltaInfo.tone === 'ok'
                      ? styles.contextDeltaOk
                      : deltaInfo.tone === 'warn'
                        ? styles.contextDeltaWarn
                        : styles.contextDeltaNeutral
                  }`}
                >
                  {deltaInfo.text}
                </span>
                <span className={`${styles.storagePeakMeta} ${styles.tabular}`}>
                  Peak {formatCompactNumber(contextWindow!.peakContextTokens)}
                </span>
              </div>

              <div
                className={styles.storageBarTrack}
                role="progressbar"
                aria-valuenow={Math.round(orbState.fillPct)}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={`Context usage ${orbState.centerValue}`}
              >
                {breakdown.instPct > 0 && (
                  <div
                    className={styles.storageSegInst}
                    style={{ width: `${breakdown.instPct}%` }}
                    title={`Instructions & tools: ${breakdown.inst.toLocaleString()} tok`}
                  />
                )}
                {breakdown.chatPct > 0 && (
                  <div
                    className={styles.storageSegChat}
                    style={{ width: `${breakdown.chatPct}%` }}
                    title={`Chat history & tool outputs: ${breakdown.chat.toLocaleString()} tok`}
                  />
                )}
                {breakdown.hasLimit && (
                  <div
                    className={`${styles.contextThresholdTick} ${styles.contextThresholdErr}`}
                    style={{ left: `${COMPACT_THRESHOLD_PCT}%` }}
                    title={`${COMPACT_THRESHOLD_PCT}% auto-compaction zone`}
                    aria-hidden="true"
                  />
                )}
              </div>

              <div className={`${styles.storageLegendRow} ${styles.tabular}`}>
                {breakdown.inst > 0 && (
                  <span className={styles.storageLegendItem}>
                    <span className={`${styles.storageDot} ${styles.storageDotInst}`} />
                    <span>Instructions</span>
                    <strong>{formatCompactNumber(breakdown.inst)}</strong>
                  </span>
                )}
                <span className={styles.storageLegendItem}>
                  <span className={`${styles.storageDot} ${styles.storageDotChat}`} />
                  <span>Chat</span>
                  <strong>{formatCompactNumber(breakdown.chat)}</strong>
                </span>
                {breakdown.free !== null && (
                  <span className={styles.storageLegendItem}>
                    <span className={`${styles.storageDot} ${styles.storageDotFree}`} />
                    <span>Free</span>
                    <strong>{formatCompactNumber(breakdown.free)}</strong>
                  </span>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  )
}
