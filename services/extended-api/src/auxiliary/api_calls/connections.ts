// IMPORTS
// ------------------------------------------------------------------------
import {
    executePOST_DEVOPS,
    executeGET_DEVOPS,
    executePOSTTextPlain_DEVOPS,
    executeDELETE_DEVOPS,
} from './requests_for_ditto';
import { queryConnection } from './queries';

// REQUESTS
// ------------------------------------------------------------------------

export const postConnections = async (body: any): Promise<any> => {
    return await executePOST_DEVOPS(queryConnection, body);
};

export const getAllConnectionId = async (): Promise<any> => {
    const response = await executeGET_DEVOPS('/connections');

    if (response !== undefined && response.status == 200) {
        return {
            status: 200,
            message: response.message.map((connection: any) => {
                return {
                    id: connection['id'],
                    name: connection['name'],
                };
            }),
        };
    } else {
        return response;
    }
};

export const getConnectionById = async (connectionId: string): Promise<any> => {
    return await executeGET_DEVOPS('/connections/' + encodeURIComponent(connectionId));
};

export const closeConnection = async (connectionId: string): Promise<any> => {
    return await executePOSTTextPlain_DEVOPS(
        '/connections/' + encodeURIComponent(connectionId) + '/command',
        'connectivity.commands:closeConnection'
    );
};

export const openConnection = async (connectionId: string): Promise<any> => {
    return await executePOSTTextPlain_DEVOPS(
        '/connections/' + encodeURIComponent(connectionId) + '/command',
        'connectivity.commands:openConnection'
    );
};

export const deleteConnection = async (connectionId: string): Promise<any> => {
    return await executeDELETE_DEVOPS('/connections/' + encodeURIComponent(connectionId));
};
