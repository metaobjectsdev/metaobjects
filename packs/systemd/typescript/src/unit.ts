// The few spellings a unit file needs.

const escaped = (s: string): string => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\t/g, "\\t").replace(/%/g, "%%");

/** One word of an `Exec*=` line: no specifier and no variable of systemd's is expanded in it. */
export function execWord(s: string): string {
  return `"${escaped(s).replace(/\$/g, "$$$$")}"`;
}

/** An `Environment=` assignment. systemd expands specifiers there, and no variables. */
export function assignment(name: string, value: string): string {
  return `"${name}=${escaped(value)}"`;
}

/** Plain text on one line, such as a `Description=`. */
export function unitText(s: string): string {
  return s.replace(/\s+/g, " ").replace(/%/g, "%%");
}
