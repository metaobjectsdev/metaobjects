// Which line of a JSON text a value is on. `JSON.parse` keeps no positions, and its syntax errors
// name one only on some runtimes, so a problem found in a parsed document could not say where to look.

/** What JSON leaves between tokens, and one token: a string, or a run of a number, `true`, `null`. */
const SPACE = /[ \t\r\n]*/y;
const TOKEN = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;

type Path = readonly (string | number)[];

export class JsonPositions {
  private readonly offsets = new Map<string, number>();
  private readonly lineStarts: number[] = [0];
  private at = 0;
  /** Where the text stops being JSON, when it does. */
  private readonly failedAt: number | undefined;

  constructor(private readonly text: string) {
    for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) this.lineStarts.push(i + 1);
    const whole = this.value([]);
    this.space();
    this.failedAt = whole && this.at === text.length ? undefined : this.at;
  }

  /** The 1-based line of the value at `path`; for one that is not there, of what should hold it. */
  lineOf(path: Path): number {
    for (let depth = path.length; depth >= 0; depth--) {
      const offset = this.offsets.get(JSON.stringify(path.slice(0, depth)));
      if (offset !== undefined) return this.lineAt(offset);
    }
    return 1;
  }

  /** The 1-based line where the text stops being JSON. */
  errorLine(): number {
    return this.lineAt(this.failedAt ?? 0);
  }

  private lineAt(offset: number): number {
    let low = 0;
    let high = this.lineStarts.length;
    while (high - low > 1) {
      const mid = (low + high) >> 1;
      if (this.lineStarts[mid]! <= offset) low = mid;
      else high = mid;
    }
    return low + 1;
  }

  private space(): void {
    SPACE.lastIndex = this.at;
    this.at += SPACE.exec(this.text)![0].length;
  }

  private token(): string | undefined {
    TOKEN.lastIndex = this.at;
    const found = TOKEN.exec(this.text)?.[0];
    if (found !== undefined) this.at += found.length;
    return found;
  }

  private take(char: string): boolean {
    this.space();
    if (this.text[this.at] !== char) return false;
    this.at++;
    return true;
  }

  /** Step over the value at `this.at`, recording where it starts. False where it is not JSON. */
  private value(path: Path): boolean {
    this.space();
    this.offsets.set(JSON.stringify(path), this.at);
    if (this.take("{")) {
      return this.members("}", () => {
        this.space();
        const name = this.text[this.at] === '"' ? this.token() : undefined;
        return name !== undefined && this.take(":") && this.value([...path, JSON.parse(name) as string]);
      });
    }
    if (this.take("[")) {
      let index = 0;
      return this.members("]", () => this.value([...path, index++]));
    }
    return this.token() !== undefined;
  }

  private members(close: string, member: () => boolean): boolean {
    if (this.take(close)) return true;
    do {
      if (!member()) return false;
    } while (this.take(","));
    return this.take(close);
  }
}
