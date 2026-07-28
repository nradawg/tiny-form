import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  ValidationError,
  array,
  boolean,
  literal,
  number,
  object,
  string,
  union,
  type Infer,
} from '../src/index.js';

describe('primitives', () => {
  it('accepts matching types, rejects with a typed message', () => {
    expect(string().validate('hi')).toEqual({ ok: true, value: 'hi' });
    expect(number().validate(42)).toEqual({ ok: true, value: 42 });
    expect(boolean().validate(false)).toEqual({ ok: true, value: false });

    const bad = string().validate(7);
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.issues[0]!.message).toBe('Expected string, got number');
  });

  it('names the actual type in errors, including null/array/NaN', () => {
    const msg = (v: unknown): string => {
      const r = string().validate(v);
      return r.ok ? '' : r.issues[0]!.message;
    };
    expect(msg(null)).toBe('Expected string, got null');
    expect(msg([1])).toBe('Expected string, got array');
    expect(msg(undefined)).toBe('Expected string, got undefined');
    const nan = number().validate(NaN);
    expect(!nan.ok && nan.issues[0]!.message).toBe('Expected number, got NaN');
  });

  it('string refinements', () => {
    expect(string().min(3).validate('ab').ok).toBe(false);
    expect(string().max(2).validate('abc').ok).toBe(false);
    expect(string().email().validate('nick@example.com').ok).toBe(true);
    expect(string().email().validate('nope').ok).toBe(false);
  });

  it('number refinements', () => {
    expect(number().min(0).validate(-1).ok).toBe(false);
    expect(number().int().validate(1.5).ok).toBe(false);
    expect(number().min(0).max(10).int().validate(5).ok).toBe(true);
  });

  it('literal and union', () => {
    expect(literal('admin').validate('admin').ok).toBe(true);
    expect(literal('admin').validate('user').ok).toBe(false);
    const role = union(literal('admin'), literal('user'));
    expect(role.validate('user').ok).toBe(true);
    expect(role.validate('ghost').ok).toBe(false);
    const strOrNum = union(string(), number());
    expect(strOrNum.validate(5)).toEqual({ ok: true, value: 5 });
  });
});

describe('objects and paths', () => {
  const User = object({
    name: string().min(1),
    age: number().int().min(0),
    address: object({ city: string(), zip: string().pattern(/^\d{5}$/) }),
    tags: array(string()),
  });

  it('validates a good value', () => {
    const input = {
      name: 'Nick',
      age: 22,
      address: { city: 'Provo', zip: '84604' },
      tags: ['a', 'b'],
    };
    const result = User.validate(input);
    expect(result.ok).toBe(true);
    expect(result.ok && result.value).toEqual(input);
  });

  it('issue paths point at the exact failing field', () => {
    const result = User.validate({
      name: '',
      age: 1.5,
      address: { city: 'Provo', zip: 'nope' },
      tags: ['ok', 42],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const paths = result.issues.map((i) => i.path.join('.'));
    expect(paths).toContain('name');
    expect(paths).toContain('age');
    expect(paths).toContain('address.zip');
    expect(paths).toContain('tags.1'); // array index in the path
  });

  it('collects ALL issues, not just the first', () => {
    const result = object({ a: string(), b: number() }).validate({ a: 1, b: 'x' });
    expect(!result.ok && result.issues).toHaveLength(2);
  });

  it('unknown keys are stripped by default, rejected in strict mode', () => {
    const S = object({ a: string() });
    const loose = S.validate({ a: 'x', extra: 'ignored' });
    expect(loose.ok && loose.value).toEqual({ a: 'x' });

    const strict = S.strictKeys().validate({ a: 'x', extra: 'nope' });
    expect(strict.ok).toBe(false);
    expect(!strict.ok && strict.issues[0]!.message).toBe('Unrecognized key');
  });

  it('__proto__ in input becomes plain data, never pollution', () => {
    const S = object({ safe: string() });
    const result = S.validate(JSON.parse('{"safe":"ok","__proto__":{"polluted":1}}'));
    expect(result.ok).toBe(true);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty('polluted');
  });
});

describe('optional, default, refine', () => {
  it('optional allows undefined but still validates present values', () => {
    const S = object({ nickname: string().min(2).optional() });
    expect(S.validate({}).ok).toBe(true);
    expect(S.validate({ nickname: 'ok' }).ok).toBe(true);
    expect(S.validate({ nickname: 'x' }).ok).toBe(false); // present → checked
  });

  it('default fills in missing values', () => {
    const S = object({ role: string().default('user'), n: number().default(0) });
    const result = S.validate({});
    expect(result.ok && result.value).toEqual({ role: 'user', n: 0 });
  });

  it('refine adds arbitrary rules with custom messages', () => {
    const Even = number().refine((n) => n % 2 === 0, 'Must be even');
    expect(Even.validate(4).ok).toBe(true);
    const bad = Even.validate(3);
    expect(!bad.ok && bad.issues[0]!.message).toBe('Must be even');
  });
});

describe('codex review findings', () => {
  it('stateful regexes validate deterministically', () => {
    const S = string().pattern(/a/g);
    expect(S.validate('a').ok).toBe(true);
    expect(S.validate('a').ok).toBe(true); // would flip false without lastIndex reset
    expect(S.validate('a').ok).toBe(true);
    const sticky = string().pattern(/^\d{3}$/y);
    expect(sticky.validate('123').ok).toBe(true);
    expect(sticky.validate('123').ok).toBe(true);
  });

  it('defaults are validated through the inner schema', () => {
    const bad = string().min(3).default('x');
    const result = bad.validate(undefined);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.issues[0]!.message).toMatch(/at least 3/);

    const good = string().min(1).default('ok');
    expect(good.validate(undefined)).toEqual({ ok: true, value: 'ok' });
  });

  it('strictKeys returns an independent schema', () => {
    const loose = object({ a: string() });
    const strict = loose.strictKeys();
    strict.refine(() => false, 'strict-only rule');
    // The loose schema must be unaffected by refinements added to strict.
    expect(loose.validate({ a: 'x' }).ok).toBe(true);
    expect(strict.validate({ a: 'x' }).ok).toBe(false);
  });
});

describe('arrays', () => {
  it('validates items and enforces length', () => {
    expect(array(number()).validate([1, 2, 3]).ok).toBe(true);
    expect(array(number()).min(2).validate([1]).ok).toBe(false);
    expect(array(number()).max(1).validate([1, 2]).ok).toBe(false);
    const bad = array(number()).validate([1, 'x', 3]);
    expect(!bad.ok && bad.issues[0]!.path).toEqual([1]);
  });

  it('nested arrays of objects carry full paths', () => {
    const S = object({ users: array(object({ email: string().email() })) });
    const result = S.validate({ users: [{ email: 'a@b.co' }, { email: 'bad' }] });
    expect(!result.ok && result.issues[0]!.path.join('.')).toBe('users.1.email');
  });
});

describe('parseOrThrow', () => {
  it('returns the value or throws a descriptive ValidationError', () => {
    expect(string().parseOrThrow('x')).toBe('x');
    try {
      object({ age: number() }).parseOrThrow({ age: 'old' });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as ValidationError).message).toContain('age: Expected number, got string');
      expect((err as ValidationError).issues).toHaveLength(1);
    }
  });
});

describe('type inference', () => {
  it('Infer extracts the parsed shape', () => {
    const User = object({
      name: string(),
      age: number(),
      admin: boolean().optional(),
      tags: array(string()),
    });
    type User = Infer<typeof User>;
    expectTypeOf<User>().toEqualTypeOf<{
      name: string;
      age: number;
      admin: boolean | undefined;
      tags: string[];
    }>();

    const result = User.validate({ name: 'a', age: 1, tags: [] });
    if (result.ok) expectTypeOf(result.value).toEqualTypeOf<User>();
  });
});
