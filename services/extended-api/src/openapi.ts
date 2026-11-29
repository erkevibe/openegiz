/**
 * Versioned OpenAPI 3.0.3 contract for the OpenEgiz Extended API (v1).
 */
export const OPENAPI_VERSION = '2.1.0';

export const buildOpenApiSpec = (serverUrl: string = '/api/v1') => ({
    openapi: '3.0.3',
    info: {
        title: 'OpenEgiz Extended API',
        version: OPENAPI_VERSION,
        description:
            'Aggregated Twin, Twin Type, Policy, and Connectivity operations on top of Eclipse Ditto. ' +
            'Legacy /api/* paths remain available for Grafana Plugin Bundle proxy compatibility.',
        license: {
            name: 'ISC AND MIT',
        },
    },
    servers: [
        {
            url: serverUrl,
            description: 'Versioned v1 API base path',
        },
    ],
    tags: [
        { name: 'System', description: 'Service health and API specification' },
        { name: 'Twins', description: 'Digital Twin lifecycle and parent-child composition' },
        { name: 'Types', description: 'Reusable Twin Type templates and instantiation' },
        { name: 'Policies', description: 'Access-control Policy discovery via Ditto HTTP API' },
        { name: 'Connections', description: 'Eclipse Ditto connectivity management' },
    ],
    components: {
        securitySchemes: {
            bearerAuth: {
                type: 'http',
                scheme: 'bearer',
                bearerFormat: 'JWT',
                description:
                    'With OIDC_ENABLED=true (Per-User OIDC Auth Mode): the caller\'s OIDC access token, ' +
                    'required on every operation except /health and the Connections operations, and forwarded ' +
                    'to Eclipse Ditto so that Policies apply per user. A missing or invalid token gets 401; ' +
                    '503 means the issuer\'s signing keys cannot be obtained. With OIDC_ENABLED unset and ' +
                    'AUTH_ENABLED=true: the shared AUTH_TOKEN.',
            },
            basicAuth: {
                type: 'http',
                scheme: 'basic',
            },
        },
        schemas: {
            DittoFeature: {
                type: 'object',
                properties: {
                    properties: {
                        type: 'object',
                        additionalProperties: true,
                    },
                    desiredProperties: {
                        type: 'object',
                        additionalProperties: true,
                    },
                },
                additionalProperties: true,
            },
            Twin: {
                type: 'object',
                properties: {
                    thingId: { type: 'string', example: 'openegiz:pump-01' },
                    policyId: { type: 'string', example: 'default:basic_policy' },
                    definition: { type: 'string' },
                    attributes: {
                        type: 'object',
                        additionalProperties: true,
                    },
                    features: {
                        type: 'object',
                        additionalProperties: { $ref: '#/components/schemas/DittoFeature' },
                    },
                },
                additionalProperties: true,
            },
            TwinType: {
                allOf: [{ $ref: '#/components/schemas/Twin' }],
            },
            Policy: {
                type: 'object',
                properties: {
                    policyId: { type: 'string', example: 'default:basic_policy' },
                    entries: {
                        type: 'object',
                        additionalProperties: true,
                    },
                },
                additionalProperties: true,
            },
            ConnectionSummary: {
                type: 'object',
                properties: {
                    id: { type: 'string', example: 'mosquitto-source-connection' },
                    name: { type: 'string', example: 'mosquitto-source-connection' },
                },
                required: ['id'],
            },
            ErrorResponse: {
                oneOf: [
                    { type: 'string' },
                    {
                        type: 'object',
                        properties: {
                            error: { type: 'string' },
                            message: { type: 'string' },
                            status: { type: 'integer' },
                        },
                        additionalProperties: true,
                    },
                ],
            },
        },
        parameters: {
            TwinId: {
                name: 'twinId',
                in: 'path',
                required: true,
                schema: { type: 'string' },
                description: 'Namespaced Twin identifier (e.g. openegiz:pump-01)',
            },
            TypeId: {
                name: 'typeId',
                in: 'path',
                required: true,
                schema: { type: 'string' },
                description: 'Namespaced Twin Type identifier (e.g. openegiz:pump-type)',
            },
            PolicyId: {
                name: 'policyId',
                in: 'path',
                required: true,
                schema: { type: 'string' },
                description: 'Namespaced Policy identifier (e.g. default:basic_policy)',
            },
            ConnectionId: {
                name: 'connectionId',
                in: 'path',
                required: true,
                schema: { type: 'string' },
            },
            DittoOption: {
                name: 'option',
                in: 'query',
                required: false,
                schema: { type: 'string' },
                description: 'Eclipse Ditto search option (e.g. size(50), cursor(...))',
            },
        },
    },
    security: [{ bearerAuth: [] }, { basicAuth: [] }],
    paths: {
        '/openapi.json': {
            get: {
                tags: ['System'],
                summary: 'Get OpenAPI 3.0.3 specification for Extended API v1',
                operationId: 'getOpenApiSpec',
                responses: {
                    '200': {
                        description: 'OpenAPI 3.0.3 JSON document',
                        content: { 'application/json': { schema: { type: 'object' } } },
                    },
                },
            },
        },
        '/twins': {
            get: {
                tags: ['Twins'],
                summary: 'List root Twins (Twins without a parent)',
                operationId: 'listRootTwins',
                parameters: [{ $ref: '#/components/parameters/DittoOption' }],
                responses: {
                    '200': {
                        description: 'Array of root Twins or paginated items object',
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'array',
                                    items: { $ref: '#/components/schemas/Twin' },
                                },
                            },
                        },
                    },
                },
            },
            post: {
                tags: ['Twins'],
                summary: 'Create a Twin with an auto-generated ID',
                operationId: 'createTwinAutoId',
                requestBody: {
                    required: true,
                    content: {
                        'application/json': { schema: { $ref: '#/components/schemas/Twin' } },
                    },
                },
                responses: {
                    '201': {
                        description: 'Twin created',
                        content: { 'application/json': { schema: { $ref: '#/components/schemas/Twin' } } },
                    },
                    '400': { description: 'Invalid request body' },
                },
            },
        },
        '/twins/fix': {
            put: {
                tags: ['Twins'],
                summary: 'Repair dangling parent references across Twins',
                operationId: 'fixTwinsComposition',
                responses: {
                    '200': { description: 'Compositionality check completed' },
                },
            },
        },
        '/twins/{twinId}': {
            parameters: [{ $ref: '#/components/parameters/TwinId' }],
            get: {
                tags: ['Twins'],
                summary: 'Retrieve a Twin by ID',
                operationId: 'getTwin',
                responses: {
                    '200': {
                        description: 'Twin document',
                        content: { 'application/json': { schema: { $ref: '#/components/schemas/Twin' } } },
                    },
                    '404': { description: 'Twin not found' },
                },
            },
            put: {
                tags: ['Twins'],
                summary: 'Create or replace a Twin by ID',
                operationId: 'putTwin',
                requestBody: {
                    required: true,
                    content: {
                        'application/json': { schema: { $ref: '#/components/schemas/Twin' } },
                    },
                },
                responses: {
                    '201': { description: 'Twin created' },
                    '204': { description: 'Twin updated' },
                },
            },
            patch: {
                tags: ['Twins'],
                summary: 'Merge-patch a Twin by ID',
                operationId: 'patchTwin',
                requestBody: {
                    required: true,
                    content: {
                        'application/json': { schema: { $ref: '#/components/schemas/Twin' } },
                    },
                },
                responses: {
                    '201': { description: 'Twin created' },
                    '204': { description: 'Twin patched' },
                },
            },
            delete: {
                tags: ['Twins'],
                summary: 'Delete a Twin without deleting its children',
                operationId: 'deleteTwin',
                responses: {
                    '200': { description: 'Twin deleted' },
                    '404': { description: 'Twin not found' },
                },
            },
        },
        '/twins/{twinId}/children': {
            parameters: [{ $ref: '#/components/parameters/TwinId' }],
            get: {
                tags: ['Twins'],
                summary: 'List child Twins of a parent Twin',
                operationId: 'getTwinChildren',
                parameters: [{ $ref: '#/components/parameters/DittoOption' }],
                responses: {
                    '200': {
                        description: 'Child Twins',
                        content: {
                            'application/json': {
                                schema: { type: 'array', items: { $ref: '#/components/schemas/Twin' } },
                            },
                        },
                    },
                },
            },
            delete: {
                tags: ['Twins'],
                summary: 'Delete a Twin and all of its descendants',
                operationId: 'deleteTwinWithChildren',
                responses: {
                    '200': { description: 'Twin and descendants deleted' },
                },
            },
        },
        '/twins/{twinId}/children/{childId}': {
            put: {
                tags: ['Twins'],
                summary: 'Create or link a child Twin under a parent Twin',
                operationId: 'putTwinChild',
                parameters: [
                    { $ref: '#/components/parameters/TwinId' },
                    { name: 'childId', in: 'path', required: true, schema: { type: 'string' } },
                ],
                requestBody: {
                    required: false,
                    content: { 'application/json': { schema: { $ref: '#/components/schemas/Twin' } } },
                },
                responses: {
                    '200': { description: 'Child linked' },
                    '201': { description: 'Child created and linked' },
                    '204': { description: 'Child updated and linked' },
                },
            },
        },
        '/twins/{twinId}/children/unlink': {
            patch: {
                tags: ['Twins'],
                summary: 'Unlink all child Twins from a parent Twin',
                operationId: 'unlinkTwinChildren',
                parameters: [{ $ref: '#/components/parameters/TwinId' }],
                responses: { '200': { description: 'Children unlinked' } },
            },
        },
        '/twins/{twinId}/parent': {
            get: {
                tags: ['Twins'],
                summary: 'Get parent reference of a Twin',
                operationId: 'getTwinParent',
                parameters: [{ $ref: '#/components/parameters/TwinId' }],
                responses: { '200': { description: 'Parent Twin ID' } },
            },
        },
        '/twins/{twinId}/parent/unlink': {
            patch: {
                tags: ['Twins'],
                summary: 'Unlink a Twin from its parent',
                operationId: 'unlinkTwinParent',
                parameters: [{ $ref: '#/components/parameters/TwinId' }],
                responses: { '200': { description: 'Parent unlinked' } },
            },
        },
        '/twins/{twinId}/duplicate/{copyId}': {
            post: {
                tags: ['Twins'],
                summary: 'Duplicate a Twin (and its children) under a new ID',
                operationId: 'duplicateTwin',
                parameters: [
                    { $ref: '#/components/parameters/TwinId' },
                    { name: 'copyId', in: 'path', required: true, schema: { type: 'string' } },
                ],
                requestBody: {
                    required: false,
                    content: { 'application/json': { schema: { $ref: '#/components/schemas/Twin' } } },
                },
                responses: { '200': { description: 'Twin duplicated' } },
            },
        },
        '/types': {
            get: {
                tags: ['Types'],
                summary: 'List root Twin Types',
                operationId: 'listRootTypes',
                parameters: [{ $ref: '#/components/parameters/DittoOption' }],
                responses: {
                    '200': {
                        description: 'Array of root Twin Types',
                        content: {
                            'application/json': {
                                schema: { type: 'array', items: { $ref: '#/components/schemas/TwinType' } },
                            },
                        },
                    },
                },
            },
            post: {
                tags: ['Types'],
                summary: 'Create a Twin Type with an auto-generated ID',
                operationId: 'createTypeAutoId',
                requestBody: {
                    required: true,
                    content: { 'application/json': { schema: { $ref: '#/components/schemas/TwinType' } } },
                },
                responses: { '201': { description: 'Twin Type created' } },
            },
        },
        '/types/all': {
            get: {
                tags: ['Types'],
                summary: 'List all Twin Types (including nested child types)',
                operationId: 'listAllTypes',
                parameters: [{ $ref: '#/components/parameters/DittoOption' }],
                responses: {
                    '200': {
                        description: 'Array of all Twin Types',
                        content: {
                            'application/json': {
                                schema: { type: 'array', items: { $ref: '#/components/schemas/TwinType' } },
                            },
                        },
                    },
                },
            },
        },
        '/types/fix': {
            put: {
                tags: ['Types'],
                summary: 'Repair dangling parent references across Twin Types',
                operationId: 'fixTypesComposition',
                responses: { '200': { description: 'Compositionality check completed' } },
            },
        },
        '/types/{typeId}': {
            parameters: [{ $ref: '#/components/parameters/TypeId' }],
            get: {
                tags: ['Types'],
                summary: 'Retrieve a Twin Type by ID',
                operationId: 'getType',
                responses: {
                    '200': {
                        description: 'Twin Type document',
                        content: { 'application/json': { schema: { $ref: '#/components/schemas/TwinType' } } },
                    },
                    '404': { description: 'Twin Type not found' },
                },
            },
            put: {
                tags: ['Types'],
                summary: 'Create or replace a Twin Type by ID',
                operationId: 'putType',
                requestBody: {
                    required: true,
                    content: { 'application/json': { schema: { $ref: '#/components/schemas/TwinType' } } },
                },
                responses: {
                    '201': { description: 'Twin Type created' },
                    '204': { description: 'Twin Type updated' },
                },
            },
            patch: {
                tags: ['Types'],
                summary: 'Merge-patch a Twin Type by ID',
                operationId: 'patchType',
                requestBody: {
                    required: true,
                    content: { 'application/json': { schema: { $ref: '#/components/schemas/TwinType' } } },
                },
                responses: {
                    '201': { description: 'Twin Type created' },
                    '204': { description: 'Twin Type patched' },
                },
            },
            delete: {
                tags: ['Types'],
                summary: 'Delete a Twin Type',
                operationId: 'deleteType',
                responses: { '200': { description: 'Twin Type deleted' } },
            },
        },
        '/types/{typeId}/children': {
            get: {
                tags: ['Types'],
                summary: 'List child Twin Types',
                operationId: 'getTypeChildren',
                parameters: [
                    { $ref: '#/components/parameters/TypeId' },
                    { $ref: '#/components/parameters/DittoOption' },
                ],
                responses: { '200': { description: 'Child Twin Types' } },
            },
        },
        '/types/{typeId}/children/{childId}/{numChild}': {
            put: {
                tags: ['Types'],
                summary: 'Link a child Twin Type with multiplicity',
                operationId: 'putTypeChild',
                parameters: [
                    { $ref: '#/components/parameters/TypeId' },
                    { name: 'childId', in: 'path', required: true, schema: { type: 'string' } },
                    { name: 'numChild', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
                ],
                requestBody: {
                    required: false,
                    content: { 'application/json': { schema: { $ref: '#/components/schemas/TwinType' } } },
                },
                responses: { '200': { description: 'Child Twin Type linked' } },
            },
        },
        '/types/{typeId}/children/{childId}/unlink': {
            patch: {
                tags: ['Types'],
                summary: 'Unlink a specific child Twin Type',
                operationId: 'unlinkTypeChild',
                parameters: [
                    { $ref: '#/components/parameters/TypeId' },
                    { name: 'childId', in: 'path', required: true, schema: { type: 'string' } },
                ],
                responses: { '200': { description: 'Child Twin Type unlinked' } },
            },
        },
        '/types/{typeId}/children/unlink': {
            patch: {
                tags: ['Types'],
                summary: 'Unlink all child Twin Types',
                operationId: 'unlinkAllTypeChildren',
                parameters: [{ $ref: '#/components/parameters/TypeId' }],
                responses: { '200': { description: 'All child Twin Types unlinked' } },
            },
        },
        '/types/{typeId}/parent': {
            get: {
                tags: ['Types'],
                summary: 'Get parent Twin Types map',
                operationId: 'getTypeParents',
                parameters: [{ $ref: '#/components/parameters/TypeId' }],
                responses: { '200': { description: 'Parent Twin Types' } },
            },
        },
        '/types/{typeId}/parent/unlink': {
            patch: {
                tags: ['Types'],
                summary: 'Unlink a Twin Type from all its parents',
                operationId: 'unlinkAllTypeParents',
                parameters: [{ $ref: '#/components/parameters/TypeId' }],
                responses: { '200': { description: 'Parents unlinked' } },
            },
        },
        '/types/{typeId}/create/{twinId}': {
            post: {
                tags: ['Types'],
                summary: 'Instantiate a Twin (and child Twins) from a Twin Type',
                operationId: 'createTwinFromType',
                parameters: [
                    { $ref: '#/components/parameters/TypeId' },
                    { name: 'twinId', in: 'path', required: true, schema: { type: 'string' } },
                ],
                requestBody: {
                    required: false,
                    content: { 'application/json': { schema: { $ref: '#/components/schemas/Twin' } } },
                },
                responses: { '200': { description: 'Twin instantiated from Twin Type' } },
            },
        },
        '/policies': {
            get: {
                tags: ['Policies'],
                summary: 'List accessible Policy IDs via Eclipse Ditto HTTP API',
                operationId: 'listPolicies',
                responses: {
                    '200': {
                        description: 'Sorted list of accessible Policy IDs',
                        content: {
                            'application/json': {
                                schema: { type: 'array', items: { type: 'string' } },
                            },
                        },
                    },
                },
            },
        },
        '/policies/{policyId}': {
            parameters: [{ $ref: '#/components/parameters/PolicyId' }],
            get: {
                tags: ['Policies'],
                summary: 'Retrieve a Policy document by ID',
                operationId: 'getPolicy',
                responses: {
                    '200': {
                        description: 'Policy document',
                        content: { 'application/json': { schema: { $ref: '#/components/schemas/Policy' } } },
                    },
                    '404': { description: 'Policy not found' },
                },
            },
        },
        '/connections': {
            get: {
                tags: ['Connections'],
                security: [{ basicAuth: [] }],
                summary: 'List Eclipse Ditto connection IDs and names',
                operationId: 'listConnections',
                responses: {
                    '200': {
                        description: 'Connection summaries',
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'array',
                                    items: { $ref: '#/components/schemas/ConnectionSummary' },
                                },
                            },
                        },
                    },
                },
            },
            post: {
                tags: ['Connections'],
                security: [{ basicAuth: [] }],
                summary: 'Submit a Ditto connectivity piggyback command',
                operationId: 'postConnectionCommand',
                requestBody: {
                    required: true,
                    content: { 'application/json': { schema: { type: 'object' } } },
                },
                responses: { '200': { description: 'Command accepted' } },
            },
        },
        '/connections/{connectionId}': {
            parameters: [{ $ref: '#/components/parameters/ConnectionId' }],
            get: {
                tags: ['Connections'],
                security: [{ basicAuth: [] }],
                summary: 'Retrieve a connection by ID',
                operationId: 'getConnection',
                responses: { '200': { description: 'Connection configuration' } },
            },
            delete: {
                tags: ['Connections'],
                security: [{ basicAuth: [] }],
                summary: 'Delete a connection by ID',
                operationId: 'deleteConnection',
                responses: { '204': { description: 'Connection deleted' } },
            },
        },
        '/connections/{connectionId}/open': {
            post: {
                tags: ['Connections'],
                security: [{ basicAuth: [] }],
                summary: 'Open a connection',
                operationId: 'openConnection',
                parameters: [{ $ref: '#/components/parameters/ConnectionId' }],
                responses: { '200': { description: 'Connection opened' } },
            },
        },
        '/connections/{connectionId}/close': {
            post: {
                tags: ['Connections'],
                security: [{ basicAuth: [] }],
                summary: 'Close a connection',
                operationId: 'closeConnection',
                parameters: [{ $ref: '#/components/parameters/ConnectionId' }],
                responses: { '200': { description: 'Connection closed' } },
            },
        },
    },
});
