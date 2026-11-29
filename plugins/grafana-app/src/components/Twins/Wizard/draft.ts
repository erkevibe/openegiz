/** What the operator has typed so far, and how it becomes the creation input. */
import { IDittoThing } from 'utils/interfaces/dittoThing';
import {
  FeatureValues,
  TwinCreationInput,
  ValueKind,
  getEditableAttributes,
  getFeatureFields,
  parseTypedValue,
} from 'utils/wizard/twinCreation';

export interface WizardDraft {
  typeId?: string;
  namespace: string;
  name: string;
  displayName: string;
  /** `undefined` while untouched: the Twin Type value applies. */
  description?: string;
  policyId?: string;
  parentTwinId?: string;
  /** Raw text of edited attributes, by key. */
  attributes: Record<string, string>;
  /** Raw text of initial values: feature -> property -> text. */
  features: Record<string, Record<string, string>>;
}

export const emptyDraft = (typeId?: string, parentTwinId?: string): WizardDraft => ({
  typeId,
  parentTwinId,
  namespace: '',
  name: '',
  displayName: '',
  attributes: {},
  features: {},
});

/** Everything that depends on the chosen Twin Type is reset when the choice changes. */
export const withType = (draft: WizardDraft, typeId: string): WizardDraft =>
  draft.typeId === typeId
    ? draft
    : { ...draft, typeId, description: undefined, policyId: undefined, attributes: {}, features: {} };

const own = <T,>(record: Record<string, T>, key: string): T | undefined =>
  Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;

export const attributeText = (draft: WizardDraft, key: string): string | undefined => own(draft.attributes, key);

export const featureText = (draft: WizardDraft, feature: string, property: string): string =>
  own(own(draft.features, feature) ?? {}, property) ?? '';

/** A blank field keeps the default, except for text attributes, which may be cleared. */
const isBlank = (text: string, kind: ValueKind) => kind !== 'string' && text.trim() === '';

export const isFieldInvalid = (text: string, kind: ValueKind): boolean =>
  !isBlank(text, kind) && !parseTypedValue(text, kind).ok;

export function toCreationInput(type: IDittoThing, draft: WizardDraft): { input: TwinCreationInput; isValid: boolean } {
  let isValid = true;
  const read = (text: string, kind: ValueKind) => {
    const result = parseTypedValue(text, kind);
    if (!result.ok) {
      isValid = false;
      return undefined;
    }
    return result.value;
  };

  const attributes: Record<string, unknown> = {};
  for (const { key, kind } of getEditableAttributes(type)) {
    const text = attributeText(draft, key);
    if (text !== undefined && !isBlank(text, kind)) {
      attributes[key] = read(text, kind);
    }
  }

  const featureValues: FeatureValues = {};
  for (const { feature, properties } of getFeatureFields(type)) {
    for (const { property, kind } of properties) {
      const text = featureText(draft, feature, property);
      // For an initial value, blank always means "not set".
      if (text !== '' && !isBlank(text, kind)) {
        featureValues[feature] = { ...featureValues[feature], [property]: read(text, kind) };
      }
    }
  }

  return {
    isValid,
    input: {
      twinId: `${draft.namespace}:${draft.name}`,
      policyId: draft.policyId,
      displayName: draft.displayName,
      description: draft.description,
      attributes,
      featureValues,
      parentTwinId: draft.parentTwinId,
    },
  };
}
