import { Express } from 'express';
import { router as twinRoutes } from './routes/twin.routes';
import { router as typesRoutes } from './routes/type.routes';
import { router as connectionsRoutes, v1Router as connectionsV1Routes } from './routes/connection.routes';
import { router as policyRoutes } from './routes/policy.routes';

/**
 * Connection routes carry their own authentication (`requireDevopsAuth`).
 * They are mounted separately so that `createApp` can place them ahead of the
 * OIDC middleware, letting Express's own route matching decide what it covers.
 */
export const connectionRouter = (app: Express) => {
    app.use('/api/v1/connections', connectionsV1Routes);
    app.use('/api/connections', connectionsRoutes);
};

export const router = (app: Express) => {
    app.set('strict routing', true);

    // Versioned v1 API (clean RESTful contract)
    app.use('/api/v1/twins', twinRoutes);
    app.use('/api/v1/types', typesRoutes);
    app.use('/api/v1/policies', policyRoutes);

    // Legacy /api/* routes preserved for Grafana Plugin Bundle proxy compatibility
    app.use('/api/twins', twinRoutes);
    app.use('/api/types', typesRoutes);
    app.use('/api/policies', policyRoutes);
};
