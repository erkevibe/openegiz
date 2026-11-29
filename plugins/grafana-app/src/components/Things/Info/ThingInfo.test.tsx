import React from 'react';
import { of, throwError } from 'rxjs';
import { act, render, screen } from '@testing-library/react';
import { ThingInfo } from './ThingInfo';

const mockFetch = jest.fn();
jest.mock('@grafana/runtime', () => ({ getBackendSrv: () => ({ fetch: mockFetch }) }));
jest.mock('@grafana/i18n', () => ({ t: (_key: string, text: string) => text }));
// The real package pulls in ESM-only d3 modules the scaffolded Jest config does not transform.
jest.mock('@grafana/ui', () => ({
  useStyles2: () => ({}),
  useTheme2: () => ({ visualization: { getColorByName: () => 'blue' } }),
  Icon: () => null,
  Input: () => null,
  Badge: ({ text }: { text: string }) => <span>{text}</span>,
}));
jest.mock('services/TwinsService', () => ({}));
jest.mock('react-router', () => ({ useNavigate: () => jest.fn() }));

const twin = (temperature: number) => ({
  thingId: 'ns:a',
  features: {
    temperature: { properties: { value: temperature, unit: 'C' } },
    motor: { properties: { rpm: { actual: 1400 } } },
  },
});

const highlighted = () => [...document.querySelectorAll('[data-changed="true"]')].map((node) => node.textContent);

describe('ThingInfo for a Twin', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockFetch.mockReset().mockReturnValue(
      of({
        data: {
          results: {
            A: {
              frames: [
                {
                  schema: { fields: [{ name: 'feature' }, { name: 'time', type: 'time' }, { name: 'value' }] },
                  data: {
                    values: [
                      ['temperature', 'temperature'],
                      [1000, 2000],
                      [20, 21],
                    ],
                  },
                },
              ],
            },
          },
        },
      })
    );
  });
  afterEach(() => jest.useRealTimers());

  const sparklinePoints = () =>
    screen.getAllByTestId('telemetry-sparkline').map((node) => node.getAttribute('data-points'));

  it('shows the live status and a sparkline per numeric leaf, refreshed every 30 s', async () => {
    const view = render(<ThingInfo thingInfo={twin(21)} liveStatus="live" />);
    await act(() => jest.advanceTimersByTimeAsync(0));

    expect(screen.getByTestId('twin-live-status')).toHaveAttribute('data-status', 'live');
    expect(sparklinePoints()).toEqual(['2', '0']);

    // New values from a live snapshot do not query history again.
    view.rerender(<ThingInfo thingInfo={twin(22)} liveStatus="live" />);
    await act(() => jest.advanceTimersByTimeAsync(29000));
    expect(mockFetch).toHaveBeenCalledTimes(1);
    await act(() => jest.advanceTimersByTimeAsync(1000));
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('highlights only changed values, briefly, on the same DOM node', async () => {
    const view = render(<ThingInfo thingInfo={twin(21)} liveStatus="live" />);
    const cell = screen.getByText('21');
    expect(highlighted()).toEqual([]);

    view.rerender(<ThingInfo thingInfo={twin(22)} liveStatus="live" />);
    expect(highlighted()).toEqual(['22']);
    expect(screen.getByText('22')).toBe(cell);

    await act(() => jest.advanceTimersByTimeAsync(1500));
    expect(highlighted()).toEqual([]);
  });

  it('keeps the last history when a refresh fails', async () => {
    render(<ThingInfo thingInfo={twin(21)} />);
    await act(() => jest.advanceTimersByTimeAsync(0));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockFetch.mockReturnValue(throwError(() => new Error('down')));
    await act(() => jest.advanceTimersByTimeAsync(30000));
    expect(sparklinePoints()).toEqual(['2', '0']);
    expect(screen.getByText('History unavailable')).toBeInTheDocument();
    jest.restoreAllMocks();
  });

  it('shows neither history nor a badge for a Twin Type', () => {
    render(<ThingInfo thingInfo={twin(21)} isType={true} />);
    expect(screen.queryByTestId('telemetry-sparkline')).not.toBeInTheDocument();
    expect(screen.queryByTestId('twin-live-status')).not.toBeInTheDocument();
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
