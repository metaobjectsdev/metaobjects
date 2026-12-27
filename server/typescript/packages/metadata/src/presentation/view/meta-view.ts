// MetaView — concrete node class for type=view nodes.
//
// Extends MetaData directly: no model wrapper, no metaOf() indirection.
// ADR-0075: a view may carry `validator.*` children (loaded, exported and documented
// today; form and create/update route enforcement lands in follow-up builds).

import { MetaData } from "../../shared/meta-data.js";
import { TYPE_VALIDATOR } from "../../shared/base-types.js";
import type { MetaValidator } from "../../core/validator/meta-validator.js";

export class MetaView extends MetaData {
  /** All effective validators attached to this view (own + inherited via extends). ADR-0039: resolving. */
  validators(): MetaValidator[] {
    return this.cached("validators", () =>
      this.children().filter((c): c is MetaValidator => c.type === TYPE_VALIDATOR),
    );
  }

  /** Own validators only — excludes validators inherited via extends. */
  ownValidators(): MetaValidator[] {
    return this.cached("ownValidators", () =>
      // ADR-0039: own-accessor definition — the deliberate own-only API twin of validators().
      this.ownChildren().filter((c): c is MetaValidator => c.type === TYPE_VALIDATOR),
    );
  }
}
