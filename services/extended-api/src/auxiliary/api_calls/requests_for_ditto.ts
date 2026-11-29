/**
 * @fileoverview Execute requests in Eclipse Ditto
 * @author Julia Robles <juliarobles@uma.es>
*/

import axios, { AxiosResponse } from 'axios';
import { RequestResponse } from '../types';
import { getOidcRequestContext, isOidcEnabled } from '../../middleware/oidc';

const tokenAPI: string = Buffer.from(`${process.env.DITTO_USERNAME_API}:${process.env.DITTO_PASSWORD_API}`, 'utf8').toString('base64')
const tokenDevops: string = Buffer.from(`${process.env.DITTO_USERNAME_DEVOPS}:${process.env.DITTO_PASSWORD_DEVOPS}`, 'utf8').toString('base64')

const pathAPI: string = "/api/2"
const all_logs = process.env.ALL_LOGS == 'true'


enum Method {
    GET = "GET",
    POST = "POST",
    PUT = "PUT",
    PATCH = "PATCH",
    DELETE = "DELETE"
}

const getFunction = (method: Method) => {
    switch (method) {
        case Method.POST:
            return axios.post
        case Method.PUT:
            return axios.put
        case Method.PATCH:
            return axios.patch
        case Method.DELETE:
            return axios.delete
        default:
            return axios.get
    }
}

/**
 * Authorization header for Twin, Twin Type and Policy calls. In OIDC mode this
 * is the caller's own access token, or undefined when there is no verified
 * caller; the shared API credential is never a fallback there (ADR-0010).
 */
const apiAuthorization = (): string | undefined => {
    const caller = getOidcRequestContext()
    if (caller) return `Bearer ${caller.token}`
    return isOidcEnabled() ? undefined : `Basic ${tokenAPI}`
}

/** Connection administration uses the devops credential in both Auth Modes. */
const devopsAuthorization = (): string => `Basic ${tokenDevops}`

// A new object per call: callers mutate the responses they receive.
const noCallerResponse = (): RequestResponse => ({
    status: 401,
    message: "Unauthorized: no verified caller token for this request to Eclipse Ditto"
})

// A redirect must not carry a caller's token to another location.
const redirectPolicy = (): { maxRedirects?: number } => (isOidcEnabled() ? { maxRedirects: 0 } : {})

const executeRequestWithoutData = async (method: Method, authorization: string | undefined, path: string = ""): Promise<RequestResponse> => {
    if (!authorization) return noCallerResponse()
    if(all_logs) console.log("[Request execution in Eclipse Ditto] WITHOUT DATA. " + method.toString() + " " + path)
    try {
        const response = await getFunction(method)(
            process.env.DITTO_URI_THINGS + path,
            {
                ...redirectPolicy(),
                headers: {
                    'Authorization': authorization,
                    'Accept': 'application/json'
                }
            }
        )
        if(all_logs) console.log('[Request execution in Eclipse Ditto] Response data: \n', JSON.stringify(response.data))
        return {
            status: response.status,
            message: response.data
        }
    } catch (err: any) {
        if(all_logs) console.log("[Request execution in Eclipse Ditto] ERROR")
        if (err.response) {
            if(all_logs) console.log(err.response.data);
            return {
                status: err.response.status,
                message: err.response.data
            }
        } else if (err.request) {
            // Never log err.request (contains Authorization Basic credentials).
            console.error('[Request execution in Eclipse Ditto] No response received:', err.code || err.message);
            return {
                status: 500,
                message: "The request to Eclipse Ditto was made but no response was received"
            }
        } else {
            console.error('[Request execution in Eclipse Ditto] Request setup error:', err.message);
            return {
                status: 500,
                message: "Something happened in setting up the request"
            }
        }
    }
};

const executeRequestWithData = async (method: Method, authorization: string | undefined, path: string = "", data: any = {}, contentType: any = "application/json", extraHeaders: Record<string, string> = {}): Promise<RequestResponse> => {
    if (!authorization) return noCallerResponse()
    if(all_logs) console.log("[Request execution in Eclipse Ditto] WITH DATA. " + method.toString() + " " + path)
    try {
        const response = await getFunction(method)(
            process.env.DITTO_URI_THINGS + path,
            data,
            {
                ...redirectPolicy(),
                headers: {
                    'Content-Type': contentType + "; charset=utf-8",
                    'Accept': 'application/json',
                    ...extraHeaders,
                    'Authorization': authorization
                }
            }
        )
        if(all_logs) console.log('[Request execution in Eclipse Ditto] Response data: \n', JSON.stringify(response.data))
        return {
            status: response.status,
            message: response.data
        }
    } catch (err: any) {
        if(all_logs) console.log("[Request execution in Eclipse Ditto] ERROR")
        if (err.response) {
            if(all_logs) console.log(err.response.data);
            return {
                status: err.response.status,
                message: err.response.data
            }
        } else if (err.request) {
            // Never log err.request (contains Authorization Basic credentials).
            console.error('[Request execution in Eclipse Ditto] No response received:', err.code || err.message);
            return {
                status: 500,
                message: "The request to Eclipse Ditto was made but no response was received"
            }
        } else {
            console.error('[Request execution in Eclipse Ditto] Request setup error:', err.message);
            return {
                status: 500,
                message: "Something happened in setting up the request"
            }
        }
    }
};

export const executePOST = async (path: string = "", data: any = {}): Promise<RequestResponse> => {
    return await executeRequestWithData(Method.POST, apiAuthorization(), pathAPI + path, data = data);
};

export const executePOSTTextPlain = async (path: string = "", data: any): Promise<RequestResponse> => {
    return await executeRequestWithData(Method.POST, apiAuthorization(), (pathAPI + path), data, "text/plain")
};

export const executePUT = async (path: string = "", data: any = {}, extraHeaders: Record<string, string> = {}): Promise<RequestResponse> => {
    return await executeRequestWithData(Method.PUT, apiAuthorization(), pathAPI + path, data, "application/json", extraHeaders)
}

export const executePATCH = async (path: string = "", data: any = {}): Promise<RequestResponse> => {
    return await executeRequestWithData(Method.PATCH, apiAuthorization(), pathAPI + path, data, "application/merge-patch+json")
}

export const executeGET = async (path: string = ""): Promise<RequestResponse> => {
    return await executeRequestWithoutData(Method.GET, apiAuthorization(), pathAPI + path)
}

export const executeDELETE = async (path: string = ""): Promise<RequestResponse> => {
    return await executeRequestWithoutData(Method.DELETE, apiAuthorization(), pathAPI + path)
}

export const executePOST_DEVOPS = async (path: string = "", data: any = {}): Promise<RequestResponse> => {
    return await executeRequestWithData(Method.POST, devopsAuthorization(), path, data)
}

export const executeGET_DEVOPS = async (path: string = ""): Promise<RequestResponse> => {
    return await executeRequestWithoutData(Method.GET, devopsAuthorization(), pathAPI + path)
}

export const executePOSTTextPlain_DEVOPS = async (path: string = "", data: any): Promise<RequestResponse> => {
    return await executeRequestWithData(Method.POST, devopsAuthorization(), pathAPI + path, data, "text/plain")
}

export const executeDELETE_DEVOPS = async (path: string = ""): Promise<RequestResponse> => {
    return await executeRequestWithoutData(Method.DELETE, devopsAuthorization(), pathAPI + path)
}