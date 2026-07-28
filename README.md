# tiny-form

A schema validation engine from scratch in TypeScript — composable validators with real **type inference**, field-path errors, refinements, and safe parse. How Zod actually works, in ~250 readable lines.

Part of a build-your-own-x series: rebuild the tool to understand the tool.

```ts
import { object, string, number, array, type Infer } from 'tiny-form-schema';

const User = object({
  name: string().min(1),
  age: number().int().min(0),
  address: object({ city: string(), zip: string().pattern(/^\d{5}$/) }),
  tags: array(string()),
});

type User = Infer<typeof User>;   // { name: string; age: number; … } — inferred, not written

const result = User.validate(input);
if (!result.ok) result.issues; // [{ path: ['address','zip'], message: 'Must match …' }]
```

## The magic is one phantom field

A schema is **an object that carries its own type**: a runtime checker plus a never-assigned `_output: T` phantom. `Infer<S>` is then just conditional-type extraction — no codegen, no decorators, no build step. TypeScript infers the parsed shape from the schema *value*, and the tests assert that with `expectTypeOf` so the inference is checked, not assumed.

The runtime half is equally small. `validate()` returns `{ ok: true, value }` or `{ ok: false, issues }` — never throws (there's `parseOrThrow` when invalid input is a programmer error). Every issue carries a **path**: `['address','zip']`, `['users', 1, 'email']`. Composite schemas prefix their children's paths as errors bubble up, which is exactly what lets a form highlight the failing field. And **all** issues are collected, not just the first.

Also here: `optional()`, `default()`, `refine()` for arbitrary predicates, unions, literals, strict-vs-stripping unknown keys, and null-prototype output objects so a hostile `__proto__` key is plain data.

## What the adversarial review caught

1. **Stateful regexes.** `/g` and `/y` patterns carry `lastIndex` across calls, so `string().pattern(/a/g).validate('a')` passed, then *failed*, then passed. Reset before each test.
2. **Unvalidated defaults.** `string().min(3).default('x')` happily returned `'x'` — a default that violates its own schema. Fallbacks now go through the inner schema.
3. **Shared checks array.** `strictKeys()` handed the new schema the *same* checks array, so refining either silently mutated the other.

All three regression-tested.

## Test

```bash
npm install
npm test   # 20 tests: paths, strict keys, proto safety, inference, the three findings
```

## License

MIT
