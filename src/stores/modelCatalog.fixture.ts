import type { SessionModelCatalog } from '../types/workbench';

/** A ready, synthetic agent. The store's startup catalog is only a loading placeholder. */
export function publishedCatalog(model = 'fixture'): SessionModelCatalog {
  return {
    source: 'run_options', currentModel: model, models: [model, 'other'].map(value => ({ value, label: value })),
    currentTier: 'standard', tiers: ['standard'], efforts: [], currentEffort: '',
  };
}
