import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MODEL_PORTFOLIO_PRESETS } from '../lib/modelPresets';
import { ModelPresetsPanel } from './ModelPresetsPanel';

describe('ModelPresetsPanel', () => {
  it('renders all 5 classic templates directly without category filters or accordion wrapper', () => {
    render(<ModelPresetsPanel onLoadPreset={vi.fn()} />);

    expect(screen.getAllByRole('article')).toHaveLength(5);
    expect(screen.getByText('Classic 60/40')).toBeInTheDocument();
    expect(screen.getByText('Three-Fund')).toBeInTheDocument();
    expect(screen.getByText('Permanent Portfolio')).toBeInTheDocument();
    expect(screen.getByText('Golden Butterfly')).toBeInTheDocument();
    expect(screen.getByText('All Weather')).toBeInTheDocument();
    expect(screen.getByText('SPY 60% · BND 40%')).toBeInTheDocument();
    expect(screen.getAllByText('Annual')).toHaveLength(5);

    expect(
      screen.queryByRole('group', { name: /filter model presets by category/i })
    ).not.toBeInTheDocument();
    expect(screen.queryByText('HFEA')).not.toBeInTheDocument();
    expect(screen.queryByText('Sharper & Calmer')).not.toBeInTheDocument();
  });

  it('invokes onLoadPreset when clicking Use Template and highlights the loaded template', async () => {
    const user = userEvent.setup();
    const onLoadPreset = vi.fn();
    const { rerender } = render(<ModelPresetsPanel onLoadPreset={onLoadPreset} />);

    await user.click(screen.getByRole('button', { name: /use template: all weather/i }));

    const allWeather = MODEL_PORTFOLIO_PRESETS.find((p) => p.id === 'all-weather')!;
    expect(onLoadPreset).toHaveBeenCalledWith(allWeather);

    rerender(<ModelPresetsPanel onLoadPreset={onLoadPreset} loadedPresetId="all-weather" />);
    expect(screen.getByText('Loaded')).toBeInTheDocument();
  });
});
