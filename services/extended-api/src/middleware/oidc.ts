/**
 * Per-User OIDC Auth Mode for the Extended API (ADR-0010, "Extended API").
 *
 * With OIDC_ENABLED=true the middleware built by `createOidcAuthMiddleware`
 * replaces the shared-token `authMiddleware`. Every request that reaches it
 * must carry an OIDC access token as `Authorization: Bearer <jwt>`, verified
 * against the issuer's JWKS. The verified token is kept in a per-request
 * AsyncLocalStorage context so that Ditto is called with the caller's own
 * identity and enforces the caller's Policies.
 *
 * The connection routes are not covered: `createApp` mounts them ahead of this
 * middleware, where `requireDevopsAuth` alone guards them.
 *
 * Nothing here logs tokens, claims or Authorization headers.
 */
import { AsyncLocalStorage } from 'async_hooks';
import { NextFunction, Request, RequestHandler, Response } from 'express';
import { createRemoteJWKSet, errors, JWTPayload, jwtVerify, JWTVerifyGetKey } from 'jose';

export const OIDC_ENABLED_VAR = 'OIDC_ENABLED';
export const OIDC_ISSUER_VAR = 'OIDC_ISSUER';
export const OIDC_JWKS_URI_VAR = 'OIDC_JWKS_URI';
export const OIDC_AUDIENCE_VAR = 'OIDC_AUDIENCE';
export const OIDC_ALGORITHMS_VAR = 'OIDC_ALGORITHMS';
export const OIDC_CLOCK_TOLERANCE_VAR = 'OIDC_CLOCK_TOLERANCE_SECONDS';

const DEFAULT_ALGORITHMS = ['RS256', 'ES256', 'PS256'];
// Asymmetric algorithms only: `none` and the HMAC (HS*) family cannot be configured.
const SUPPORTED_ALGORITHMS = new Set([
    'RS256', 'RS384', 'RS512',
    'PS256', 'PS384', 'PS512',
    'ES256', 'ES384', 'ES512',
    'EdDSA',
]);
const DEFAULT_CLOCK_TOLERANCE_SECONDS = 30;
const DISCOVERY_TIMEOUT_MS = 5000;

// JWT `typ` header values of access tokens, compared case-insensitively
// (RFC 7515 section 4.1.9, RFC 9068 section 4). An absent header is accepted too.
const ACCESS_TOKEN_TYP_HEADERS = new Set(['jwt', 'at+jwt', 'application/at+jwt']);

// `Bearer` followed by a compact JWS: three non-empty base64url segments.
const BEARER_JWT = /^Bearer +([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i;

export interface OidcConfig {
    issuer: string;
    audience: string;
    /** Set when OIDC_JWKS_URI pins the key set; otherwise it is discovered. */
    jwksUri?: URL;
    algorithms: string[];
    clockToleranceSeconds: number;
}

/** The verified caller of the current request. */
export interface OidcRequestContext {
    token: string;
    claims: JWTPayload;
}

const requestContext = new AsyncLocalStorage<OidcRequestContext>();

export const getOidcRequestContext = (): OidcRequestContext | undefined => requestContext.getStore();

export const isOidcEnabled = (): boolean =>
    (process.env[OIDC_ENABLED_VAR] ?? '').trim().toLowerCase() === 'true';

const env = (name: string): string => (process.env[name] ?? '').trim();

const parseHttpUrl = (name: string, value: string): URL => {
    let url: URL | undefined;
    try {
        url = new URL(value);
    } catch {
        // reported below
    }
    if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
        throw new Error(`${name} must be a full http(s) URL`);
    }
    return url;
};

const parseAlgorithms = (raw: string): string[] => {
    const algorithms = raw.split(',').map((alg) => alg.trim()).filter((alg) => alg.length > 0);
    if (algorithms.length === 0) {
        return [...DEFAULT_ALGORITHMS];
    }
    const unsupported = algorithms.filter((alg) => !SUPPORTED_ALGORITHMS.has(alg));
    if (unsupported.length > 0) {
        throw new Error(
            `${OIDC_ALGORITHMS_VAR} contains unsupported algorithm(s) ${unsupported.join(', ')}; ` +
            `allowed: ${Array.from(SUPPORTED_ALGORITHMS).join(', ')}`
        );
    }
    return algorithms;
};

const parseClockTolerance = (raw: string): number => {
    if (!raw) {
        return DEFAULT_CLOCK_TOLERANCE_SECONDS;
    }
    if (!/^\d+$/.test(raw)) {
        throw new Error(`${OIDC_CLOCK_TOLERANCE_VAR} must be a non-negative whole number of seconds`);
    }
    return Number(raw);
};

/**
 * Read the OIDC settings from the environment. Returns undefined when OIDC mode
 * is off and throws when it is on but misconfigured, so that the service fails
 * at startup. Empty optional variables count as unset.
 */
export const loadOidcConfig = (): OidcConfig | undefined => {
    if (!isOidcEnabled()) {
        return undefined;
    }
    const issuer = env(OIDC_ISSUER_VAR);
    if (!issuer) {
        throw new Error(`${OIDC_ENABLED_VAR}=true requires ${OIDC_ISSUER_VAR} (the exact "iss" value of the tokens)`);
    }
    parseHttpUrl(OIDC_ISSUER_VAR, issuer);
    const audience = env(OIDC_AUDIENCE_VAR);
    if (!audience) {
        throw new Error(`${OIDC_ENABLED_VAR}=true requires ${OIDC_AUDIENCE_VAR} (a value the token "aud" claim must contain)`);
    }
    const jwksUri = env(OIDC_JWKS_URI_VAR);
    return {
        issuer,
        audience,
        jwksUri: jwksUri ? parseHttpUrl(OIDC_JWKS_URI_VAR, jwksUri) : undefined,
        algorithms: parseAlgorithms(env(OIDC_ALGORITHMS_VAR)),
        clockToleranceSeconds: parseClockTolerance(env(OIDC_CLOCK_TOLERANCE_VAR)),
    };
};

/** The issuer's keys could not be obtained: not the caller's fault (503). */
class JwksUnavailableError extends Error {}

const discoverJwksUri = async (issuer: string): Promise<URL> => {
    const response = await fetch(`${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`, {
        headers: { Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    });
    if (!response.ok) {
        throw new Error(`OIDC discovery returned HTTP ${response.status}`);
    }
    const document = (await response.json()) as { issuer?: unknown; jwks_uri?: unknown } | null;
    // OpenID Connect Discovery 1.0, section 4.3.
    if (document?.issuer !== issuer) {
        throw new Error(`OIDC discovery document issuer does not match ${OIDC_ISSUER_VAR}`);
    }
    if (typeof document.jwks_uri !== 'string') {
        throw new Error('OIDC discovery document has no jwks_uri');
    }
    const jwksUri = parseHttpUrl('jwks_uri', document.jwks_uri);
    // An https issuer must not hand out signing keys over plain http.
    if (issuer.startsWith('https:') && jwksUri.protocol !== 'https:') {
        throw new Error('OIDC discovery document advertises a non-https jwks_uri for an https issuer');
    }
    return jwksUri;
};

/**
 * Key resolver for `jwtVerify`. The JWKS location is resolved on first use and
 * cached; a failed discovery is not cached, so the next request retries. jose
 * caches the keys themselves and refetches them on expiry or an unknown `kid`.
 */
const createKeyResolver = (config: OidcConfig): JWTVerifyGetKey => {
    let keySet: Promise<JWTVerifyGetKey> | undefined;

    const loadKeySet = (): Promise<JWTVerifyGetKey> => {
        if (!keySet) {
            keySet = (async () =>
                createRemoteJWKSet(config.jwksUri ?? (await discoverJwksUri(config.issuer))))();
            keySet.catch(() => {
                keySet = undefined;
            });
        }
        return keySet;
    };

    return async (protectedHeader, token) => {
        try {
            return await (await loadKeySet())(protectedHeader, token);
        } catch (err) {
            // The key set loaded but holds no single key for this token.
            if (err instanceof errors.JWKSNoMatchingKey || err instanceof errors.JWKSMultipleMatchingKeys) {
                throw err;
            }
            const reason = err instanceof Error ? err.message : String(err);
            console.error('[Extended API] OIDC signing keys unavailable:', reason);
            throw new JwksUnavailableError(reason);
        }
    };
};

const unauthorized = (res: Response, message: string): void => {
    res.status(401).json({ error: message });
};

export const createOidcAuthMiddleware = (config: OidcConfig): RequestHandler => {
    const getKey = createKeyResolver(config);

    /** Resolves to the claims of a valid access token and rejects otherwise. */
    const verifyAccessToken = async (token: string): Promise<JWTPayload> => {
        const { payload, protectedHeader } = await jwtVerify(token, getKey, {
            issuer: config.issuer,
            audience: config.audience,
            algorithms: config.algorithms,
            clockTolerance: config.clockToleranceSeconds,
            requiredClaims: ['exp', 'sub'],
        });
        const typ: unknown = protectedHeader.typ;
        if (typ !== undefined && !(typeof typ === 'string' && ACCESS_TOKEN_TYP_HEADERS.has(typ.toLowerCase()))) {
            throw new Error('not an access token: typ header');
        }
        // Keycloak marks ID tokens with the claim `typ: "ID"`. `nonce` and
        // `at_hash` are ID token claims (OpenID Connect Core 1.0, section 2 and
        // 3.1.3.6) that access tokens do not carry, which also catches other
        // providers' ID tokens that share the configured audience.
        if (payload.typ === 'ID' || payload.nonce !== undefined || payload.at_hash !== undefined) {
            throw new Error('not an access token: ID token');
        }
        if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
            throw new Error('empty or non-string sub claim');
        }
        return payload;
    };

    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        const token = BEARER_JWT.exec(req.header('authorization')?.trim() ?? '')?.[1];
        if (!token) {
            unauthorized(res, 'Unauthorized: a Bearer access token is required');
            return;
        }

        let claims: JWTPayload;
        try {
            claims = await verifyAccessToken(token);
        } catch (err) {
            // Fixed messages only: nothing from the token is echoed back.
            if (err instanceof JwksUnavailableError) {
                res.status(503).json({ error: 'Service unavailable: cannot obtain the OIDC signing keys' });
                return;
            }
            unauthorized(res, 'Unauthorized: invalid or expired access token');
            return;
        }

        requestContext.run({ token, claims }, () => next());
    };
};
