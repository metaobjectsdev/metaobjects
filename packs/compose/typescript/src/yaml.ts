// The few YAML spellings the Compose writer needs. Every string is written double-quoted
// (JSON's escapes are YAML's), except a key or a value this module proves plain.

const PLAIN = /^[A-Za-z_][A-Za-z0-9_.\/-]*$/;
const RESERVED = /^(true|false|yes|no|on|off|null|y|n|~)$/i;

/** A mapping key or plain scalar, quoted unless it reads back as the same string. */
export function yamlKey(s: string): string {
  return PLAIN.test(s) && !RESERVED.test(s) ? s : JSON.stringify(s);
}

/** A string scalar, always double-quoted. */
export function yamlString(s: string): string {
  return JSON.stringify(s);
}

/** A literal for Compose: `$` doubled, so interpolation leaves it as written. */
export function composeLiteral(s: string): string {
  return s.replace(/\$/g, "$$$$");
}

/** A required variable: Compose stops and names it when it is unset or empty. */
export function required(variable: string): string {
  return `\${${variable}:?}`;
}
