// Concrete node classes for `group.members` and `member.field` (ADR-0075).

import { MetaData } from "../../shared/meta-data.js";
import { TYPE_MEMBER } from "../../shared/base-types.js";
import { MEMBER_SUBTYPE_FIELD } from "./screens-constants.js";

/** A named, ordered group of an object's members (`group.members`). */
export class MetaGroup extends MetaData {
  /** Effective `member.field` children of this group, in display order (ADR-0039: resolving). */
  members(): MetaMember[] {
    return this.cached("members", () =>
      this.children().filter(
        (c): c is MetaMember => c.type === TYPE_MEMBER && c.subType === MEMBER_SUBTYPE_FIELD,
      ),
    );
  }

  /** Effective member names, in display order (ADR-0039: resolving). */
  memberNames(): string[] {
    return this.members().map((m) => m.name);
  }
}

/** One field entry inside a `group.members` (`member.field`). */
export class MetaMember extends MetaData {}
