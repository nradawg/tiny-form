/**
 * tiny-form — a schema validation engine from scratch.
 *
 * The idea that makes libraries like Zod feel magical is small: a schema
 * is an OBJECT THAT CARRIES ITS OWN TYPE. Each validator is a runtime
 * checker plus a phantom type parameter, so TypeScript can infer the
 * parsed shape from the schema value:
 *
 *   const User = object({ name: string(), age: number().min(0) });
 *   type User = Infer<typeof User>;   // { name: string; age: number }
 *
 * No code generation, no decorators — `Infer` is just conditional-type
 * extraction from the `_output` phantom field.
 *
 * The runtime half is equally small: validate() returns either
 * { ok: true, value } or { ok: false, issues }, where every issue
 * carries a PATH (['address', 'zip'] or ['tags', 2]). Nested schemas
 * prefix their children's paths as errors bubble up — that's what makes
 * a form able to highlight the exact field that failed.
 */

export interface Issue {
  path: Array<string | number>;
  message: string;
}

export type Result<T> = { ok: true; value: T } | { ok: false; issues: Issue[] };

/** Extract the parsed type of a schema. */
export type Infer<S> = S extends Schema<infer T> ? T : never;

type Check<T> = (value: T) => string | null;

export abstract class Schema<T> {
  /** Phantom: never assigned, exists so Infer can read the type. */
  declare readonly _output: T;
  protected checks: Array<Check<T>> = [];

  /** Type-level parse: must return the coerced value or an issue list. */
  protected abstract parse(value: unknown, path: Array<string | number>): Result<T>;

  validate(value: unknown): Result<T> {
    const parsed = this.parse(value, []);
    if (!parsed.ok) return parsed;
    const issues: Issue[] = [];
    for (const check of this.checks) {
      const message = check(parsed.value);
      if (message !== null) issues.push({ path: [], message });
    }
    return issues.length > 0 ? { ok: false, issues } : parsed;
  }

  /** Throwing variant, for when invalid input is a programmer error. */
  parseOrThrow(value: unknown): T {
    const result = this.validate(value);
    if (!result.ok) {
      throw new ValidationError(result.issues);
    }
    return result.value;
  }

  /** Arbitrary predicate with a custom message. */
  refine(predicate: (value: T) => boolean, message: string): this {
    this.checks.push((v) => (predicate(v) ? null : message));
    return this;
  }

  optional(): OptionalSchema<T> {
    return new OptionalSchema(this);
  }

  /** Fall back to `fallback` when the value is undefined. */
  default(fallback: T): DefaultSchema<T> {
    return new DefaultSchema(this, fallback);
  }

  /** Internal: parse with a path prefix (used by object/array). */
  parseAt(value: unknown, path: Array<string | number>): Result<T> {
    const parsed = this.parse(value, path);
    if (!parsed.ok) return parsed;
    const issues: Issue[] = [];
    for (const check of this.checks) {
      const message = check(parsed.value);
      if (message !== null) issues.push({ path, message });
    }
    return issues.length > 0 ? { ok: false, issues } : parsed;
  }
}

export class ValidationError extends Error {
  constructor(readonly issues: Issue[]) {
    super(
      `Validation failed: ${issues
        .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
        .join('; ')}`,
    );
    this.name = 'ValidationError';
  }
}

const fail = (path: Array<string | number>, message: string): Result<never> => ({
  ok: false,
  issues: [{ path, message }],
});

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

class StringSchema extends Schema<string> {
  protected parse(value: unknown, path: Array<string | number>): Result<string> {
    if (typeof value !== 'string') return fail(path, `Expected string, got ${typeName(value)}`);
    return { ok: true, value };
  }
  min(n: number): this {
    return this.refine((v) => v.length >= n, `Must be at least ${n} characters`);
  }
  max(n: number): this {
    return this.refine((v) => v.length <= n, `Must be at most ${n} characters`);
  }
  pattern(re: RegExp, message = `Must match ${re}`): this {
    // A /g or /y regex carries lastIndex across calls, so test() on the
    // SAME input alternates true/false. Reset before each use. (Codex finding.)
    return this.refine((v) => {
      re.lastIndex = 0;
      return re.test(v);
    }, message);
  }
  email(): this {
    return this.pattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Must be a valid email');
  }
}

class NumberSchema extends Schema<number> {
  protected parse(value: unknown, path: Array<string | number>): Result<number> {
    if (typeof value !== 'number' || Number.isNaN(value)) {
      return fail(path, `Expected number, got ${typeName(value)}`);
    }
    return { ok: true, value };
  }
  min(n: number): this {
    return this.refine((v) => v >= n, `Must be at least ${n}`);
  }
  max(n: number): this {
    return this.refine((v) => v <= n, `Must be at most ${n}`);
  }
  int(): this {
    return this.refine((v) => Number.isInteger(v), 'Must be an integer');
  }
}

class BooleanSchema extends Schema<boolean> {
  protected parse(value: unknown, path: Array<string | number>): Result<boolean> {
    if (typeof value !== 'boolean') return fail(path, `Expected boolean, got ${typeName(value)}`);
    return { ok: true, value };
  }
}

class LiteralSchema<T extends string | number | boolean> extends Schema<T> {
  constructor(private readonly expected: T) {
    super();
  }
  protected parse(value: unknown, path: Array<string | number>): Result<T> {
    if (value !== this.expected) {
      return fail(path, `Expected ${JSON.stringify(this.expected)}`);
    }
    return { ok: true, value: value as T };
  }
}

class OptionalSchema<T> extends Schema<T | undefined> {
  constructor(private readonly inner: Schema<T>) {
    super();
  }
  protected parse(value: unknown, path: Array<string | number>): Result<T | undefined> {
    if (value === undefined) return { ok: true, value: undefined };
    return this.inner.parseAt(value, path);
  }
}

class DefaultSchema<T> extends Schema<T> {
  constructor(
    private readonly inner: Schema<T>,
    private readonly fallback: T,
  ) {
    super();
  }
  protected parse(value: unknown, path: Array<string | number>): Result<T> {
    // The fallback goes through the inner schema too — otherwise a default
    // could violate the very constraints it's declared under. (Codex finding.)
    return this.inner.parseAt(value === undefined ? this.fallback : value, path);
  }
}

// ---------------------------------------------------------------------------
// Composites
// ---------------------------------------------------------------------------

class ArraySchema<T> extends Schema<T[]> {
  constructor(private readonly item: Schema<T>) {
    super();
  }
  protected parse(value: unknown, path: Array<string | number>): Result<T[]> {
    if (!Array.isArray(value)) return fail(path, `Expected array, got ${typeName(value)}`);
    const out: T[] = [];
    const issues: Issue[] = [];
    value.forEach((element, i) => {
      const parsed = this.item.parseAt(element, [...path, i]);
      if (parsed.ok) out.push(parsed.value);
      else issues.push(...parsed.issues);
    });
    return issues.length > 0 ? { ok: false, issues } : { ok: true, value: out };
  }
  min(n: number): this {
    return this.refine((v) => v.length >= n, `Must have at least ${n} items`);
  }
  max(n: number): this {
    return this.refine((v) => v.length <= n, `Must have at most ${n} items`);
  }
}

type ObjectShape = Record<string, Schema<unknown>>;
type InferShape<S extends ObjectShape> = { [K in keyof S]: Infer<S[K]> };

class ObjectSchema<S extends ObjectShape> extends Schema<InferShape<S>> {
  constructor(
    private readonly shape: S,
    private readonly strict = false,
  ) {
    super();
  }
  protected parse(value: unknown, path: Array<string | number>): Result<InferShape<S>> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return fail(path, `Expected object, got ${typeName(value)}`);
    }
    const input = value as Record<string, unknown>;
    // Null prototype: a hostile __proto__ key becomes plain data, and the
    // output object can never inherit surprises.
    const out = Object.create(null) as Record<string, unknown>;
    const issues: Issue[] = [];
    for (const [key, schema] of Object.entries(this.shape)) {
      const raw = Object.prototype.hasOwnProperty.call(input, key) ? input[key] : undefined;
      const parsed = schema.parseAt(raw, [...path, key]);
      if (parsed.ok) {
        if (parsed.value !== undefined) out[key] = parsed.value;
      } else {
        issues.push(...parsed.issues);
      }
    }
    if (this.strict) {
      for (const key of Object.keys(input)) {
        if (!Object.prototype.hasOwnProperty.call(this.shape, key)) {
          issues.push({ path: [...path, key], message: 'Unrecognized key' });
        }
      }
    }
    return issues.length > 0
      ? { ok: false, issues }
      : { ok: true, value: out as InferShape<S> };
  }
  /** Reject unknown keys instead of stripping them. */
  strictKeys(): ObjectSchema<S> {
    const next = new ObjectSchema(this.shape, true);
    // COPY the checks — sharing the array made a later refine() on either
    // schema silently mutate the other. (Codex finding.)
    next.checks = [...this.checks];
    return next;
  }
}

class UnionSchema<T> extends Schema<T> {
  constructor(private readonly options: Array<Schema<unknown>>) {
    super();
  }
  protected parse(value: unknown, path: Array<string | number>): Result<T> {
    for (const option of this.options) {
      const parsed = option.parseAt(value, path);
      if (parsed.ok) return { ok: true, value: parsed.value as T };
    }
    return fail(path, 'No union variant matched');
  }
}

function typeName(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number' && Number.isNaN(value)) return 'NaN';
  return typeof value;
}

// ---------------------------------------------------------------------------
// Public constructors
// ---------------------------------------------------------------------------

export const string = (): StringSchema => new StringSchema();
export const number = (): NumberSchema => new NumberSchema();
export const boolean = (): BooleanSchema => new BooleanSchema();
export const literal = <T extends string | number | boolean>(v: T): Schema<T> =>
  new LiteralSchema(v);
export const array = <T>(item: Schema<T>): ArraySchema<T> => new ArraySchema(item);
export const object = <S extends ObjectShape>(shape: S): ObjectSchema<S> =>
  new ObjectSchema(shape);
export const union = <S extends Array<Schema<unknown>>>(
  ...options: S
): Schema<Infer<S[number]>> => new UnionSchema(options);
