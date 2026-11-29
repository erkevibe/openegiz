import Router from 'express-promise-router';
import { ConnectionsController } from '../controllers/connection.controller';
import { requireDevopsAuth } from '../middleware/auth';

/**
 * Legacy /api/connections router preserved for Grafana Plugin Bundle proxy compatibility.
 * Protected by DevOps operator authentication to prevent unauthenticated privilege escalation.
 */
export const router = Router();
router.use(requireDevopsAuth);
router.post('/', ConnectionsController.post);
router.get('/ids', ConnectionsController.getIds);
router.get('/:connectionId', ConnectionsController.getConnection);
router.put('/:connectionId/open', ConnectionsController.openConnection);
router.put('/:connectionId/close', ConnectionsController.closeConnection);
router.put('/:connectionId/delete', ConnectionsController.deleteConnection);
router.delete('/:connectionId', ConnectionsController.deleteConnection);

/**
 * Clean RESTful /api/v1/connections router (eliminates non-RESTful PUT /:id/delete).
 * Protected by DevOps operator authentication.
 */
export const v1Router = Router();
v1Router.use(requireDevopsAuth);
v1Router.get('/', ConnectionsController.getIds);
v1Router.post('/', ConnectionsController.post);
v1Router.get('/:connectionId', ConnectionsController.getConnection);
v1Router.post('/:connectionId/open', ConnectionsController.openConnection);
v1Router.post('/:connectionId/close', ConnectionsController.closeConnection);
v1Router.delete('/:connectionId', ConnectionsController.deleteConnection);
