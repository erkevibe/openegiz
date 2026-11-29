/**
 * Pure helpers for the guided Twin Type -> Twin creation wizard.
 *
 * Everything here is side-effect free, so the ID rules, the value typing and the
 * creation plan can be unit-tested without Grafana or the Extended API.
 */
import { restrictedAttributesConst } from 'utils/data/consts';
import { IDittoThing, IDittoThingData } from 'utils/interfaces/dittoThing';

// --- Thing ID rules ---------------------------------------------------------

export const NAMESPACE_PATTERN = /^[a-zA-Z]\w*(?:\.[a-zA-Z]\w*)*$/;
export const NAME_MAX_LENGTH = 256;
// Besides Ditto's own rules, reject characters the app's services do not
// URL-encode (the Twin page could not load such a Twin) and whitespace.
const FORBIDDEN_IN_NAME = /[/?#%\s\u0000-\u001F\u007F-\u009F]/;

export type NamespaceProblem = 'required' | 'invalid';
export type NameProblem = 'required' | 'too-long' | 'invalid';

export interface ThingIdProblems {
  namespace?: NamespaceProblem;
  name?: NameProblem;
}

/** Validates both halves of a Ditto ID (`<namespace>:<name>`). An empty result means valid. */
export function validateThingId(namespace: string, name: string): ThingIdProblems {
  const problems: ThingIdProblems = {};

  if (!namespace) {
    problems.namespace = 'required';
  } else if (!NAMESPACE_PATTERN.test(namespace)) {
    problems.namespace = 'invalid';
  }

  if (!name) {
    problems.name = 'required';
  } else if (name.length > NAME_MAX_LENGTH) {
    problems.name = 'too-long';
  } else if (FORBIDDEN_IN_NAME.test(name)) {
    problems.name = 'invalid';
  }

  return problems;
}

export const isValidThingId = (namespace: string, name: string): boolean =>
  Object.keys(validateThingId(namespace, name)).length === 0;

/**
 * Escapes the characters that Ditto allows in a name but that would cut a URL
 * path short. The services interpolate IDs into URLs without encoding them.
 */
export const encodeIdForPath = (id: string): string =>
  id.replace(/[%?#]/g, (char) => encodeURIComponent(char));

// --- Twin Type introspection ------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Value type of a Twin Type field, inferred from the value the Twin Type holds. */
export type ValueKind = 'string' | 'number' | 'boolean' | 'array' | 'object' | 'any';

export function valueKindOf(sample: unknown): ValueKind {
  if (Array.isArray(sample)) {
    return 'array';
  }
  switch (typeof sample) {
    case 'string':
      return 'string';
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'object':
      return sample === null ? 'any' : 'object';
    default:
      return 'any';
  }
}

export interface TypedField {
  kind: ValueKind;
  defaultValue: unknown;
}

export interface AttributeField extends TypedField {
  key: string;
}

export interface FeaturePropertyField extends TypedField {
  property: string;
}

export interface FeatureFields {
  feature: string;
  properties: FeaturePropertyField[];
}

/** `name` and `description` have their own inputs in the identity step. */
const IDENTITY_ATTRIBUTES = ['name', 'description'];

export const isRestrictedAttribute = (key: string): boolean => restrictedAttributesConst.includes(key);

/** Attributes of the Twin Type that the operator may override. */
export function getEditableAttributes(type: IDittoThing): AttributeField[] {
  return Object.entries<unknown>(type.attributes ?? {})
    .filter(([key]) => !key.startsWith('_') && !isRestrictedAttribute(key) && !IDENTITY_ATTRIBUTES.includes(key))
    .map(([key, defaultValue]) => ({ key, kind: valueKindOf(defaultValue), defaultValue }));
}

export function getFeatureFields(type: IDittoThing): FeatureFields[] {
  return Object.entries<unknown>(type.features ?? {}).map(([feature, definition]) => {
    const properties = isRecord(definition) && isRecord(definition.properties) ? definition.properties : {};
    return {
      feature,
      properties: Object.entries(properties).map(([property, defaultValue]) => ({
        property,
        kind: valueKindOf(defaultValue),
        defaultValue,
      })),
    };
  });
}

export const countTypeFeatures = (type: IDittoThing): number => Object.keys(type.features ?? {}).length;

export interface ChildType {
  typeId: string;
  count: number;
}

/**
 * Direct child Twin Types. The link is stored on the child, as
 * `attributes._parents = { <parentTypeId>: <number of instances> }`.
 */
export function getChildTypes(typeId: string, allTypes: IDittoThing[]): ChildType[] {
  return allTypes.flatMap((candidate) => {
    const count = candidate.attributes?._parents?.[typeId];
    return count === undefined || count === null ? [] : [{ typeId: candidate.thingId, count: Number(count) }];
  });
}

// --- Typed input ------------------------------------------------------------

export type ParseResult = { ok: true; value: unknown } | { ok: false };

const parseJson = (raw: string): ParseResult => {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
};

/** Converts the text typed by the operator into a value of the expected kind. */
export function parseTypedValue(raw: string, kind: ValueKind): ParseResult {
  switch (kind) {
    case 'string':
      return { ok: true, value: raw };
    case 'number': {
      const value = Number(raw);
      return raw.trim() !== '' && Number.isFinite(value) ? { ok: true, value } : { ok: false };
    }
    case 'boolean':
      return raw === 'true' || raw === 'false' ? { ok: true, value: raw === 'true' } : { ok: false };
    case 'array':
    case 'object': {
      const parsed = parseJson(raw);
      return parsed.ok && valueKindOf(parsed.value) === kind ? parsed : { ok: false };
    }
    default: {
      // The Twin Type does not say: accept JSON, otherwise keep the text.
      const parsed = parseJson(raw);
      return parsed.ok ? parsed : { ok: true, value: raw };
    }
  }
}

export function formatValue(value: unknown): string {
  if (value === undefined || value === null) {
    return '';
  }
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

// --- Creation plan ----------------------------------------------------------

export type FeatureValues = Record<string, Record<string, unknown>>;

export interface TwinCreationInput {
  /** `<namespace>:<name>` of the Twin to create. */
  twinId: string;
  /** Falls back to the Policy of the Twin Type. */
  policyId?: string;
  /** Falls back to the name part of the Twin ID. */
  displayName?: string;
  /** Falls back to the description of the Twin Type; an empty string clears it. */
  description?: string;
  /** Edited attributes only; the rest is inherited from the Twin Type. */
  attributes?: Record<string, unknown>;
  /** Initial values: feature -> property -> value. */
  featureValues?: FeatureValues;
  parentTwinId?: string;
}

export interface InstantiateOperation {
  kind: 'instantiate';
  typeId: string;
  twinId: string;
  body: IDittoThingData;
}

export interface FeatureValuesOperation {
  kind: 'set-feature-values';
  twinId: string;
  patch: { features: Record<string, { properties: Record<string, unknown> }> };
}

export interface LinkParentOperation {
  kind: 'link-parent';
  twinId: string;
  parentTwinId: string;
}

export type CreationOperation = InstantiateOperation | FeatureValuesOperation | LinkParentOperation;

/**
 * Ordered operations that create a Twin from a Twin Type:
 * 1. instantiate (the Extended API merges the body into the Twin, then sets every
 *    feature property to null);
 * 2. only if initial values were given, patch them onto the new Twin;
 * 3. only if a parent was chosen, link the new Twin to it.
 */
export function planTwinCreation(type: IDittoThing, input: TwinCreationInput): CreationOperation[] {
  const { twinId } = input;

  const edited = Object.entries(input.attributes ?? {}).filter(
    ([key, value]) => key !== '' && !isRestrictedAttribute(key) && value !== undefined
  );
  const body: IDittoThingData = {
    attributes: {
      name: input.displayName?.trim() || twinId.slice(twinId.indexOf(':') + 1),
      description: input.description ?? type.attributes?.description ?? '',
      ...Object.fromEntries(edited.filter(([key]) => !IDENTITY_ATTRIBUTES.includes(key))),
    },
  };
  const policyId = input.policyId || type.policyId;
  if (policyId) {
    body.policyId = policyId;
  }

  const plan: CreationOperation[] = [{ kind: 'instantiate', typeId: type.thingId, twinId, body }];

  const features: FeatureValuesOperation['patch']['features'] = {};
  for (const [feature, values] of Object.entries(input.featureValues ?? {})) {
    // null would delete the property in a merge patch.
    const properties = Object.entries(values).filter(([, value]) => value !== undefined && value !== null);
    if (properties.length > 0) {
      features[feature] = { properties: Object.fromEntries(properties) };
    }
  }
  if (Object.keys(features).length > 0) {
    plan.push({ kind: 'set-feature-values', twinId, patch: { features } });
  }

  if (input.parentTwinId) {
    plan.push({ kind: 'link-parent', twinId, parentTwinId: input.parentTwinId });
  }

  return plan;
}
