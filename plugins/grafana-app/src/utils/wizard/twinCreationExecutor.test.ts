import { IDittoThing } from 'utils/interfaces/dittoThing';
import { planTwinCreation } from './twinCreation';
import { CreationServices, errorMessage, executePlan } from './twinCreationExecutor';

jest.mock('services/FetchService', () => ({}));

// A Twin Type with child Twin Types: the Extended API instantiates the whole
// tree in the single "instantiate" call, so it must happen exactly once.
const nestedType: IDittoThing = {
  thingId: 'com.example:line',
  policyId: 'com.example:policy',
  attributes: { name: 'Line' },
  features: { telemetry: { properties: { speed: 0 } } },
};

const plan = planTwinCreation(nestedType, {
  twinId: 'com.example:line-3',
  featureValues: { telemetry: { speed: 12 } },
  parentTwinId: 'com.example:plant', // an existing Twin
});

const makeServices = () => ({
  instantiate: jest.fn<Promise<unknown>, Parameters<CreationServices['instantiate']>>().mockResolvedValue({}),
  patch: jest.fn<Promise<unknown>, Parameters<CreationServices['patch']>>().mockResolvedValue({}),
  linkChild: jest.fn<Promise<unknown>, Parameters<CreationServices['linkChild']>>().mockResolvedValue({}),
  exists: jest.fn<Promise<boolean>, [string]>().mockResolvedValue(false),
});

describe('executePlan', () => {
  it('runs every operation in order with the planned arguments', async () => {
    const services = makeServices();
    const progress: number[] = [];

    await expect(executePlan(plan, 0, services, (done) => progress.push(done))).resolves.toEqual({ completed: 3 });

    expect(progress).toEqual([1, 2, 3]);
    expect(services.instantiate).toHaveBeenCalledWith('com.example:line-3', 'com.example:line', {
      policyId: 'com.example:policy',
      attributes: { name: 'line-3', description: '' },
    });
    expect(services.patch).toHaveBeenCalledWith('com.example:line-3', {
      features: { telemetry: { properties: { speed: 12 } } },
    });
    expect(services.linkChild).toHaveBeenCalledWith('com.example:plant', 'com.example:line-3');
    expect(services.instantiate.mock.invocationCallOrder[0]).toBeLessThan(services.patch.mock.invocationCallOrder[0]);
    expect(services.patch.mock.invocationCallOrder[0]).toBeLessThan(services.linkChild.mock.invocationCallOrder[0]);
  });

  it('refuses to instantiate over an existing Twin', async () => {
    const services = makeServices();
    services.exists.mockResolvedValue(true);

    const result = await executePlan(plan, 0, services);
    expect(result.completed).toBe(0);
    expect(result.error).toContain('com.example:line-3');
    expect(services.instantiate).not.toHaveBeenCalled();
  });

  it('counts a failed instantiation as done when the root Twin was stored anyway', async () => {
    const services = makeServices();
    // Child Twin Type failed after the root Twin was created.
    services.instantiate.mockRejectedValue({ status: 500, data: 'child failed' });
    services.exists.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    const first = await executePlan(plan, 0, services);
    expect(first).toEqual({ completed: 1, error: 'child failed', hierarchyIncomplete: true });

    await expect(executePlan(plan, first.completed, services)).resolves.toEqual({ completed: 3 });
    expect(services.instantiate).toHaveBeenCalledTimes(1);
  });

  it('stops at once when instantiation fails', async () => {
    const services = makeServices();
    services.instantiate.mockRejectedValue({ status: 400, data: 'The thing already exists' });

    await expect(executePlan(plan, 0, services)).resolves.toEqual({
      completed: 0,
      error: 'The thing already exists',
    });
    expect(services.patch).not.toHaveBeenCalled();
    expect(services.linkChild).not.toHaveBeenCalled();
  });

  it('resumes after a failed parent link without instantiating or patching again', async () => {
    const services = makeServices();
    services.linkChild.mockRejectedValueOnce({ data: { message: 'link failed' } });

    const first = await executePlan(plan, 0, services);
    expect(first).toEqual({ completed: 2, error: 'link failed' });

    await expect(executePlan(plan, first.completed, services)).resolves.toEqual({ completed: 3 });
    expect(services.instantiate).toHaveBeenCalledTimes(1);
    expect(services.patch).toHaveBeenCalledTimes(1);
    expect(services.linkChild).toHaveBeenCalledTimes(2);
  });
});

describe('errorMessage', () => {
  it.each([
    [{ data: 'plain body' }, 'plain body'],
    [{ data: { message: 'proxy message' } }, 'proxy message'],
    [new Error('boom'), 'boom'],
    [{ status: 502, statusText: 'Bad Gateway' }, '502 Bad Gateway'],
    ['text', 'text'],
  ])('reads %j', (error, expected) => {
    expect(errorMessage(error)).toBe(expected);
  });
});
