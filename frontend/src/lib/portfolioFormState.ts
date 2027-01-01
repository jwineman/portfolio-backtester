import type { Portfolio, Strategy } from '../types';

export interface PortfolioFormRow {
  id: string;
  kind: 'ticker' | 'portfolio';
  ticker: string;
  portfolioKey?: string;
  /** Unsaved nested sub-portfolio carried from a loaded preset until the parent is saved. */
  embeddedPortfolio?: Portfolio;
  weight: string;
  strategies?: Strategy[];
}

export type PortfolioFormMode = { kind: 'create' } | { kind: 'edit'; key: string };

export interface PortfolioFormState {
  mode: PortfolioFormMode;
  portfolioName: string;
  rows: PortfolioFormRow[];
  nativeStrategies: Strategy[];
}

export function makePortfolioFormRowId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `bp-row-${crypto.randomUUID()}`;
  }
  return `bp-row-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function makeDefaultPortfolioFormRows(): PortfolioFormRow[] {
  return [
    { id: makePortfolioFormRowId(), kind: 'ticker', ticker: 'VTI', weight: '60' },
    { id: makePortfolioFormRowId(), kind: 'ticker', ticker: 'VXUS', weight: '20' },
    { id: makePortfolioFormRowId(), kind: 'ticker', ticker: 'BND', weight: '20' },
  ];
}

export function createDefaultPortfolioFormState(
  mode: PortfolioFormMode = { kind: 'create' }
): PortfolioFormState {
  return {
    mode,
    portfolioName: '',
    rows: makeDefaultPortfolioFormRows(),
    nativeStrategies: [],
  };
}
