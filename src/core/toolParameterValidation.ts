import type { ToolParameter } from './toolManager.js';

type ObjectGuard = (value: unknown) => value is Record<string, unknown>;
type ParameterSchema = Pick<ToolParameter, 'type' | 'enum' | 'items' | 'properties' | 'required'>;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isPlainToolObject(value: unknown): value is Record<string, unknown> {
  if (!isObject(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function matchesToolParameter(
  value: unknown,
  schema: ParameterSchema,
  acceptsObject: ObjectGuard = isObject,
): boolean {
  if (schema.enum && (typeof value !== 'string' || !schema.enum.includes(value))) return false;

  switch (schema.type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'object':
      return acceptsObject(value);
    case 'array': {
      const { items } = schema;
      return Array.isArray(value) && (!items || value.every(item => matchesArrayItem(item, items, acceptsObject)));
    }
    default:
      return false;
  }
}

function matchesArrayItem(value: unknown, schema: NonNullable<ToolParameter['items']>, acceptsObject: ObjectGuard): boolean {
  if (!matchesToolParameter(value, { type: schema.type, enum: schema.enum }, acceptsObject)) return false;
  if (schema.type !== 'object') return true;
  const record = value as Record<string, unknown>;
  if (schema.required?.some(name => record[name] === undefined || record[name] === null)) return false;
  return Object.entries(schema.properties ?? {}).every(([name, property]) =>
    record[name] === undefined || matchesToolParameter(record[name], property, acceptsObject)
  );
}
