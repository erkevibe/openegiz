/**
 * Unit tests for Ditto-backed Policy listing & retrieval (zero MongoDB coupling)
 * and the /api/v1/openapi.json + /health endpoints.
 */
import request from 'supertest';
import * as dittoRequests from '../src/auxiliary/api_calls/requests_for_ditto';
import { createApp } from '../src/app';

jest.mock('../src/auxiliary/api_calls/requests_for_ditto', () => ({
    executeGET: jest.fn(),
    executePOST: jest.fn(),
    executePUT: jest.fn(),
    executePATCH: jest.fn(),
    executeDELETE: jest.fn(),
    executePOSTTextPlain: jest.fn(),
    executePOST_DEVOPS: jest.fn(),
}));

const mockedExecuteGET = dittoRequests.executeGET as jest.MockedFunction<typeof dittoRequests.executeGET>;

describe('Ditto-backed Policy endpoints (no MongoDB)', () => {
    beforeEach(() => {
        mockedExecuteGET.mockReset();
    });

    it('paginates /search/things, deduplicates policyIds, and includes default:basic_policy', async () => {
        mockedExecuteGET
            .mockResolvedValueOnce({
                status: 200,
                message: {
                    items: [
                        { policyId: 'org.plant:line-b' },
                        { policyId: 'org.plant:line-a' },
                    ],
                    cursor: 'next-page-token',
                },
            })
            .mockResolvedValueOnce({
                status: 200,
                message: {
                    items: [
                        { policyId: 'org.plant:line-a' },
                        { policyId: 'org.plant:line-c' },
                    ],
                },
            })
            .mockResolvedValueOnce({
                status: 200,
                message: { policyId: 'default:basic_policy', entries: {} },
            });

        const app = createApp();
        const res = await request(app).get('/api/v1/policies');

        expect(res.status).toBe(200);
        expect(res.body).toEqual([
            'default:basic_policy',
            'org.plant:line-a',
            'org.plant:line-b',
            'org.plant:line-c',
        ]);
        expect(mockedExecuteGET).toHaveBeenNthCalledWith(
            1,
            '/search/things?fields=policyId&option=size(200)'
        );
        expect(mockedExecuteGET).toHaveBeenNthCalledWith(
            2,
            '/search/things?fields=policyId&option=size(200),cursor(next-page-token)'
        );
        expect(mockedExecuteGET).toHaveBeenNthCalledWith(
            3,
            '/policies/default%3Abasic_policy'
        );
    });

    it('still returns default:basic_policy when no Things exist yet (legacy /api/policies)', async () => {
        mockedExecuteGET
            .mockResolvedValueOnce({
                status: 200,
                message: { items: [] },
            })
            .mockResolvedValueOnce({
                status: 200,
                message: { policyId: 'default:basic_policy', entries: {} },
            });

        const app = createApp();
        const res = await request(app).get('/api/policies');

        expect(res.status).toBe(200);
        expect(res.body).toEqual(['default:basic_policy']);
    });

    it('retrieves a single Policy by ID via Ditto Policies API', async () => {
        const policyDoc = { policyId: 'default:basic_policy', entries: { DEFAULT: {} } };
        mockedExecuteGET.mockResolvedValueOnce({ status: 200, message: policyDoc });

        const app = createApp();
        const res = await request(app).get('/api/v1/policies/default:basic_policy');

        expect(res.status).toBe(200);
        expect(res.body).toEqual(policyDoc);
        expect(mockedExecuteGET).toHaveBeenCalledWith('/policies/default%3Abasic_policy');
    });

    it('propagates Ditto errors on search failure', async () => {
        mockedExecuteGET.mockResolvedValueOnce({ status: 503, message: 'Ditto unavailable' });

        const app = createApp();
        const res = await request(app).get('/api/v1/policies');

        expect(res.status).toBe(503);
    });

    it('propagates transient Ditto 503 errors on default policy verification', async () => {
        mockedExecuteGET
            .mockResolvedValueOnce({ status: 200, message: { items: [] } })
            .mockResolvedValueOnce({ status: 503, message: 'Policies service unavailable' });

        const app = createApp();
        const res = await request(app).get('/api/v1/policies');

        expect(res.status).toBe(503);
    });
});

describe('OpenAPI v1 and health endpoints', () => {
    it('serves /health with status ok', async () => {
        const app = createApp();
        const res = await request(app).get('/health');
        expect(res.status).toBe(200);
        expect(res.body.status).toBe('ok');
    });

    it('serves OpenAPI 3.0.3 spec at /api/v1/openapi.json in sync with docs/openapi-v1.json and package.json', async () => {
        const fs = require('fs');
        const path = require('path');
        const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'));
        const checkedIn = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'docs', 'openapi-v1.json'), 'utf8'));

        const app = createApp();
        const res = await request(app).get('/api/v1/openapi.json');
        expect(res.status).toBe(200);
        expect(res.body.openapi).toBe('3.0.3');
        expect(res.body.info.version).toBe(pkg.version);
        expect(res.body).toEqual(checkedIn);
        expect(res.body.paths['/twins']).toBeDefined();
        expect(res.body.paths['/types']).toBeDefined();
        expect(res.body.paths['/policies']).toBeDefined();
        expect(res.body.paths['/connections/{connectionId}'].delete).toBeDefined();
    });

    it('gates /api/v1/openapi.json behind authMiddleware when AUTH_ENABLED=true while keeping /health public', async () => {
        const prevEnabled = process.env.AUTH_ENABLED;
        const prevToken = process.env.AUTH_TOKEN;
        process.env.AUTH_ENABLED = 'true';
        process.env.AUTH_TOKEN = 'spec-secret';
        try {
            const app = createApp();
            const health = await request(app).get('/health');
            expect(health.status).toBe(200);

            const unauthSpec = await request(app).get('/api/v1/openapi.json');
            expect(unauthSpec.status).toBe(401);

            const authSpec = await request(app)
                .get('/api/v1/openapi.json')
                .set('Authorization', 'Bearer spec-secret');
            expect(authSpec.status).toBe(200);
            expect(authSpec.body.openapi).toBe('3.0.3');
        } finally {
            if (prevEnabled === undefined) delete process.env.AUTH_ENABLED;
            else process.env.AUTH_ENABLED = prevEnabled;
            if (prevToken === undefined) delete process.env.AUTH_TOKEN;
            else process.env.AUTH_TOKEN = prevToken;
        }
    });
});
