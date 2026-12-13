// What a render derives from a template's text alone (its parse, its compiled code) is kept, so
// one text is worked out once. The bound keeps a caller that builds templates at run time from
// growing it: the entry used longest ago goes first.

export const MAX_TEMPLATES = 256;

export class TemplateCache<T extends object> {
  private readonly kept = new Map<string, T>();

  get size(): number {
    return this.kept.size;
  }

  /** The value kept for `key`, or `compute`'s, which is then kept. A throw is not kept. */
  get(key: string, compute: () => T): T {
    const hit = this.kept.get(key);
    const value = hit ?? compute();
    if (hit !== undefined) this.kept.delete(key);
    this.kept.set(key, value);
    if (this.kept.size > MAX_TEMPLATES) this.kept.delete(this.kept.keys().next().value as string);
    return value;
  }
}
