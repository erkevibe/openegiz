import type { DataFrame } from '@grafana/data';

const axes = ['x', 'y', 'z'] as const;
const comparisons = {
  '>': (a: number, b: number) => a > b,
  '>=': (a: number, b: number) => a >= b,
  '<': (a: number, b: number) => a < b,
  '<=': (a: number, b: number) => a <= b,
  '==': (a: number, b: number) => a === b,
  '!=': (a: number, b: number) => a !== b,
};

type Axis = (typeof axes)[number];
type InputRange = { axis: Axis; inputMin: number; inputMax: number };

export interface Binding {
  node: string;
  thingId: string;
  field: string;
  color?: { thresholds: Array<{ value: number; color: string }> };
  visible?: { op: keyof typeof comparisons; value: number };
  rotate?: InputRange & { outMinDeg: number; outMaxDeg: number };
  translate?: InputRange & { outMin: number; outMax: number };
}

export const isNumeric = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** Return a value for each binding in input order. Undated rows are fallback candidates. */
export function resolveBindingValues(frames: DataFrame[], bindings: Binding[]): Array<number | undefined> {
  return bindings.map(({ thingId, field }) => {
    let latest: number | undefined;
    let timestamp = -Infinity;
    for (const frame of frames) {
      const ids = frame.fields.find((candidate) => candidate.name === 'thingId');
      const time = frame.fields.find((candidate) => candidate.type === 'time');
      for (const candidate of frame.fields) {
        const table = ids && candidate.name === field;
        const series = candidate.labels?.thingId === thingId &&
          (candidate.name === field || candidate.config?.displayName === field);
        if (!table && !series) {
          continue;
        }
        for (let row = 0; row < frame.length; row++) {
          const value = candidate.values[row];
          const date = time?.values[row];
          const rank = isNumeric(date) ? date : -Infinity;
          if ((series || ids?.values[row] === thingId) && isNumeric(value) && rank >= timestamp) {
            latest = value;
            timestamp = rank;
          }
        }
      }
    }
    return latest;
  });
}

function interpolate(value: number, range: InputRange, start: number, end: number) {
  if (range.inputMin === range.inputMax) {
    return start;
  }
  const fraction = (value - range.inputMin) / (range.inputMax - range.inputMin);
  return start + (end - start) * Math.min(1, Math.max(0, fraction));
}

export function evaluateRules(binding: Binding, value: number | undefined) {
  if (value === undefined) {
    return {};
  }
  let threshold: { color: string; value: number } | undefined;
  for (const entry of binding.color?.thresholds ?? []) {
    if (entry.value <= value && (!threshold || entry.value >= threshold.value)) {
      threshold = entry;
    }
  }
  const { visible, rotate, translate } = binding;
  return {
    color: threshold?.color,
    visible: visible && comparisons[visible.op](value, visible.value),
    rotate: rotate && { axis: rotate.axis, degrees: interpolate(value, rotate, rotate.outMinDeg, rotate.outMaxDeg) },
    translate: translate && { axis: translate.axis, distance: interpolate(value, translate, translate.outMin, translate.outMax) },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isTransform(value: unknown, min: string, max: string) {
  return isRecord(value) && axes.some((axis) => axis === value.axis) &&
    ['inputMin', 'inputMax', min, max].every((key) => isNumeric(value[key]));
}

export function isBinding(value: unknown): value is Binding {
  if (!isRecord(value) || !['node', 'thingId', 'field'].every((key) => typeof value[key] === 'string')) {
    return false;
  }
  const { color, visible, rotate, translate } = value;
  return (color === undefined || (isRecord(color) && Array.isArray(color.thresholds) &&
      color.thresholds.every((entry) => isRecord(entry) && isNumeric(entry.value) && typeof entry.color === 'string'))) &&
    (visible === undefined || (isRecord(visible) && typeof visible.op === 'string' &&
      Object.prototype.hasOwnProperty.call(comparisons, visible.op) && isNumeric(visible.value))) &&
    (rotate === undefined || isTransform(rotate, 'outMinDeg', 'outMaxDeg')) &&
    (translate === undefined || isTransform(translate, 'outMin', 'outMax'));
}
