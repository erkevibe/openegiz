import Router from 'express-promise-router';
import { policyController } from './../controllers/policy.controller';

export const router = Router();
router.get('/', policyController.getAll);
router.get('/:policyId', policyController.getById);
