import type {
  PluginSettings,
  RsiBoardSnapshot,
  StatusBarSummary,
  UiFilterState
} from './types'

export {}

declare module 'orca' {
  interface PluginRequests {
    /** Fetch the latest read-only RSI experiments snapshot (or cached snapshot if fresh). */
    'rsi.snapshot': {
      input: { force?: boolean } | undefined
      output: RsiBoardSnapshot
    }
    /** Read current plugin settings. */
    'rsi.settings': {
      output: PluginSettings
    }
    /** Read persisted UI filters (status/source/lifecycle/viewMode) from worker cache. */
    'rsi.filters': {
      output: UiFilterState
    }
    /** Sync active panel UI filters to the worker for live status bar calculation & persistence. */
    'rsi.setFilters': {
      input: Partial<UiFilterState> | undefined
      output: {
        ok: true
        filters: UiFilterState
        statusBar: StatusBarSummary
      }
    }
  }
  interface PluginPanelEvents {
    /** Pushed to open panels whenever a new snapshot is collected. */
    'rsi.updated': RsiBoardSnapshot
  }
}
