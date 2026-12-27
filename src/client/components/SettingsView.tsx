import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  GOOGLE_AI_PLANS,
  MODEL_PRICING_PRESETS,
  resolveModelPricing,
} from '../../shared/pricing.ts'
import {
  DEFAULT_TURN_STATS_BAR_CONFIG,
  type ActivityItem,
  type ConversationContextUsage,
  type CostPricingOverrides,
  type GoogleAiPlanId,
  type ModelPricingOverride,
  type ShellId,
  type ShellInfo,
  type TerminalConfig,
  type TurnStatsBarConfig,
  type TurnStatsBarFigure,
  type TurnStatsBarStyle,
  type UpdateCheckSnapshot,
} from '../../shared/types.ts'
import styles from '../terminal.module.css'
import { formatBytes, formatCompactNumber, formatDuration, formatUsd } from '../utils/format.ts'
import { computeChatSavedTokens, formatWorkedDuration } from './TurnUsageCard.tsx'

export interface SettingsViewProps {
  visible: boolean
  config: TerminalConfig
  contextWindow?: ConversationContextUsage | null
  activities?: ActivityItem[]
  shells: ShellInfo[]
  platform: string
  daemonVersion: string
  workerAvailable: boolean
  workerPath?: string
  dedupEntryCount: number
  updateInfo?: UpdateCheckSnapshot | null
  checkingUpdates?: boolean
  installingUpdate?: boolean
  onCheckForUpdates?: () => Promise<void>
  onInstallUpdate?: () => Promise<void>
  onPatchConfig: (patch: Partial<TerminalConfig>) => Promise<TerminalConfig>
  onResetConfig: () => Promise<TerminalConfig>
  onRefreshShells: () => Promise<void>
}

type SettingsSectionId = 'general' | 'appearance' | 'safety' | 'runtime' | 'about'

const CONFIG_KEYS: (keyof TerminalConfig)[] = [
  'defaultShell',
  'defaultTimeoutMs',
  'maxTimeoutMs',
  'maxInlineBytes',
  'maxSpillBytes',
  'autoPromoteOnTimeout',
  'enableReadDedup',
  'enableJsonDigest',
  'enableCredentialFence',
  'enableDownloadGuard',
  'downloadGuardTemplate',
  'spillRetentionDays',
  'spillMaxTotalMb',
  'sessionRetentionDays',
  'sessionMaxCount',
  'googleAiPlan',
  'checkForUpdates',
]

const TURN_STATS_BAR_STYLE_OPTIONS: Array<{
  id: TurnStatsBarStyle
  label: string
}> = [
  { id: 'unified-dock', label: 'Unified dock' },
  { id: 'soft-surface', label: 'Soft surface' },
  { id: 'segmented-chips', label: 'Segmented chips' },
  { id: 'plain-footer', label: 'Plain footer' },
]

const TURN_STATS_BAR_FIGURE_OPTIONS: Array<{
  id: TurnStatsBarFigure
  label: string
  sample: string
}> = [
  { id: 'cost', label: 'Turn cost', sample: '$0.13' },
  { id: 'totalTokens', label: 'Total tokens', sample: '480.5K tok' },
  { id: 'outputTokens', label: 'Output tokens', sample: '2.49K out' },
  { id: 'tokensSaved', label: 'Tokens saved', sample: '~18.4K saved' },
  { id: 'cacheHit', label: 'Cache-hit rate', sample: '98.1%' },
  { id: 'worked', label: 'Worked time', sample: '26s' },
  { id: 'contextPct', label: 'Context window', sample: '19.2% ctx' },
  { id: 'steps', label: 'Model steps', sample: '3 steps' },
]

const SECTION_META: Record<SettingsSectionId, { title: string; subtitle: string }> = {
  general: {
    title: 'General',
    subtitle: 'Configure shell defaults, token optimization behavior, and API cost estimation.',
  },
  appearance: {
    title: 'Appearance',
    subtitle: 'Customize how per-turn usage metrics appear below each AI reply.',
  },
  safety: {
    title: 'Safety',
    subtitle: 'Control secret protection and download interception guards.',
  },
  runtime: {
    title: 'Runtime',
    subtitle: 'Tune execution limits, storage retention, and inspect host diagnostics.',
  },
  about: {
    title: 'About',
    subtitle: 'View plugin version, check for updates, or restore default settings.',
  },
}

function SectionIcon({ id }: { id: SettingsSectionId }) {
  const common = {
    width: 15,
    height: 15,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true as const,
  }
  if (id === 'general') {
    return (
      <svg {...common}>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
      </svg>
    )
  }
  if (id === 'appearance') {
    return (
      <svg {...common}>
        <circle cx="13.5" cy="6.5" r=".5" fill="currentColor" />
        <circle cx="17.5" cy="10.5" r=".5" fill="currentColor" />
        <circle cx="8.5" cy="7.5" r=".5" fill="currentColor" />
        <circle cx="6.5" cy="12.5" r=".5" fill="currentColor" />
        <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.93 0 1.5-.67 1.5-1.5 0-.39-.15-.74-.39-1.01-.23-.26-.38-.61-.38-.99 0-.83.67-1.5 1.5-1.5H16c3.31 0 6-2.69 6-6 0-4.96-4.49-9-10-9z" />
      </svg>
    )
  }
  if (id === 'safety') {
    return (
      <svg {...common}>
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      </svg>
    )
  }
  if (id === 'runtime') {
    return (
      <svg {...common}>
        <rect x="4" y="4" width="16" height="16" rx="2" />
        <rect x="9" y="9" width="6" height="6" />
        <path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3" />
      </svg>
    )
  }
  return (
    <svg {...common}>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 16v-4M12 8h.01" />
    </svg>
  )
}

function normalizeBarDraft(bar?: TurnStatsBarConfig | null): TurnStatsBarConfig {
  if (!bar) {
    return {
      ...DEFAULT_TURN_STATS_BAR_CONFIG,
      figures: [...DEFAULT_TURN_STATS_BAR_CONFIG.figures],
      clickToOpen: Boolean(DEFAULT_TURN_STATS_BAR_CONFIG.clickToOpen),
    }
  }
  return {
    enabled: bar.enabled,
    style: bar.style,
    figures: bar.figures.length > 0 ? [...bar.figures] : [...DEFAULT_TURN_STATS_BAR_CONFIG.figures],
    clickToOpen: Boolean(bar.clickToOpen),
  }
}

function overridesEqual(
  a?: CostPricingOverrides | null,
  b?: CostPricingOverrides | null,
): boolean {
  const recA = a ?? {}
  const recB = b ?? {}
  const keysA = Object.keys(recA)
  const keysB = Object.keys(recB)
  if (keysA.length !== keysB.length) return false
  for (const k of keysA) {
    const va = recA[k]
    const vb = recB[k]
    if (!va || !vb) return false
    if (
      va.inputPerMillion !== vb.inputPerMillion ||
      va.cacheReadPerMillion !== vb.cacheReadPerMillion ||
      va.outputPerMillion !== vb.outputPerMillion
    ) {
      return false
    }
  }
  return true
}

function turnStatsBarEqual(
  a?: TurnStatsBarConfig | null,
  b?: TurnStatsBarConfig | null,
): boolean {
  const na = normalizeBarDraft(a)
  const nb = normalizeBarDraft(b)
  if (
    na.enabled !== nb.enabled ||
    na.style !== nb.style ||
    Boolean(na.clickToOpen) !== Boolean(nb.clickToOpen)
  ) {
    return false
  }
  if (na.figures.length !== nb.figures.length) return false
  for (let i = 0; i < na.figures.length; i++) {
    if (na.figures[i] !== nb.figures[i]) return false
  }
  return true
}

function diffConfig(base: TerminalConfig, next: TerminalConfig): Partial<TerminalConfig> {
  const patch: Partial<TerminalConfig> = {}
  for (const key of CONFIG_KEYS) {
    if (base[key] !== next[key]) {
      ;(patch as Record<string, unknown>)[key] = next[key]
    }
  }
  if (!overridesEqual(base.costPricingOverrides, next.costPricingOverrides)) {
    patch.costPricingOverrides = next.costPricingOverrides ?? {}
  }
  if (!turnStatsBarEqual(base.turnStatsBar, next.turnStatsBar)) {
    patch.turnStatsBar = normalizeBarDraft(next.turnStatsBar)
  }
  return patch
}

function configsEqual(a: TerminalConfig, b: TerminalConfig): boolean {
  return Object.keys(diffConfig(a, b)).length === 0
}

function validateNumericBounds(cfg: TerminalConfig): string | null {
  if (cfg.defaultTimeoutMs < 1000 || cfg.defaultTimeoutMs > 165_000) {
    return 'Default timeout must be 1,000–165,000 ms.'
  }
  if (cfg.maxTimeoutMs < 5000 || cfg.maxTimeoutMs > 165_000) {
    return 'Max foreground timeout must be 5,000–165,000 ms.'
  }
  if (cfg.defaultTimeoutMs > cfg.maxTimeoutMs) {
    return 'Default timeout cannot exceed max foreground timeout.'
  }
  if (cfg.maxInlineBytes < 1024 || cfg.maxInlineBytes > 8800) {
    return 'Max inline bytes must be 1,024–8,800.'
  }
  if (cfg.spillRetentionDays < 1 || cfg.spillRetentionDays > 90) {
    return 'Spill retention must be 1–90 days.'
  }
  if (cfg.spillMaxTotalMb < 16 || cfg.spillMaxTotalMb > 4096) {
    return 'Spill budget must be 16–4,096 MB.'
  }
  if (cfg.sessionRetentionDays < 1 || cfg.sessionRetentionDays > 90) {
    return 'Session retention must be 1–90 days.'
  }
  if (cfg.sessionMaxCount < 5 || cfg.sessionMaxCount > 200) {
    return 'Max stored sessions must be 5–200.'
  }
  return null
}

const SIDEBAR_GROUPS: Array<{
  heading: string
  items: Array<{ id: SettingsSectionId; label: string }>
}> = [
  {
    heading: 'PREFERENCES',
    items: [
      { id: 'general', label: 'General' },
      { id: 'appearance', label: 'Appearance' },
      { id: 'safety', label: 'Safety' },
    ],
  },
  {
    heading: 'SYSTEM',
    items: [
      { id: 'runtime', label: 'Runtime' },
      { id: 'about', label: 'About' },
    ],
  },
]

export const SettingsView: React.FC<SettingsViewProps> = ({
  visible,
  config,
  contextWindow,
  activities,
  shells,
  platform,
  daemonVersion,
  workerAvailable,
  workerPath,
  dedupEntryCount,
  updateInfo,
  checkingUpdates = false,
  installingUpdate = false,
  onCheckForUpdates,
  onInstallUpdate,
  onPatchConfig,
  onResetConfig,
  onRefreshShells,
}) => {
  const [activeSection, setActiveSection] = useState<SettingsSectionId>('general')
  const [draft, setDraft] = useState<TerminalConfig>(config)
  const [restoringDefaults, setRestoringDefaults] = useState(false)
  const [confirmDefaults, setConfirmDefaults] = useState(false)
  const [refreshingShells, setRefreshingShells] = useState(false)
  const [status, setStatus] = useState<{ text: string; kind: 'ok' | 'err' | 'neutral' } | null>(
    null,
  )

  const lastLoadedRef = useRef<TerminalConfig>(config)
  const draftRef = useRef<TerminalConfig>(draft)
  draftRef.current = draft

  const debounceTimerRef = useRef<number | null>(null)
  const statusTimerRef = useRef<number | null>(null)

  const showTransientStatus = useCallback(
    (text: string, kind: 'ok' | 'err' | 'neutral', persist = false) => {
      if (statusTimerRef.current !== null) {
        window.clearTimeout(statusTimerRef.current)
        statusTimerRef.current = null
      }
      setStatus({ text, kind })
      if (!persist) {
        statusTimerRef.current = window.setTimeout(() => {
          setStatus(null)
          statusTimerRef.current = null
        }, 1600)
      }
    },
    [],
  )

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) window.clearTimeout(debounceTimerRef.current)
      if (statusTimerRef.current !== null) window.clearTimeout(statusTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (configsEqual(lastLoadedRef.current, config)) return
    lastLoadedRef.current = config
    if (debounceTimerRef.current === null) {
      setDraft(config)
    }
  }, [config])

  const persistCandidate = useCallback(
    async (candidate: TerminalConfig) => {
      const validationErr = validateNumericBounds(candidate)
      if (validationErr) {
        showTransientStatus(validationErr, 'err', true)
        return
      }
      const patch = diffConfig(lastLoadedRef.current, candidate)
      if (Object.keys(patch).length === 0) return

      try {
        const saved = await onPatchConfig(patch)
        lastLoadedRef.current = saved
        setDraft((prev) => (configsEqual(prev, candidate) ? saved : prev))
        showTransientStatus('Saved', 'ok')
      } catch (err) {
        showTransientStatus(
          err instanceof Error ? err.message : 'Failed to save.',
          'err',
          true,
        )
      }
    },
    [onPatchConfig, showTransientStatus],
  )

  const commitImmediate = useCallback(
    (updater: (prev: TerminalConfig) => TerminalConfig) => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current)
        debounceTimerRef.current = null
      }
      const next = updater(draftRef.current)
      draftRef.current = next
      setDraft(next)
      setConfirmDefaults(false)
      void persistCandidate(next)
    },
    [persistCandidate],
  )

  const commitDebounced = useCallback(
    (updater: (prev: TerminalConfig) => TerminalConfig) => {
      const next = updater(draftRef.current)
      draftRef.current = next
      setDraft(next)
      setConfirmDefaults(false)
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current)
      }
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null
        void persistCandidate(draftRef.current)
      }, 450)
    },
    [persistCandidate],
  )

  const updateNum = (field: keyof TerminalConfig, raw: string) => {
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) return
    commitDebounced((prev) => ({ ...prev, [field]: Math.trunc(parsed) }))
  }

  const updateCostRate = (
    presetKey: string,
    probeModel: string,
    field: keyof ModelPricingOverride,
    raw: string,
  ) => {
    const parsed = Number(raw)
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1000) return
    const builtin = resolveModelPricing(probeModel)
    commitDebounced((prev) => {
      const currentOverrides = prev.costPricingOverrides ?? {}
      const existing = currentOverrides[presetKey] ?? {
        inputPerMillion: builtin.inputPerMillion,
        cacheReadPerMillion: builtin.cacheReadPerMillion,
        outputPerMillion: builtin.outputPerMillion,
      }
      const nextEntry: ModelPricingOverride = {
        ...existing,
        [field]: Math.round(parsed * 1000) / 1000,
      }
      const nextOverrides: CostPricingOverrides = { ...currentOverrides }
      const matchesDefault =
        Math.abs(nextEntry.inputPerMillion - builtin.inputPerMillion) < 1e-6 &&
        Math.abs(nextEntry.cacheReadPerMillion - builtin.cacheReadPerMillion) < 1e-6 &&
        Math.abs(nextEntry.outputPerMillion - builtin.outputPerMillion) < 1e-6
      if (matchesDefault) {
        delete nextOverrides[presetKey]
      } else {
        nextOverrides[presetKey] = nextEntry
      }
      return { ...prev, costPricingOverrides: nextOverrides }
    })
  }

  const handleResetCostRates = () => {
    commitImmediate((prev) => ({ ...prev, costPricingOverrides: {} }))
  }

  const handleRestoreDefaults = async () => {
    if (!confirmDefaults) {
      setConfirmDefaults(true)
      return
    }
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    setConfirmDefaults(false)
    setRestoringDefaults(true)
    try {
      const reset = await onResetConfig()
      lastLoadedRef.current = reset
      draftRef.current = reset
      setDraft(reset)
      showTransientStatus('Defaults restored', 'ok')
    } catch (err) {
      showTransientStatus(
        err instanceof Error ? err.message : 'Failed to restore defaults.',
        'err',
        true,
      )
    } finally {
      setRestoringDefaults(false)
    }
  }

  const handleRefreshShells = async () => {
    setRefreshingShells(true)
    try {
      await onRefreshShells()
    } finally {
      setRefreshingShells(false)
    }
  }

  const customCostCount = Object.keys(draft.costPricingOverrides ?? {}).length
  const shellOptions: { value: ShellId; label: string }[] = [
    { value: 'auto', label: 'Auto-detect' },
    ...shells.map((sh) => ({
      value: sh.id as ShellId,
      label: `${sh.label}${sh.available ? '' : ' (not found)'}`,
    })),
  ]

  const bar = normalizeBarDraft(draft.turnStatsBar)
  const activeFigureSet = new Set<TurnStatsBarFigure>(bar.figures)
  const latestChatTurn =
    contextWindow?.available && contextWindow.chatTurns && contextWindow.chatTurns.length > 0
      ? contextWindow.chatTurns[contextWindow.chatTurns.length - 1]
      : null
  const liveSavedTokens = latestChatTurn ? computeChatSavedTokens(latestChatTurn, activities) : 0
  const liveWorked =
    latestChatTurn && latestChatTurn.startedAt > 0 && latestChatTurn.endedAt > latestChatTurn.startedAt
      ? formatWorkedDuration(latestChatTurn.endedAt - latestChatTurn.startedAt)
      : ''
  const liveCachePct = latestChatTurn ? latestChatTurn.cacheHitPct : 98.1
  const previewCacheColor =
    liveCachePct < 20
      ? '#ef4444'
      : liveCachePct < 50
        ? '#f27327'
        : liveCachePct < 80
          ? '#f59e0b'
          : '#22c55e'
  const formatPreviewPct = (pct: number): string => {
    const rounded = Math.round(pct * 10) / 10
    return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`
  }
  const clickToOpen = Boolean(bar.clickToOpen)
  const liveValues: Record<TurnStatsBarFigure, string> = {
    cost: latestChatTurn ? formatUsd(latestChatTurn.totalUsd) : '$0.13',
    totalTokens: `${latestChatTurn ? formatCompactNumber(latestChatTurn.totalTokens) : '480.5K'} tok`,
    outputTokens: `${latestChatTurn ? formatCompactNumber(latestChatTurn.outputTokens) : '2.49K'} out`,
    tokensSaved:
      liveSavedTokens > 0 ? `~${formatCompactNumber(liveSavedTokens)} saved` : '~18.4K saved',
    cacheHit: formatPreviewPct(liveCachePct),
    worked: liveWorked || '26s',
    contextPct:
      contextWindow?.usagePct !== null &&
      contextWindow?.usagePct !== undefined &&
      Number.isFinite(contextWindow.usagePct)
        ? `${formatPreviewPct(contextWindow.usagePct)} ctx`
        : '19.2% ctx',
    steps: latestChatTurn
      ? latestChatTurn.stepCount === 1
        ? '1 step'
        : `${latestChatTurn.stepCount} steps`
      : '3 steps',
  }
  const activeSamples = TURN_STATS_BAR_FIGURE_OPTIONS.filter((f) => activeFigureSet.has(f.id)).map(
    (f) => ({ id: f.id, text: liveValues[f.id] }),
  )
  const sectionMeta = SECTION_META[activeSection]

  return (
    <section
      className={`${styles.settingsShell} ${!visible ? styles.hiddenPane : ''}`}
      aria-label="Settings and diagnostics"
    >
      <div className={styles.settingsLayout}>
        <nav className={styles.settingsSidebar} aria-label="Settings sections">
          {SIDEBAR_GROUPS.map((group, gIdx) => (
            <div
              key={group.heading}
              className={`${styles.settingsNavGroup} ${gIdx > 0 ? styles.settingsNavGroupDivided : ''}`}
            >
              <div className={styles.settingsNavHeading}>{group.heading}</div>
              {group.items.map((item) => {
                const active = activeSection === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    title={item.label}
                    aria-current={active ? 'page' : undefined}
                    className={`${styles.settingsNavItem} ${active ? styles.settingsNavItemActive : ''}`}
                    onClick={() => {
                      setActiveSection(item.id)
                      setConfirmDefaults(false)
                    }}
                  >
                    <span className={styles.settingsNavIcon}>
                      <SectionIcon id={item.id} />
                    </span>
                    <span className={styles.settingsNavLabel}>{item.label}</span>
                  </button>
                )
              })}
            </div>
          ))}
        </nav>

        <div className={styles.settingsContent}>
          <div className={styles.settingsContentInner}>
            <header className={styles.settingsPageHeader}>
              <div className={styles.settingsPageTitleRow}>
                <h2 className={styles.settingsPageTitle}>{sectionMeta.title}</h2>
                {status && (
                  <span
                    className={`${styles.settingsAutoStatus} ${
                      status.kind === 'ok'
                        ? styles.statusTextOk
                        : status.kind === 'err'
                          ? styles.statusTextErr
                          : ''
                    }`}
                    role="status"
                  >
                    {status.text}
                  </span>
                )}
              </div>
              <p className={styles.settingsPageSubtitle}>{sectionMeta.subtitle}</p>
            </header>

            {activeSection === 'general' && (
              <>
                <div className={styles.settingsGroup}>
                  <div className={styles.settingsGroupHeading}>Workspace &amp; execution</div>
                  <div className={styles.settingsGroupCard}>
                    <div className={styles.settingRow}>
                      <div className={styles.settingRowText}>
                        <span className={styles.settingRowTitle}>Default shell</span>
                        <span className={styles.settingRowSub}>
                          Shell used when exec does not specify one.
                        </span>
                      </div>
                      <select
                        className={`${styles.selectInput} ${styles.settingSelect}`}
                        value={draft.defaultShell}
                        aria-label="Default shell"
                        onChange={(e) =>
                          commitImmediate((prev) => ({
                            ...prev,
                            defaultShell: e.target.value as ShellId,
                          }))
                        }
                      >
                        {shellOptions.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className={styles.settingRow}>
                      <div className={styles.settingRowText}>
                        <span className={styles.settingRowTitle}>Google AI plan</span>
                        <span className={styles.settingRowSub}>
                          Compare estimated API dollar value against your monthly subscription.
                        </span>
                      </div>
                      <select
                        className={`${styles.selectInput} ${styles.settingSelect}`}
                        value={draft.googleAiPlan ?? 'pro'}
                        aria-label="Google AI plan"
                        onChange={(e) =>
                          commitImmediate((prev) => ({
                            ...prev,
                            googleAiPlan: e.target.value as GoogleAiPlanId,
                          }))
                        }
                      >
                        {GOOGLE_AI_PLANS.map((plan) => (
                          <option key={plan.id} value={plan.id}>
                            {plan.label}
                          </option>
                        ))}
                        <option value="none">Hide plan comparison</option>
                      </select>
                    </div>

                    <label className={styles.settingRow}>
                      <div className={styles.settingRowText}>
                        <span className={styles.settingRowTitle}>Skip duplicate file reads</span>
                        <span className={styles.settingRowSub}>
                          Skip re-sending unchanged file ranges already read in this chat.
                        </span>
                      </div>
                      <input
                        type="checkbox"
                        role="switch"
                        className={styles.toggleSwitch}
                        checked={draft.enableReadDedup}
                        onChange={(e) =>
                          commitImmediate((prev) => ({
                            ...prev,
                            enableReadDedup: e.target.checked,
                          }))
                        }
                      />
                    </label>

                    <label className={styles.settingRow}>
                      <div className={styles.settingRowText}>
                        <span className={styles.settingRowTitle}>Auto-promote on timeout</span>
                        <span className={styles.settingRowSub}>
                          Move long-running commands into background jobs instead of killing them.
                        </span>
                      </div>
                      <input
                        type="checkbox"
                        role="switch"
                        className={styles.toggleSwitch}
                        checked={draft.autoPromoteOnTimeout}
                        onChange={(e) =>
                          commitImmediate((prev) => ({
                            ...prev,
                            autoPromoteOnTimeout: e.target.checked,
                          }))
                        }
                      />
                    </label>

                    <label className={styles.settingRow}>
                      <div className={styles.settingRowText}>
                        <span className={styles.settingRowTitle}>Smart output summary</span>
                        <span className={styles.settingRowSub}>
                          Summarize large JSON tool outputs into compact structure previews.
                        </span>
                      </div>
                      <input
                        type="checkbox"
                        role="switch"
                        className={styles.toggleSwitch}
                        checked={draft.enableJsonDigest}
                        onChange={(e) =>
                          commitImmediate((prev) => ({
                            ...prev,
                            enableJsonDigest: e.target.checked,
                          }))
                        }
                      />
                    </label>
                  </div>
                </div>

                <div className={styles.settingsGroup}>
                  <div className={styles.settingsGroupHeading}>Cost estimation</div>
                  <div className={styles.settingsGroupCard}>
                    <details className={styles.advancedDetails}>
                      <summary className={styles.advancedSummary}>
                        <span className={styles.advancedTitle}>Custom model rates</span>
                        <span className={styles.advancedHint}>
                          {customCostCount > 0 ? `Custom (${customCostCount})` : 'Official defaults'}
                        </span>
                      </summary>
                      <div className={styles.advancedBody}>
                        <div className={styles.costAdvancedTop}>
                          <p className={styles.advancedNote}>
                            Override API token rates (USD per 1M tokens) if providers update
                            pricing. Unchanged rows stay on built-in defaults.
                          </p>
                          {customCostCount > 0 && (
                            <button
                              type="button"
                              className={`${styles.btn} ${styles.btnSm}`}
                              onClick={handleResetCostRates}
                            >
                              Reset rates
                            </button>
                          )}
                        </div>

                        <div className={styles.costTable}>
                          <div className={styles.costHeaderRow}>
                            <span>Model</span>
                            <span>In</span>
                            <span>Cache</span>
                            <span>Out</span>
                          </div>
                          {MODEL_PRICING_PRESETS.map((preset) => {
                            const builtin = resolveModelPricing(preset.probeModel)
                            const override = draft.costPricingOverrides?.[preset.key]
                            const rate = override ?? builtin
                            return (
                              <div key={preset.key} className={styles.costRow}>
                                <span
                                  className={`${styles.costModelLabel} ${override ? styles.costModelCustom : ''}`}
                                  title={`${preset.label} (default $${builtin.inputPerMillion} / $${builtin.cacheReadPerMillion} / $${builtin.outputPerMillion})`}
                                >
                                  {preset.label}
                                </span>
                                <input
                                  type="number"
                                  min={0}
                                  max={1000}
                                  step={0.01}
                                  aria-label={`${preset.label} input rate`}
                                  className={`${styles.textInput} ${styles.costInput} ${styles.tabular}`}
                                  value={rate.inputPerMillion}
                                  onChange={(e) =>
                                    updateCostRate(
                                      preset.key,
                                      preset.probeModel,
                                      'inputPerMillion',
                                      e.target.value,
                                    )
                                  }
                                />
                                <input
                                  type="number"
                                  min={0}
                                  max={1000}
                                  step={0.005}
                                  aria-label={`${preset.label} cache read rate`}
                                  className={`${styles.textInput} ${styles.costInput} ${styles.tabular}`}
                                  value={rate.cacheReadPerMillion}
                                  onChange={(e) =>
                                    updateCostRate(
                                      preset.key,
                                      preset.probeModel,
                                      'cacheReadPerMillion',
                                      e.target.value,
                                    )
                                  }
                                />
                                <input
                                  type="number"
                                  min={0}
                                  max={1000}
                                  step={0.1}
                                  aria-label={`${preset.label} output rate`}
                                  className={`${styles.textInput} ${styles.costInput} ${styles.tabular}`}
                                  value={rate.outputPerMillion}
                                  onChange={(e) =>
                                    updateCostRate(
                                      preset.key,
                                      preset.probeModel,
                                      'outputPerMillion',
                                      e.target.value,
                                    )
                                  }
                                />
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    </details>
                  </div>
                </div>
              </>
            )}

            {activeSection === 'appearance' && (
              <>
                <div className={styles.settingsGroup}>
                  <div className={styles.settingsGroupHeading}>Turn statistics bar</div>
                  <div className={styles.settingsGroupCard}>
                    <label className={styles.settingRow}>
                      <div className={styles.settingRowText}>
                        <span className={styles.settingRowTitle}>Show turn statistics bar</span>
                        <span className={styles.settingRowSub}>
                          Display per-turn usage metrics below each AI reply without consuming model
                          context.
                        </span>
                      </div>
                      <input
                        type="checkbox"
                        role="switch"
                        aria-label="Enable turn statistics bar"
                        className={styles.toggleSwitch}
                        checked={bar.enabled}
                        onChange={(e) =>
                          commitImmediate((prev) => ({
                            ...prev,
                            turnStatsBar: { ...normalizeBarDraft(prev.turnStatsBar), enabled: e.target.checked },
                          }))
                        }
                      />
                    </label>

                    <label className={styles.settingRow}>
                      <div className={styles.settingRowText}>
                        <span className={styles.settingRowTitle}>Click bar to open Pulse</span>
                        <span className={styles.settingRowSub}>
                          Link the bar to toggle the Pulse side panel (Antigravity shows the Pulse
                          icon when enabled).
                        </span>
                      </div>
                      <input
                        type="checkbox"
                        role="switch"
                        aria-label="Click bar to open Pulse"
                        className={styles.toggleSwitch}
                        disabled={!bar.enabled}
                        checked={clickToOpen}
                        onChange={(e) =>
                          commitImmediate((prev) => ({
                            ...prev,
                            turnStatsBar: {
                              ...normalizeBarDraft(prev.turnStatsBar),
                              clickToOpen: e.target.checked,
                            },
                          }))
                        }
                      />
                    </label>
                  </div>
                </div>

                <div
                  className={`${styles.settingsGroup} ${!bar.enabled ? styles.turnBarBodyDisabled : ''}`}
                >
                  <div className={styles.settingsGroupHeading}>Style</div>
                  <div
                    className={styles.turnBarStyleGrid}
                    role="radiogroup"
                    aria-label="Turn statistics bar style"
                  >
                    {TURN_STATS_BAR_STYLE_OPTIONS.map((opt) => {
                      const selected = bar.style === opt.id
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          className={`${styles.turnBarStyleCard} ${selected ? styles.turnBarStyleCardActive : ''}`}
                          onClick={() =>
                            commitImmediate((prev) => ({
                              ...prev,
                              turnStatsBar: { ...normalizeBarDraft(prev.turnStatsBar), style: opt.id },
                            }))
                          }
                        >
                          <div className={styles.turnBarMockChat}>
                            <div className={styles.turnBarMockLine} style={{ width: '76%' }} />
                            <div className={styles.turnBarMockLine} style={{ width: '52%' }} />
                            <div className={styles.turnBarMockFooter}>
                              {opt.id === 'segmented-chips' ? (
                                <span className={styles.turnBarPreviewChips}>
                                  {activeSamples.map((item) => (
                                    <span
                                      key={item.id}
                                      className={
                                        item.id === 'cacheHit'
                                          ? styles.turnBarPreviewChipCache
                                          : styles.turnBarPreviewChip
                                      }
                                      style={
                                        item.id === 'cacheHit'
                                          ? { color: previewCacheColor }
                                          : undefined
                                      }
                                    >
                                      {item.text}
                                    </span>
                                  ))}
                                </span>
                              ) : (
                                <span
                                  className={
                                    opt.id === 'unified-dock'
                                      ? styles.turnBarPreviewDock
                                      : opt.id === 'soft-surface'
                                        ? styles.turnBarPreviewSoft
                                        : styles.turnBarPreviewPlain
                                  }
                                >
                                  {activeSamples.map((item, idx) => (
                                    <React.Fragment key={item.id}>
                                      {idx > 0 && <span className={styles.turnBarPreviewDot}>·</span>}
                                      <span
                                        style={
                                          item.id === 'cacheHit'
                                            ? { color: previewCacheColor }
                                            : undefined
                                        }
                                      >
                                        {item.text}
                                      </span>
                                    </React.Fragment>
                                  ))}
                                </span>
                              )}
                            </div>
                          </div>
                          <span className={styles.turnBarStyleLabel}>{opt.label}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>

                <div
                  className={`${styles.settingsGroup} ${!bar.enabled ? styles.turnBarBodyDisabled : ''}`}
                >
                  <div className={styles.settingsGroupHeading}>Shown figures</div>
                  <div className={styles.settingsGroupCard}>
                    <div className={styles.turnBarFiguresCardBody}>
                      <span className={styles.settingRowSub}>
                        Choose which turn figures appear in the bar; at least one stays on.
                      </span>
                      <div className={styles.turnBarFiguresWrap}>
                        {TURN_STATS_BAR_FIGURE_OPTIONS.map((fig) => {
                          const on = activeFigureSet.has(fig.id)
                          const locked = on && bar.figures.length <= 1
                          return (
                            <button
                              key={fig.id}
                              type="button"
                              aria-pressed={on}
                              disabled={locked}
                              className={`${styles.turnBarFigureChip} ${on ? styles.turnBarFigureChipActive : ''}`}
                              onClick={() => {
                                const nextSet = new Set(bar.figures)
                                if (nextSet.has(fig.id)) {
                                  if (nextSet.size <= 1) return
                                  nextSet.delete(fig.id)
                                } else {
                                  nextSet.add(fig.id)
                                }
                                const ordered = TURN_STATS_BAR_FIGURE_OPTIONS.map((o) => o.id).filter(
                                  (id) => nextSet.has(id),
                                )
                                commitImmediate((prev) => ({
                                  ...prev,
                                  turnStatsBar: {
                                    ...normalizeBarDraft(prev.turnStatsBar),
                                    figures: ordered,
                                  },
                                }))
                              }}
                            >
                              {fig.label}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  </div>
                </div>
              </>
            )}

            {activeSection === 'safety' && (
              <div className={styles.settingsGroup}>
                <div className={styles.settingsGroupHeading}>Guards</div>
                <div className={styles.settingsGroupCard}>
                  <label className={styles.settingRow}>
                    <div className={styles.settingRowText}>
                      <span className={styles.settingRowTitle}>Credential fence</span>
                      <span className={styles.settingRowSub}>
                        Block reading secret files such as .env, SSH keys, and cloud credentials.
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      role="switch"
                      className={styles.toggleSwitch}
                      checked={draft.enableCredentialFence}
                      onChange={(e) =>
                        commitImmediate((prev) => ({
                          ...prev,
                          enableCredentialFence: e.target.checked,
                        }))
                      }
                    />
                  </label>

                  <label className={styles.settingRow}>
                    <div className={styles.settingRowText}>
                      <span className={styles.settingRowTitle}>Download guard</span>
                      <span className={styles.settingRowSub}>
                        Intercept slow bulk download commands with a faster replacement template.
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      role="switch"
                      className={styles.toggleSwitch}
                      checked={draft.enableDownloadGuard}
                      onChange={(e) =>
                        commitImmediate((prev) => ({
                          ...prev,
                          enableDownloadGuard: e.target.checked,
                        }))
                      }
                    />
                  </label>

                  {draft.enableDownloadGuard && (
                    <div className={styles.settingSubPanel}>
                      <label className={styles.field}>
                        <span className={styles.fieldLabel}>Replacement command template</span>
                        <input
                          type="text"
                          className={`${styles.textInput} ${styles.mono}`}
                          placeholder="aria2c -x 8 -s 8 -o {output} {url}"
                          value={draft.downloadGuardTemplate}
                          onChange={(e) =>
                            commitDebounced((prev) => ({
                              ...prev,
                              downloadGuardTemplate: e.target.value,
                            }))
                          }
                        />
                      </label>
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeSection === 'runtime' && (
              <>
                <div className={styles.settingsGroup}>
                  <div className={styles.settingsGroupHeading}>Limits &amp; retention</div>
                  <div className={styles.settingsGroupCard}>
                    <div className={styles.settingsGridPad}>
                      <p className={styles.advancedNote}>
                        Foreground timeouts stay under Antigravity&apos;s 180 s MCP limit so long
                        commands promote into unbounded background jobs automatically.
                      </p>
                      <div className={styles.fieldGrid}>
                        <label className={styles.field}>
                          <span className={styles.fieldLabelRow}>
                            <span className={styles.fieldLabel}>Default timeout (ms)</span>
                            <span className={`${styles.fieldHint} ${styles.tabular}`}>
                              {formatDuration(draft.defaultTimeoutMs)}
                            </span>
                          </span>
                          <input
                            type="number"
                            min={1000}
                            max={165000}
                            step={1000}
                            className={`${styles.textInput} ${styles.tabular}`}
                            value={draft.defaultTimeoutMs}
                            onChange={(e) => updateNum('defaultTimeoutMs', e.target.value)}
                          />
                        </label>

                        <label className={styles.field}>
                          <span className={styles.fieldLabelRow}>
                            <span className={styles.fieldLabel}>Max foreground timeout (ms)</span>
                            <span className={`${styles.fieldHint} ${styles.tabular}`}>
                              {formatDuration(draft.maxTimeoutMs)}
                            </span>
                          </span>
                          <input
                            type="number"
                            min={5000}
                            max={165000}
                            step={5000}
                            className={`${styles.textInput} ${styles.tabular}`}
                            value={draft.maxTimeoutMs}
                            onChange={(e) => updateNum('maxTimeoutMs', e.target.value)}
                          />
                        </label>

                        <label className={styles.field}>
                          <span className={styles.fieldLabelRow}>
                            <span className={styles.fieldLabel}>Max inline output (B)</span>
                            <span className={`${styles.fieldHint} ${styles.tabular}`}>
                              {formatBytes(draft.maxInlineBytes)}
                            </span>
                          </span>
                          <input
                            type="number"
                            min={1024}
                            max={8800}
                            step={256}
                            className={`${styles.textInput} ${styles.tabular}`}
                            value={draft.maxInlineBytes}
                            onChange={(e) => updateNum('maxInlineBytes', e.target.value)}
                          />
                        </label>

                        <label className={styles.field}>
                          <span className={styles.fieldLabel}>Spill retention (1–90 days)</span>
                          <input
                            type="number"
                            min={1}
                            max={90}
                            className={`${styles.textInput} ${styles.tabular}`}
                            value={draft.spillRetentionDays}
                            onChange={(e) => updateNum('spillRetentionDays', e.target.value)}
                          />
                        </label>

                        <label className={styles.field}>
                          <span className={styles.fieldLabel}>Spill budget (16–4,096 MB)</span>
                          <input
                            type="number"
                            min={16}
                            max={4096}
                            step={16}
                            className={`${styles.textInput} ${styles.tabular}`}
                            value={draft.spillMaxTotalMb}
                            onChange={(e) => updateNum('spillMaxTotalMb', e.target.value)}
                          />
                        </label>

                        <label className={styles.field}>
                          <span className={styles.fieldLabel}>Session retention (1–90 days)</span>
                          <input
                            type="number"
                            min={1}
                            max={90}
                            step={1}
                            className={`${styles.textInput} ${styles.tabular}`}
                            value={draft.sessionRetentionDays}
                            onChange={(e) => updateNum('sessionRetentionDays', e.target.value)}
                          />
                        </label>

                        <label className={styles.field}>
                          <span className={styles.fieldLabel}>Max stored sessions (5–200)</span>
                          <input
                            type="number"
                            min={5}
                            max={200}
                            step={1}
                            className={`${styles.textInput} ${styles.tabular}`}
                            value={draft.sessionMaxCount}
                            onChange={(e) => updateNum('sessionMaxCount', e.target.value)}
                          />
                        </label>
                      </div>
                    </div>
                  </div>
                </div>

                <div className={styles.settingsGroup}>
                  <div className={styles.settingsGroupHeadingRow}>
                    <span className={styles.settingsGroupHeading}>Host diagnostics</span>
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnSm}`}
                      disabled={refreshingShells}
                      onClick={() => void handleRefreshShells()}
                    >
                      {refreshingShells ? 'Scanning...' : 'Refresh shells'}
                    </button>
                  </div>
                  <div className={styles.settingsGroupCard}>
                    <div className={styles.runtimeStrip}>
                      <div className={styles.runtimeMetric}>
                        <span className={styles.summaryMetricLabel}>agy-pulse-worker</span>
                        <span
                          className={styles.runtimeValueRow}
                          title={workerPath || 'agy-pulse-worker binary not found'}
                        >
                          <span
                            className={`${styles.runtimeMetricValue} ${
                              workerAvailable ? styles.statusTextOk : styles.runtimeStatusWarn
                            }`}
                          >
                            {workerAvailable ? 'Ready' : 'Fallback'}
                          </span>
                          {workerAvailable && (
                            <span className={styles.runtimeInlineSub}>64 MiB cache</span>
                          )}
                        </span>
                      </div>

                      <div className={styles.runtimeMetric}>
                        <span className={styles.summaryMetricLabel}>Dedup cache</span>
                        <span className={styles.runtimeValueRow}>
                          <span className={`${styles.runtimeMetricValue} ${styles.tabular}`}>
                            {dedupEntryCount.toLocaleString()}
                          </span>
                          <span className={styles.runtimeInlineSub}>
                            range{dedupEntryCount === 1 ? '' : 's'}
                          </span>
                        </span>
                      </div>

                      <div className={styles.runtimeMetric}>
                        <span className={styles.summaryMetricLabel}>Platform</span>
                        <span className={styles.runtimeValueRow}>
                          <span className={styles.runtimeMetricValue}>{platform || 'host'}</span>
                        </span>
                      </div>
                    </div>

                    <div className={styles.shellsTableWrap}>
                      <table className={styles.shellsTable}>
                        <thead>
                          <tr>
                            <th>Shell</th>
                            <th className={styles.statusCol}>Status</th>
                            <th className={styles.versionCol}>Version</th>
                          </tr>
                        </thead>
                        <tbody>
                          {shells.length === 0 ? (
                            <tr>
                              <td colSpan={3} className={styles.statusText}>
                                No shells detected.
                              </td>
                            </tr>
                          ) : (
                            shells.map((sh) => (
                              <tr key={sh.id} title={sh.executable || sh.notes || undefined}>
                                <td className={styles.shellCell}>
                                  <div className={styles.shellName}>{sh.label}</div>
                                  <div className={styles.shellId}>{sh.id}</div>
                                </td>
                                <td className={styles.statusCol}>
                                  <span
                                    className={`${styles.statusLabel} ${
                                      sh.available
                                        ? sh.isDefault
                                          ? styles.statusLabelInfo
                                          : styles.statusLabelOk
                                        : styles.statusLabelMuted
                                    }`}
                                  >
                                    {sh.available
                                      ? sh.isDefault
                                        ? 'Default'
                                        : 'Available'
                                      : 'Unavailable'}
                                  </span>
                                </td>
                                <td
                                  className={`${styles.mono} ${styles.tabular} ${styles.versionCell} ${styles.versionCol}`}
                                >
                                  {sh.version || '—'}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              </>
            )}

            {activeSection === 'about' && (
              <>
                <div className={styles.settingsGroup}>
                  <div className={styles.settingsGroupHeading}>Version</div>
                  <div className={styles.settingsGroupCard}>
                    <div className={styles.settingRow}>
                      <div className={styles.settingRowText}>
                        <span className={styles.settingRowTitle}>Pulse version</span>
                        <span className={styles.settingRowSub}>
                          {updateInfo?.updateAvailable && updateInfo.latestVersion
                            ? `v${updateInfo.latestVersion} is available on GitHub.`
                            : 'Native Rust workspace engine and per-conversation telemetry.'}
                        </span>
                      </div>
                      <div className={styles.aboutVersionActions}>
                        <span className={`${styles.aboutVersionValue} ${styles.tabular}`}>
                          v{daemonVersion || '1.2.2'}
                        </span>
                        {updateInfo?.updateAvailable && updateInfo.hasRuntimeBundle && onInstallUpdate && (
                          <button
                            type="button"
                            className={`${styles.btn} ${styles.btnSm} ${styles.btnPrimary}`}
                            disabled={installingUpdate}
                            onClick={() => void onInstallUpdate()}
                          >
                            {installingUpdate
                              ? 'Updating...'
                              : `Update v${updateInfo.latestVersion}`}
                          </button>
                        )}
                        {onCheckForUpdates && (
                          <button
                            type="button"
                            className={`${styles.btn} ${styles.btnSm}`}
                            disabled={checkingUpdates || installingUpdate}
                            onClick={() => void onCheckForUpdates()}
                          >
                            {checkingUpdates ? 'Checking...' : 'Check updates'}
                          </button>
                        )}
                      </div>
                    </div>

                    <label className={styles.settingRow}>
                      <div className={styles.settingRowText}>
                        <span className={styles.settingRowTitle}>Automatic check for updates</span>
                        <span className={styles.settingRowSub}>
                          Quietly check GitHub Releases once per day and notify when a newer version
                          ships.
                        </span>
                      </div>
                      <input
                        type="checkbox"
                        role="switch"
                        className={styles.toggleSwitch}
                        checked={draft.checkForUpdates ?? true}
                        onChange={(e) =>
                          commitImmediate((prev) => ({
                            ...prev,
                            checkForUpdates: e.target.checked,
                          }))
                        }
                      />
                    </label>
                  </div>
                </div>

                <div className={styles.settingsGroup}>
                  <div className={styles.settingsGroupHeading}>Reset</div>
                  <div className={styles.settingsGroupCard}>
                    <div className={styles.settingRow}>
                      <div className={styles.settingRowText}>
                        <span className={styles.settingRowTitle}>Reset to defaults</span>
                        <span className={styles.settingRowSub}>
                          Restore all Pulse settings, style preferences, and pricing overrides to
                          factory defaults.
                        </span>
                      </div>
                      <div className={styles.aboutVersionActions}>
                        {confirmDefaults && (
                          <button
                            type="button"
                            className={`${styles.btn} ${styles.btnSm}`}
                            disabled={restoringDefaults}
                            onClick={() => setConfirmDefaults(false)}
                          >
                            Cancel
                          </button>
                        )}
                        <button
                          type="button"
                          className={`${styles.btn} ${styles.btnSm} ${confirmDefaults ? styles.btnDanger : ''}`}
                          disabled={restoringDefaults}
                          onClick={() => void handleRestoreDefaults()}
                        >
                          {restoringDefaults
                            ? 'Restoring...'
                            : confirmDefaults
                              ? 'Confirm reset'
                              : 'Reset defaults'}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
