// Concrete node class for `place.page` (screens flows).

import { MetaData } from "../../shared/meta-data.js";
import { TYPE_PLACE } from "../../shared/base-types.js";
import { PLACE_ATTR_OPENS, PLACE_SUBTYPE_PAGE } from "./screens-constants.js";

/** A hand-written screen (`place.page`, written `place`) or a step inside another place. */
export class MetaPlace extends MetaData {
  /** Effective `@opens` place names of this place, in declaration order (ADR-0039: resolving). */
  opens(): string[] {
    return this.cached("opens", () => {
      const raw = this.attr(PLACE_ATTR_OPENS);
      if (!Array.isArray(raw)) return [];
      return raw.filter((v): v is string => typeof v === "string");
    });
  }

  /** Effective nested step `place.page` children of this place, in declaration order. */
  steps(): MetaPlace[] {
    return this.cached("steps", () =>
      this.children().filter(
        (c): c is MetaPlace => c.type === TYPE_PLACE && c.subType === PLACE_SUBTYPE_PAGE,
      ),
    );
  }
}
