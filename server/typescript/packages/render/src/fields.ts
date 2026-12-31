// A template name must be a field of the data. Both engines read the payload through
// `readField`, so the rule is in this one place:
//
//   - a plain object or a list offers its own properties (a list its indexes and `length`);
//   - an instance of an application class also offers what its classes declare: properties,
//     getters and methods;
//   - what the language gives every object, list, string, number or date is not a field.

/** Views that answer `in` by this rule themselves (see `typedView` in payload-accessors.ts). */
const views = new WeakSet<object>();

/** Register `view` as an object whose `has` trap already applies the rule. */
export function markFieldView<T extends object>(view: T): T {
  views.add(view);
  return view;
}

const languagePrototypes = new WeakMap<object, boolean>();

/** `Object.prototype`, `Date.prototype`, …: the prototype of a constructor the language provides. */
function isLanguagePrototype(proto: object): boolean {
  let known = languagePrototypes.get(proto);
  if (known === undefined) {
    const ctor: unknown = Object.getOwnPropertyDescriptor(proto, "constructor")?.value;
    known =
      typeof ctor === "function" &&
      ctor.prototype === proto &&
      Function.prototype.toString.call(ctor).includes("[native code]");
    languagePrototypes.set(proto, known);
  }
  return known;
}

/** The `constructor` every class puts on its prototype: a link to the class, not a member it declares. */
function isClassLink(proto: object, key: PropertyKey): boolean {
  if (key !== "constructor") return false;
  const value: unknown = Object.getOwnPropertyDescriptor(proto, key)?.value;
  return typeof value === "function" && value.prototype === proto;
}

/** Whether `key` is a field of `value`. */
export function hasField(value: unknown, key: PropertyKey): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "function") return Object.prototype.propertyIsEnumerable.call(value, key);
  if (typeof value !== "object") return Object.hasOwn(Object(value) as object, key);
  if (views.has(value)) return key in value;
  if (Object.hasOwn(value, key)) return true;
  let proto = Object.getPrototypeOf(value) as object | null;
  while (proto !== null && !isLanguagePrototype(proto)) {
    if (Object.hasOwn(proto, key) && !isClassLink(proto, key)) return true;
    proto = Object.getPrototypeOf(proto) as object | null;
  }
  return false;
}

/** The value of the field `key`, or `undefined` when `value` has no such field. */
export function readField(value: unknown, key: PropertyKey): unknown {
  return hasField(value, key) ? (value as Record<PropertyKey, unknown>)[key] : undefined;
}
