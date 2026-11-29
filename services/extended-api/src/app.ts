import express, { Express, NextFunction, Request, Response } from 'express';
import swaggerUi from 'swagger-ui-express';
import { connectionRouter, router } from './router';
import { config } from './config';
import { authMiddleware, isAuthEnabled } from './middleware/auth';
import { createOidcAuthMiddleware, loadOidcConfig } from './middleware/oidc';
import { buildOpenApiSpec, OPENAPI_VERSION } from './openapi';

export const createApp = (): Express => {
    // undefined unless OIDC_ENABLED=true; throws on an incomplete OIDC setup
    const oidcConfig = loadOidcConfig();
    const app = express();
    const openApiSpec = buildOpenApiSpec();

    // settings
    app.set('port', process.env.PORT || 3001);
    app.set('json spaces', 2);

    // config (configurable CORS + body parsers)
    config(app);

    // unauthenticated liveness/readiness endpoint
    app.get('/health', (_req, res) => {
        res.status(200).json({ status: 'ok', version: OPENAPI_VERSION });
    });

    if (oidcConfig) {
        if (isAuthEnabled()) {
            console.warn('[Extended API] AUTH_ENABLED=true is ignored because OIDC_ENABLED=true: AUTH_TOKEN is not checked.');
        }
        // Connection routes stay devops-Basic-only, so they go ahead of the
        // OIDC middleware (see src/middleware/oidc.ts).
        connectionRouter(app);
        app.use(createOidcAuthMiddleware(oidcConfig));
    } else {
        // optional authentication (AUTH_ENABLED=true; disabled by default, see src/middleware/auth.ts)
        app.use(authMiddleware);
        connectionRouter(app);
    }

    // Swagger UI + OpenAPI 3.0.3 JSON spec (behind whichever authentication applies above)
    app.use('/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));
    app.get('/api/v1/openapi.json', (_req, res) => {
        res.status(200).json(openApiSpec);
    });

    // routes (/api/v1/* and legacy /api/*)
    router(app);

    // JSON error handler for unhandled route/middleware errors
    app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
        const status = typeof err?.status === 'number' ? err.status : 500;
        if (status >= 500) {
            console.error('[Extended API] Unhandled error:', err?.message || err);
            res.status(status).json({ error: 'Internal server error' });
            return;
        }
        res.status(status).json({ error: err?.message || 'Bad request' });
    });

    return app;
};

const app = createApp();

if (require.main === module) {
    app.listen(app.get('port'), function () {
        console.log('Extended API for Eclipse Ditto listening');
    });
}

export default app;
