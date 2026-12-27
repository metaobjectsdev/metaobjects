// Concrete node class for `group.views` (ADR-0075).

import { MetaData } from "../../shared/meta-data.js";
import { GROUP_ATTR_VIEWS } from "./screens-constants.js";

/** A named, ordered view group (`group.views`) declared on an `object.*`. */
export class MetaGroup extends MetaData {
  /** Effective `@views` entry strings of this group, in display order (ADR-0039: resolving). */
  views(): string[] {
    return this.cached("views", () => {
      const raw = this.attr(GROUP_ATTR_VIEWS);
      if (!Array.isArray(raw)) return [];
      return raw.filter((v): v is string => typeof v === "string");
    });
  }
}
