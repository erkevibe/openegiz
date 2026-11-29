import { config, getBackendSrv } from "@grafana/runtime";
import { lastValueFrom } from "rxjs";
import { PLUGIN_ID } from "utils/data/consts";

const SHARED_PROXY = `api/plugin-proxy/${PLUGIN_ID}`;

export interface ProxySettings {
    authMode?: string;
    identityDatasourceUid?: string;
}

export let PROXY_EXTENDED_URL = `${SHARED_PROXY}/extended/api`;
export let PROXY_DITTO_URL = `${SHARED_PROXY}/ditto/api/2`;
export let PROXY_DEVOPS_URL = `${SHARED_PROXY}/dittodevops/api/2`;
// The identity proxy buffers responses, so Per-User OIDC Auth Mode has no SSE.
let LIVE_STREAM_SUPPORTED = true;

export function configureProxyRoutes(jsonData?: ProxySettings) {
    if (jsonData?.authMode === 'oidc') {
        const uid = encodeURIComponent(jsonData.identityDatasourceUid || 'openegiz-identity');
        const resources = `api/datasources/uid/${uid}/resources`;
        PROXY_EXTENDED_URL = `${resources}/extended/api`;
        PROXY_DITTO_URL = `${resources}/ditto/api/2`;
        PROXY_DEVOPS_URL = `${resources}/devops/api/2`;
        LIVE_STREAM_SUPPORTED = false;
    } else {
        PROXY_EXTENDED_URL = `${SHARED_PROXY}/extended/api`;
        PROXY_DITTO_URL = `${SHARED_PROXY}/ditto/api/2`;
        PROXY_DEVOPS_URL = `${SHARED_PROXY}/dittodevops/api/2`;
        LIVE_STREAM_SUPPORTED = true;
    }
}

// --- Helper Wrapper ---
export async function fetchFromGrafanaProxy(url: string, options: any) {
    const responseObservable = getBackendSrv().fetch<any>({
        url: url,
        showErrorAlert: false,
        ...options
    });
    const result = await lastValueFrom(responseObservable);
    return result.data;
}

// SSE URL for a Twin's live state stream (used by the live update subscription),
// or null when the active Auth Mode cannot stream; the caller then polls.
export const getDittoSseUrl = (thingId: string): string | null => {
    if (!LIVE_STREAM_SUPPORTED) {
        return null;
    }
    const base = (config.appSubUrl ?? '').replace(/\/+$/, '');
    return `${base}/api/plugin-proxy/${PLUGIN_ID}/ditto/api/2/things?ids=${encodeURIComponent(thingId)}`;
}
