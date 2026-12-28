// PropertiesAttr — attr subtype `properties`. Object-shaped value (a string
// bag / arbitrary JSON object). No desugar (identity); object validation.

import { MetaAttr, type ValueError, runtimeTypeName } from "./meta-attr.js";
import { type AttrValue } from "../../shared/meta-data.js";
import { DATA_TYPE_OBJECT, type DataType } from "../../data-type.js";
import { registerAttrClass } from "../../attr-class-map.js";
import { ATTR_SUBTYPE_PROPERTIES } from "./attr-constants.js";
import { ATTR_RENAMED_FROM } from "../renames/renames-constants.js";

const PROPERTIES_SCALAR_HINT = "each value must be a single text, number or true/false";

export class PropertiesAttr extends MetaAttr {
  override get dataType(): DataType {
    return DATA_TYPE_OBJECT;
  }

  override coerce(raw: unknown): AttrValue {
    return raw as AttrValue;
  }

  override validateValue(value: AttrValue): ValueError[] {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return [{ message: `attribute '@${this.name}' must be of type 'properties' but got ${runtimeTypeName(value)}` }];
    }
    // @renamedFrom has its own check, which says how to write several old names (ADR-0076).
    if (this.name === ATTR_RENAMED_FROM) return [];
    const errors: ValueError[] = [];
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      const kind = entry === null
        ? "empty (null)"
        : Array.isArray(entry)
          ? "a list"
          : typeof entry === "object"
            ? "an object"
            : undefined;
      if (kind !== undefined) {
        errors.push({
          message: `attribute '@${this.name}' key '${key}' cannot be ${kind}; ${PROPERTIES_SCALAR_HINT}`,
        });
      }
    }
    return errors;
  }
}

registerAttrClass(ATTR_SUBTYPE_PROPERTIES, PropertiesAttr);
