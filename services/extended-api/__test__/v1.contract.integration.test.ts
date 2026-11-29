/**
 * Integration tests for the v2.1 Extended API contract against a live stack:
 * - /health and /api/v1/openapi.json
 * - Ditto-backed Policy listing & retrieval (no MongoDB dependency)
 * - /api/v1/connections list
 * - /api/v1/types -> instantiate Twin -> read -> delete
 * - Least-privilege default CORS behavior
 */
import axios from 'axios';
import { url, deleteThing } from './helper';

describe('Extended API v1 contract (live stack)', () => {
    const typeId = 'test:v1_contract_pump_type';
    const twinId = 'test:v1_contract_pump_01';

    beforeAll(async () => {
        try { await deleteThing(twinId); } catch (_) { /* ignore */ }
        try { await deleteThing(typeId); } catch (_) { /* ignore */ }
    });

    afterAll(async () => {
        try { await deleteThing(twinId); } catch (_) { /* ignore */ }
        try { await deleteThing(typeId); } catch (_) { /* ignore */ }
    });

    test('GET /health returns status ok', async () => {
        const res = await axios.get(`${url}/health`);
        expect(res.status).toBe(200);
        expect(res.data.status).toBe('ok');
    });

    test('GET /api/v1/openapi.json serves valid OpenAPI 3.0.3 spec', async () => {
        const res = await axios.get(`${url}/api/v1/openapi.json`);
        expect(res.status).toBe(200);
        expect(res.data.openapi).toBe('3.0.3');
        expect(res.data.paths['/twins']).toBeDefined();
        expect(res.data.paths['/types']).toBeDefined();
        expect(res.data.paths['/policies']).toBeDefined();
        expect(res.data.paths['/connections/{connectionId}'].delete).toBeDefined();
    });

    test('GET /api/v1/policies and /api/policies list default:basic_policy without MongoDB', async () => {
        const v1 = await axios.get(`${url}/api/v1/policies`);
        expect(v1.status).toBe(200);
        expect(Array.isArray(v1.data)).toBe(true);
        expect(v1.data).toContain('default:basic_policy');

        const legacy = await axios.get(`${url}/api/policies`);
        expect(legacy.status).toBe(200);
        expect(legacy.data).toEqual(v1.data);
    });

    test('GET /api/v1/policies/default:basic_policy returns Policy document', async () => {
        const res = await axios.get(`${url}/api/v1/policies/default:basic_policy`);
        expect(res.status).toBe(200);
        expect(res.data.policyId).toBe('default:basic_policy');
        expect(res.data.entries).toBeDefined();
    });

    test('GET /api/v1/connections requires DevOps auth and lists provisioned Ditto connections', async () => {
        await expect(axios.get(`${url}/api/v1/connections`)).rejects.toMatchObject({
            response: { status: 401 },
        });

        const devopsBasic = Buffer.from(
            `${process.env.DITTO_USERNAME_DEVOPS}:${process.env.DITTO_PASSWORD_DEVOPS}`,
            'utf8'
        ).toString('base64');
        const res = await axios.get(`${url}/api/v1/connections`, {
            headers: { Authorization: `Basic ${devopsBasic}` },
        });
        expect(res.status).toBe(200);
        expect(Array.isArray(res.data)).toBe(true);
        const ids = res.data.map((c: { id: string }) => c.id);
        expect(ids).toEqual(expect.arrayContaining([
            'mosquitto-source-connection',
            'mosquitto-plain-json-source-connection',
            'mosquitto-target-connection',
        ]));
    });

    test('v1 Twin Type creation and Twin instantiation lifecycle', async () => {
        const createTypeRes = await axios.put(`${url}/api/v1/types/${typeId}`, {
            policyId: 'default:basic_policy',
            attributes: { name: 'Centrifugal Pump Type' },
            features: {
                temperature: { properties: { value: 0 } },
                pressure: { properties: { value: 0 } },
            },
        });
        expect([201, 204]).toContain(createTypeRes.status);

        const instantiateRes = await axios.post(`${url}/api/v1/types/${typeId}/create/${twinId}`, {
            attributes: { name: 'Pump 01' },
        });
        expect(instantiateRes.status).toBe(200);

        const getTwinRes = await axios.get(`${url}/api/v1/twins/${twinId}`);
        expect(getTwinRes.status).toBe(200);
        expect(getTwinRes.data.thingId).toBe(twinId);
        expect(getTwinRes.data.attributes.name).toBe('Pump 01');
        expect(getTwinRes.data.attributes.type).toBe(typeId);

        const delTwinRes = await axios.delete(`${url}/api/v1/twins/${twinId}`);
        expect([200, 204]).toContain(delTwinRes.status);

        const delTypeRes = await axios.delete(`${url}/api/v1/types/${typeId}`);
        expect([200, 204]).toContain(delTypeRes.status);
    });

    test('does not emit wildcard CORS headers by default', async () => {
        const res = await axios.get(`${url}/api/v1/policies`, {
            headers: { Origin: 'https://untrusted.example.com' },
        });
        expect(res.status).toBe(200);
        expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });
});
