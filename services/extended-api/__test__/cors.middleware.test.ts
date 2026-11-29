/**
 * Unit tests for configurable CORS origins (CORS_ORIGINS).
 */
import express from 'express';
import request from 'supertest';
import { config, CORS_ORIGINS_VAR } from '../src/config';

const withCorsEnv = (value: string | undefined, fn: () => Promise<void>) => async () => {
    const saved = process.env[CORS_ORIGINS_VAR];
    if (value === undefined) delete process.env[CORS_ORIGINS_VAR];
    else process.env[CORS_ORIGINS_VAR] = value;
    try {
        await fn();
    } finally {
        if (saved === undefined) delete process.env[CORS_ORIGINS_VAR];
        else process.env[CORS_ORIGINS_VAR] = saved;
    }
};

const appWithCors = () => {
    const app = express();
    config(app);
    app.get('/api/v1/twins', (_req, res) => {
        res.status(200).json([]);
    });
    return app;
};

describe('CORS configuration', () => {
    it(
        'disables cross-origin access by default when CORS_ORIGINS is unset',
        withCorsEnv(undefined, async () => {
            const res = await request(appWithCors())
                .get('/api/v1/twins')
                .set('Origin', 'https://evil.example.com');
            expect(res.status).toBe(200);
            expect(res.headers['access-control-allow-origin']).toBeUndefined();
        })
    );

    it(
        'disables cross-origin access when CORS_ORIGINS is blank',
        withCorsEnv('   ', async () => {
            const res = await request(appWithCors())
                .get('/api/v1/twins')
                .set('Origin', 'https://evil.example.com');
            expect(res.status).toBe(200);
            expect(res.headers['access-control-allow-origin']).toBeUndefined();
        })
    );

    it(
        'allows only exact configured origins from a comma-separated allowlist',
        withCorsEnv('http://localhost:3000, https://twin.example.com', async () => {
            const app = appWithCors();
            const allowed = await request(app)
                .get('/api/v1/twins')
                .set('Origin', 'https://twin.example.com');
            expect(allowed.status).toBe(200);
            expect(allowed.headers['access-control-allow-origin']).toBe('https://twin.example.com');

            const disallowed = await request(app)
                .get('/api/v1/twins')
                .set('Origin', 'https://other.example.com');
            expect(disallowed.status).toBe(200);
            expect(disallowed.headers['access-control-allow-origin']).toBeUndefined();
        })
    );

    it(
        'allows all origins when CORS_ORIGINS is explicitly set to *',
        withCorsEnv('*', async () => {
            const res = await request(appWithCors())
                .get('/api/v1/twins')
                .set('Origin', 'https://any.example.com');
            expect(res.status).toBe(200);
            expect(res.headers['access-control-allow-origin']).toBe('*');
        })
    );

    it(
        'emits CORS header for an allowed origin even when JSON body parsing fails',
        withCorsEnv('https://twin.example.com', async () => {
            const app = express();
            config(app);
            app.post('/api/v1/twins', (_req, res) => {
                res.status(200).json({});
            });
            app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
                res.status(err?.status || 500).json({ error: err?.message || 'error' });
            });
            const res = await request(app)
                .post('/api/v1/twins')
                .set('Origin', 'https://twin.example.com')
                .set('Content-Type', 'application/json')
                .send('{malformed');
            expect(res.status).toBe(400);
            expect(res.headers['access-control-allow-origin']).toBe('https://twin.example.com');
        })
    );
});
