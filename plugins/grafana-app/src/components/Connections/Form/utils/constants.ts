// src/components/Connections/Form/utils/constants.ts
import { t } from '@grafana/i18n';
import { ConnectionData, SourceData, TargetData, PayloadMapping, SSLData } from 'utils/interfaces/connections';
import defaultOtherConnection from '../../../../utils/default/defaultOtherConnection.json';
import { Protocols } from '../ConnectionForm.types';

// Texts are functions: t() must run at render time, never at module scope.
export const getInvalidMsg = () =>
  t('connections.form.invalid-id', 'Blank spaces and uppercase letters are not allowed');
export const initMapper =
  "function mapToDittoProtocolMsg(headers, textPayload, bytePayload, contentType) {\r\n\tconst jsonData = JSON.parse(textPayload);\r\n\tconst namespace = 'test';\r\n\tconst name = jsonData.id;\r\n\tconst value = jsonData.value;\r\n\theaders = Object.assign(headers, { 'Content-Type': 'application/merge-patch+json' });\r\n\r\n\tconst feature = {\r\n\t\thumidity: {\r\n\t\t\tproperties: {\r\n\t\t\t\tvalue: value\r\n\t\t\t}\r\n\t\t}\r\n\t};\r\n\t\r\n\treturn Ditto.buildDittoProtocolMsg(\r\n\t\tnamespace,\r\n\t\tname,\r\n\t\t'things',\r\n\t\t'twin',\r\n\t\t'commands',\r\n\t\t'merge',\r\n\t\t'/features',\r\n\t\theaders,\r\n\t\tfeature\r\n\t);\r\n}";
export const getRequirementsMapper = () =>
  t('connections.form.mapper.requirements', 'The mapping function must always have the name mapToDittoProtocolMsg and the specified parameters. In addition, it must return an object or a list of objects built with Ditto.buildDittoProtocolMsg. It uses the Rhino JavaScript engine, double quotes are not allowed and semicolons are mandatory.');
export const getRememberPayload = () =>
  t('connections.form.mapper.remember', 'If you have defined a custom payload mapping, please ensure you select its ID below.');
export const getDescriptionExample = () =>
  t('connections.form.mapper.example', 'The code shown is an example for a mapper that updates the “humidity” feature for Twins of the namespace "test". For example, a message {{message}} would update the “humidity” feature of the Twin test:twin to 2.', { message: '{ "id": "twin", "value": 5 }', interpolation: { escapeValue: false } });

export const initProtocol = { label: Protocols.MQTT5, value: Protocols.MQTT5 };
export const getProtocolOptions = () => [
  initProtocol,
  { label: t('connections.form.protocol-others', 'Others'), value: Protocols.OTHERS },
];
export const initQoS = { label: '1', value: 1 };
export const initMapping = { label: 'Ditto protocol', value: 'Ditto' };

export const initJSmapping: PayloadMapping = { id: '', code: initMapper };
export const initSource: SourceData = {
  addresses: '',
  authorizationContext: 'nginx:ditto',
  qos: initQoS,
  payloadMapping: initMapping,
  others: '',
};
export const initTarget: TargetData = {
  address: '',
  topics: '_/_/things/twin/events,_/_/things/live/messages',
  authorizationContext: 'nginx:ditto',
  qos: initQoS,
  payloadMapping: initMapping,
  others: '',
};
export const initSSLData: SSLData = { ca: '', cert: '', key: '' };
export const initConnectionData: ConnectionData = {
  id: '',
  uri: '',
  ssl: false,
  hasAuth: false,
  initStatus: true,
  payloadMapping: [],
  sources: [],
  targets: [],
  sslData: initSSLData,
};

export const keys = {
  id: 'id',
  uri: 'uri',
  ssl: 'ssl',
  initStatus: 'initStatus',
  payloadMapping: 'payloadMapping',
  sources: 'sources',
  targets: 'targets',
  sslData: 'sslData',
  others: 'others',
  qos: 'qos',
  ca: 'ca',
  cert: 'cert',
  key: 'key',
};

export { defaultOtherConnection };
