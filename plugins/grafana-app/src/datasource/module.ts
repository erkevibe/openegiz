import { DataQuery, DataSourcePlugin } from '@grafana/data';
import { DataSourceWithBackend } from '@grafana/runtime';
import { ConfigEditor, IdentityOptions } from './ConfigEditor';

class IdentityDataSource extends DataSourceWithBackend<DataQuery, IdentityOptions> {}

export const plugin = new DataSourcePlugin(IdentityDataSource).setConfigEditor(ConfigEditor);
