import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';

import { createOrUpdateTwinToBeChildService } from 'services/TwinsCompositionService';
import { getTwinService, patchTwinService } from 'services/TwinsService';
import { createTwinFromTypeService } from 'services/TypesService';
import { TwinWizard } from './TwinWizard';

jest.mock('@grafana/i18n', () => ({
  t: (_key: string, text: string, values: Record<string, unknown> = {}) =>
    text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values[name])),
}));
const publish = jest.fn();
jest.mock('@grafana/runtime', () => ({ getAppEvents: () => ({ publish }) }));
jest.mock('utils/auxFunctions/auth', () => ({ checkIsEditor: () => Promise.resolve(true) }));
jest.mock('services/TypesService', () => ({
  getAllTypesService: jest.fn().mockResolvedValue([
    {
      thingId: 'com.example:pump',
      policyId: 'com.example:policy',
      attributes: { name: 'Pump', description: 'A pump', ratedPower: 5 },
      features: { telemetry: { properties: { temperature: 0 } } },
    },
    {
      thingId: 'com.example:motor',
      attributes: { name: 'Motor', _parents: { 'com.example:pump': 2 } },
    },
  ]),
  createTwinFromTypeService: jest.fn(),
}));
jest.mock('services/PoliciesService', () => ({
  getAllPoliciesService: jest.fn().mockResolvedValue(['com.example:policy']),
}));
jest.mock('services/TwinsService', () => ({
  getAllTwinsIdsService: jest.fn().mockResolvedValue(['com.example:plant']),
  // The new Twin does not exist yet: the executor checks before instantiating.
  getTwinService: jest.fn().mockRejectedValue({ status: 404 }),
  patchTwinService: jest.fn(),
}));
jest.mock('services/TwinsCompositionService', () => ({ createOrUpdateTwinToBeChildService: jest.fn() }));

const instantiate = jest.mocked(createTwinFromTypeService);
const patch = jest.mocked(patchTwinService);
const linkChild = jest.mocked(createOrUpdateTwinToBeChildService);
const getTwin = jest.mocked(getTwinService);

const Location = () => {
  const { pathname, search } = useLocation();
  return <div data-testid="location">{pathname + search}</div>;
};

const renderWizard = (url: string, parentTwinId?: string) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/start" element={<TwinWizard parentTwinId={parentTwinId} />} />
        <Route path="*" element={<Location />} />
      </Routes>
    </MemoryRouter>
  );

const type = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });
const next = () => fireEvent.click(screen.getByTestId('wizard-next'));

beforeEach(() => {
  jest.clearAllMocks();
  instantiate.mockResolvedValue({});
  patch.mockResolvedValue({});
  linkChild.mockResolvedValue({});
  getTwin.mockRejectedValue({ status: 404 });
});

it('walks the four steps and creates the Twin', async () => {
  renderWizard('/start');

  expect(screen.getByTestId('wizard-next')).toBeDisabled();
  const pump = await screen.findByTestId('wizard-type-com.example:pump');
  expect(pump).toHaveTextContent('Child Twin Types: com.example:motor × 2');
  fireEvent.change(screen.getByLabelText('Search Twin Types'), { target: { value: 'a pump' } });
  expect(screen.queryByTestId('wizard-type-com.example:motor')).not.toBeInTheDocument();
  fireEvent.click(pump);
  next();

  expect(screen.getByTestId('wizard-step-identity')).toBeInTheDocument();
  type('wizard-namespace', 'com..bad');
  type('wizard-name', 'pump-01');
  expect(screen.getByTestId('wizard-next')).toBeDisabled();
  type('wizard-namespace', 'com.example');
  next();

  expect(screen.getByTestId('wizard-step-content')).toBeInTheDocument();
  expect(screen.getByTestId('wizard-attribute-ratedPower')).toHaveValue('5');
  type('wizard-feature-telemetry-temperature', 'warm');
  expect(screen.getByTestId('wizard-next')).toBeDisabled();
  type('wizard-feature-telemetry-temperature', '21.5');
  fireEvent.click(screen.getByTestId('wizard-back'));
  expect(screen.getByTestId('wizard-name')).toHaveValue('pump-01');
  next();
  next();

  const review = screen.getByTestId('wizard-step-review');
  expect(review).toHaveTextContent('"temperature": 21.5');
  expect(review).toHaveTextContent('com.example:motor × 2');
  expect(instantiate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('wizard-create'));

  await waitFor(() =>
    expect(screen.getByTestId('location')).toHaveTextContent('/a/openegiz-app/twins/com.example:pump-01?connect=1')
  );
  expect(instantiate).toHaveBeenCalledWith('com.example:pump-01', 'com.example:pump', {
    policyId: 'com.example:policy',
    attributes: { name: 'pump-01', description: 'A pump' },
  });
  expect(patch).toHaveBeenCalledWith('com.example:pump-01', {
    features: { telemetry: { properties: { temperature: 21.5 } } },
  });
  expect(linkChild).not.toHaveBeenCalled();
});

const goToReview = async () => {
  await screen.findByTestId('wizard-type-com.example:pump');
  next(); // the Twin Type is preselected through ?type=
  type('wizard-namespace', 'com.example');
  type('wizard-name', 'pump-02');
  next();
  next();
};

it('stays on Review and allows corrections when instantiation fails', async () => {
  instantiate.mockRejectedValue({ status: 400, data: 'The thing already exists' });
  renderWizard('/start?type=com.example%3Apump');
  await goToReview();
  fireEvent.click(screen.getByTestId('wizard-create'));

  expect(await screen.findByText('Could not create the Twin')).toBeInTheDocument();
  expect(screen.getByText('The thing already exists')).toBeInTheDocument();
  expect(screen.getByTestId('wizard-step-review')).toBeInTheDocument();
  expect(screen.getByTestId('wizard-back')).toBeEnabled();
  expect(screen.getByTestId('wizard-create')).toBeEnabled();
  expect(screen.queryByText('Retry remaining steps')).not.toBeInTheDocument();
});

it('retries only the remaining steps when linking the preselected parent fails', async () => {
  linkChild.mockRejectedValueOnce({ data: { message: 'link failed' } });
  renderWizard('/start?type=com.example%3Apump', 'com.example:plant');
  await goToReview();
  fireEvent.click(screen.getByTestId('wizard-create'));

  expect(await screen.findByText('The Twin was created, but a later step failed')).toBeInTheDocument();
  expect(screen.getByText('Failed step: Link the Twin to parent Twin com.example:plant')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Open the created Twin' })).toHaveAttribute(
    'href',
    '/a/openegiz-app/twins/com.example:pump-02'
  );
  expect(screen.queryByTestId('wizard-create')).not.toBeInTheDocument();
  expect(screen.queryByTestId('wizard-back')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Retry remaining steps' }));

  await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('com.example:pump-02?connect=1'));
  expect(instantiate).toHaveBeenCalledTimes(1);
  expect(linkChild).toHaveBeenCalledTimes(2);
  expect(linkChild).toHaveBeenLastCalledWith('com.example:plant', 'com.example:pump-02');
});

it('reports a stored root Twin with possibly missing children without offering a no-op retry', async () => {
  // A child Twin Type failed after the root Twin was stored; the plan has no
  // further steps (no initial values, no parent).
  instantiate.mockRejectedValue({ status: 500, data: 'child failed' });
  getTwin.mockRejectedValueOnce({ status: 404 }).mockResolvedValueOnce({ thingId: 'com.example:pump-02' });
  renderWizard('/start?type=com.example%3Apump');
  await goToReview();
  fireEvent.click(screen.getByTestId('wizard-create'));

  expect(await screen.findByText('Twin created, but some child Twins may be missing')).toBeInTheDocument();
  expect(screen.getByText('child failed')).toBeInTheDocument();
  expect(screen.getByText('Open the created Twin')).toBeInTheDocument();
  expect(screen.queryByText('Retry remaining steps')).not.toBeInTheDocument();
});
