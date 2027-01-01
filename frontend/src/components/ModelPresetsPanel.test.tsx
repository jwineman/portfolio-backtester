import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MODEL_PORTFOLIO_PRESETS } from '../lib/modelPresets';
import { ModelPresetsPanel } from './ModelPresetsPanel';

describe('ModelPresetsPanel', () => {
  it('starts collapsed by default so the Portfolios page stays uncluttered', () => {
    render(<ModelPresetsPanel onLoadPreset={vi.fn()} />);

    const toggle = screen.getByRole('button', { name: /model portfolio presets/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Classic 60/40')).not.toBeInTheDocument();
  });

  it('expands to show all presets, filters by category, and displays strategy badges', async () => {
    const user = userEvent.setup();
    render(<ModelPresetsPanel onLoadPreset={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: /model portfolio presets/i }));

    expect(screen.getAllByRole('article')).toHaveLength(MODEL_PORTFOLIO_PRESETS.length);
    expect(screen.getByText('Classic 60/40')).toBeInTheDocument();
    expect(screen.getByText('Sharper & Calmer')).toBeInTheDocument();
    expect(screen.getByText('Drift Band ±3%')).toBeInTheDocument();
    expect(screen.queryByText('Sharper & Calmer RS')).not.toBeInTheDocument();
    expect(screen.getByText('Atlas Base (Miller Momentum)')).toBeInTheDocument();
    expect(screen.getByText('Zenith (Miller Momentum)')).toBeInTheDocument();

    const filterGroup = screen.getByRole('group', { name: /filter model presets by category/i });
    await user.click(within(filterGroup).getByRole('button', { name: 'Classic' }));
    expect(screen.getAllByRole('article')).toHaveLength(3);
    expect(screen.getByText('Classic 60/40')).toBeInTheDocument();
    expect(screen.queryByText('HFEA')).not.toBeInTheDocument();

    await user.click(within(filterGroup).getByRole('button', { name: 'Return Stacked & Leverage' }));
    expect(screen.getAllByRole('article')).toHaveLength(2);
    expect(screen.getByText('HFEA')).toBeInTheDocument();
    expect(screen.getByText('NTSX (90/60)')).toBeInTheDocument();
    expect(screen.queryByText('Sharper & Calmer RS')).not.toBeInTheDocument();

    await user.click(within(filterGroup).getByRole('button', { name: 'All' }));
    expect(screen.getAllByRole('article')).toHaveLength(MODEL_PORTFOLIO_PRESETS.length);
  });

  it('invokes onLoadPreset, collapses on load, and shows the loaded badge', async () => {
    const user = userEvent.setup();
    const onLoadPreset = vi.fn();
    const { rerender } = render(<ModelPresetsPanel onLoadPreset={onLoadPreset} />);

    const toggle = screen.getByRole('button', { name: /model portfolio presets/i });
    await user.click(toggle);

    await user.click(screen.getByRole('button', { name: /load hfea into builder/i }));

    const hfea = MODEL_PORTFOLIO_PRESETS.find((p) => p.id === 'hfea')!;
    expect(onLoadPreset).toHaveBeenCalledWith(hfea);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    rerender(<ModelPresetsPanel onLoadPreset={onLoadPreset} loadedPresetId="hfea" />);
    expect(screen.getByText('Loaded: HFEA')).toBeInTheDocument();
  });
});
