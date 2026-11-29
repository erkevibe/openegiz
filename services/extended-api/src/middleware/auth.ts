/**
 * Authentication middleware for the Extended API.
 *
 * 1. `authMiddleware` (optional global gate): disabled by default because inside
 *    the Dev Profile and Production Profile private network only Grafana's
 *    server-side plugin proxy reaches this API. Set AUTH_ENABLED=true and
 *    AUTH_TOKEN to gate all API routes when exposing the service.
 * 2. `requireDevopsAuth` (always enforced on /connections routes): guards
 *    Eclipse Ditto DevOps connectivity administration against unauthenticated
 *    privilege escalation by requiring Basic credentials matching
 *    DITTO_USERNAME_DEVOPS:DITTO_PASSWORD_DEVOPS.
 */
import crypto from 'crypto';
import { NextFunction, Request, RequestHandler, Response } from 'express';

export const AUTH_ENABLED_VAR = 'AUTH_ENABLED';
export const AUTH_TOKEN_VAR = 'AUTH_TOKEN';

export const isAuthEnabled = (): boolean =>
    (process.env[AUTH_ENABLED_VAR] ?? '').trim().toLowerCase() === 'true';

const safeEqual = (a: string, b: string): boolean => {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) {
        return false;
    }
    return crypto.timingSafeEqual(bufA, bufB);
};

const unauthorized = (res: Response, message = 'Unauthorized: a valid Authorization header is required'): void => {
    res.status(401).json({ error: message });
};

const tokenFromHeader = (header: string): string => {
    if (header.startsWith('Basic ')) {
        return Buffer.from(header.slice('Basic '.length), 'base64').toString('utf8');
    }
    return header.replace(/^Bearer\s+/i, '').trim();
};

export const authMiddleware: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
    if (!isAuthEnabled()) {
        next();
        return;
    }

    const expected = (process.env[AUTH_TOKEN_VAR] ?? '').trim();
    const header = req.header('authorization')?.trim();
    if (!expected || !header || !safeEqual(tokenFromHeader(header), expected)) {
        unauthorized(res);
        return;
    }

    next();
};

/**
 * Operator-level authentication middleware for Eclipse Ditto connectivity
 * administration (`/api/connections` and `/api/v1/connections`).
 */
export const requireDevopsAuth: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
    const devopsUser = (process.env.DITTO_USERNAME_DEVOPS ?? '').trim();
    const devopsPass = (process.env.DITTO_PASSWORD_DEVOPS ?? '').trim();
    const header = req.header('authorization')?.trim();

    if (!devopsUser || !devopsPass || !header || !header.startsWith('Basic ')) {
        unauthorized(res, 'Unauthorized: Ditto DevOps Basic credentials are required for connection administration');
        return;
    }

    const expected = `${devopsUser}:${devopsPass}`;
    const provided = Buffer.from(header.slice('Basic '.length), 'base64').toString('utf8');
    if (!safeEqual(provided, expected)) {
        unauthorized(res, 'Unauthorized: invalid Ditto DevOps credentials');
        return;
    }

    next();
};
