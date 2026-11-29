/**
 * Eclipse Ditto Policy operations using supported Ditto HTTP API endpoints only.
 *
 * Eclipse Ditto does not expose a collection-level `GET /api/2/policies` endpoint.
 * To list accessible Policies without coupling to Ditto's private MongoDB journal,
 * we paginate `/api/2/search/things?fields=policyId` and verify any configured
 * default Policy IDs (such as `default:basic_policy`) via `GET /api/2/policies/{id}`.
 */
import { executeGET } from './requests_for_ditto';
import { statusIsCorrect } from './responses';
import { RequestResponse } from '../types';

const DEFAULT_POLICY_IDS_VAR = 'DEFAULT_POLICY_IDS';
const MAX_SEARCH_PAGES = 100;

export const getDefaultPolicyIds = (): string[] =>
    (process.env[DEFAULT_POLICY_IDS_VAR] ?? 'default:basic_policy')
        .split(',')
        .map((id) => id.trim())
        .filter((id) => id.length > 0);

/**
 * List distinct Policy IDs visible through Ditto's supported HTTP API:
 * - all `policyId` values referenced by accessible Things (Twins and Twin Types)
 * - any configured default Policy IDs that exist in Ditto's Policies API
 */
export const listPolicyIds = async (): Promise<RequestResponse> => {
    const policyIds = new Set<string>();
    let cursor: string | undefined;
    let truncated = false;

    for (let page = 0; page < MAX_SEARCH_PAGES; page++) {
        const option = cursor
            ? `size(200),cursor(${encodeURIComponent(cursor)})`
            : 'size(200)';
        const res = await executeGET(`/search/things?fields=policyId&option=${option}`);
        if (!statusIsCorrect(res.status)) {
            return res;
        }

        const payload = res.message;
        const items: Array<{ policyId?: string }> = Array.isArray(payload)
            ? payload
            : Array.isArray(payload?.items)
                ? payload.items
                : [];

        for (const item of items) {
            if (typeof item?.policyId === 'string' && item.policyId.length > 0) {
                policyIds.add(item.policyId);
            }
        }

        if (payload && typeof payload === 'object' && typeof payload.cursor === 'string' && payload.cursor.length > 0) {
            cursor = payload.cursor;
            if (page === MAX_SEARCH_PAGES - 1) {
                truncated = true;
            }
        } else {
            break;
        }
    }

    if (truncated) {
        return {
            status: 500,
            message: 'Policy listing incomplete: Ditto search exceeded maximum page limit',
        };
    }

    for (const defaultId of getDefaultPolicyIds()) {
        if (policyIds.has(defaultId)) {
            continue;
        }
        const res = await executeGET(`/policies/${encodeURIComponent(defaultId)}`);
        if (statusIsCorrect(res.status)) {
            policyIds.add(defaultId);
        } else if (res.status !== 404 && res.status !== 403) {
            return res;
        }
    }

    return {
        status: 200,
        message: Array.from(policyIds).sort(),
    };
};

/**
 * Retrieve a single Policy document from Ditto's supported Policies API.
 */
export const getPolicyById = async (policyId: string): Promise<RequestResponse> => {
    return await executeGET(`/policies/${encodeURIComponent(policyId)}`);
};
