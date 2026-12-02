/**
 * Whether two JSON-shaped values are equal as JSON: object keys in any order, properties holding
 * `undefined` treated as absent, arrays element by element.
 */
export function jsonEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object") return false;
  if (left === null || right === null) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return false;
    if (left.length !== right.length) return false;
    return left.every((item, index) => jsonEqual(item, right[index]));
  }
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keys = (value: Record<string, unknown>) =>
    Object.keys(value).filter((key) => value[key] !== undefined);
  const leftKeys = keys(a);
  if (leftKeys.length !== keys(b).length) return false;
  return leftKeys.every(
    (key) => Object.hasOwn(b, key) && jsonEqual(a[key], b[key]),
  );
}
