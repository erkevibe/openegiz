import { Request, Response } from 'express';
import { getPolicyById, listPolicyIds } from '../auxiliary/api_calls/policies';

export const policyController = {
    getAll: async (_req: Request, res: Response) => {
        // #swagger.tags = ['Policies']
        const response = await listPolicyIds();
        res.status(response.status || 500).json(response.message);
    },

    getById: async (req: Request, res: Response) => {
        // #swagger.tags = ['Policies']
        const response = await getPolicyById(req.params.policyId);
        res.status(response.status || 500).json(response.message);
    },
};
