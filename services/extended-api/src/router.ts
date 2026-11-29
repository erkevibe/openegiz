import { Express } from 'express';
import { router as twinRoutes } from './routes/twin.routes';
import { router as typesRoutes } from './routes/type.routes';
import { router as connectionsRoutes, v1Router as connectionsV1Routes } from './routes/connection.routes';
import { router as policyRoutes } from './routes/policy.routes';

export const router = (app: Express) => {
    app.set('strict routing', true);

    // Versioned v1 API (clean RESTful contract)
    app.use('/api/v1/twins', twinRoutes);
    app.use('/api/v1/types', typesRoutes);
    app.use('/api/v1/connections', connectionsV1Routes);
    app.use('/api/v1/policies', policyRoutes);

    // Legacy /api/* routes preserved for Grafana Plugin Bundle proxy compatibility
    app.use('/api/twins', twinRoutes);
    app.use('/api/types', typesRoutes);
    app.use('/api/connections', connectionsRoutes);
    app.use('/api/policies', policyRoutes);
};
