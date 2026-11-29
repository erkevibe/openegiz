import { t } from '@grafana/i18n';

export const PLUGIN_ID = 'openegiz-app';
export const PLUGIN_BASE_URL = `/a/${PLUGIN_ID}`;
export const APP_TITLE = 'OpenEgiz';
export const APP_SUBTITLE = 'Industrial Digital Twin Platform';

export const DEFAULT_IMAGE_TWIN = `public/plugins/${PLUGIN_ID}/img/default-twin.svg`;

// Labels are functions: t() must run at render time, never at module scope.
export const getInitResources = () => [
  { name: 'policy:/', read: undefined, write: undefined, erasable: false, description: t('policies.resources.policy', 'Will be applied to the policy itself') },
  { name: 'thing:/', read: undefined, write: undefined, erasable: false, description: t('policies.resources.thing', 'Will be applied to all Twins referencing this policy') },
  { name: 'message:/', read: undefined, write: undefined, erasable: false, description: t('policies.resources.message', 'Will be applied to all messages sent to or from Twins referencing this policy') },
];

export const getInitSubjects = () => [
  { subjectIssuer: '{{ request', subject: 'subjectId }}', type: t('policies.resources.creator', 'The creator') },
];

export const enumOptions = {
    FROM_TYPE: 1,
    FROM_ZERO: 0
}

export enum ContentType {
    JSON = 'application/json',
    FORM = 'multipart/form-data'
}

export enum MethodRequest {
    GET = "GET",
    POST = "POST",
    PUT = "PUT",
    PATCH = "PATCH",
    DELETE = "DELETE"
}

export enum TypesOfField {
    ARRAY_TEXT = "array(text)",
    ARRAY_NUMBER = "array(number)",
    ARRAY_BOOLEAN ="array(boolean)",
    TEXT = "text",
    NUMBER = "number",
    BOOLEAN = "boolean",
    FILE = "file"
}

export const getPlaceHolderByType = (type: string) => {
    switch(type){
        case TypesOfField.TEXT:
            return "example"
        case TypesOfField.NUMBER:
            return "0"
        case TypesOfField.BOOLEAN:
            return "example"
        case TypesOfField.ARRAY_TEXT:
            return "text, example, hello"
        case TypesOfField.ARRAY_NUMBER:
            return "3, 4, 2, 1, 9"
        case TypesOfField.ARRAY_BOOLEAN:
            return "true, false, false, true"
        default:
            return ""
    }
}

export const getCreationModeOptions = () => [
  { label: t('things.form.from-scratch', 'From scratch'), value: enumOptions.FROM_ZERO },
  { label: t('things.form.from-type', 'From a Twin Type'), value: enumOptions.FROM_TYPE },
];

export const staticAttributesConst: string[] = [];
export const basicAttributesConst = ['name', 'description', 'image'];
export const restrictedAttributesConst = ['_isType', '_parents', 'type', 'copyOf'];
export const linkAttributes = ['_parents', 'copyOf'];
