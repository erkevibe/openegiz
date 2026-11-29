import { Express, urlencoded, json } from 'express';
import cors, { CorsOptions } from 'cors';

export const CORS_ORIGINS_VAR = 'CORS_ORIGINS';

/**
 * Build least-privilege CORS options from the CORS_ORIGINS environment variable.
 *
 * - Unset or blank (default): cross-origin browser requests are disallowed
 *   (no Access-Control-Allow-Origin header emitted). Server-to-server calls
 *   (Grafana plugin proxy, Python SDK, curl) do not require CORS headers.
 * - "*": explicitly allow all origins.
 * - Comma-separated list of origins (e.g. "http://localhost:3000,https://twin.example.com"):
 *   allow only exact matches from the list.
 */
export const buildCorsOptions = (rawOrigins: string | undefined = process.env[CORS_ORIGINS_VAR]): CorsOptions => {
    const trimmed = (rawOrigins ?? '').trim();
    if (!trimmed) {
        return { origin: false };
    }
    if (trimmed === '*') {
        return { origin: '*' };
    }
    const allowed = new Set(
        trimmed
            .split(',')
            .map((entry) => entry.trim())
            .filter((entry) => entry.length > 0)
    );
    if (allowed.size === 0) {
        return { origin: false };
    }
    return {
        origin: (requestOrigin, callback) => {
            if (!requestOrigin) {
                callback(null, false);
                return;
            }
            callback(null, allowed.has(requestOrigin));
        },
    };
};

export const config = (app: Express) => {
    app.disable('x-powered-by');

    // Register CORS before body parsers so malformed JSON errors still emit
    // Access-Control-Allow-Origin headers for allowed origins.
    app.use(cors(buildCorsOptions()));
    app.use(urlencoded({ extended: false }));
    app.use(json());
};
