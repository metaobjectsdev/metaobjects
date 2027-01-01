// The names table of an object of a browser model (ADR-0079), by the same rules as the server's.
// A descriptor carries it beside the address it belongs to; every other name in a descriptor is the model's.

import { jsonNamesTable, type JsonNames, type JsonNamesReader } from "@metaobjectsdev/metadata/json-names";
import {
  FIELD_ATTR_JSON_NAME, FIELD_ATTR_OBJECT_REF, FIELD_SUBTYPE_MAP, OBJECT_ATTR_DISCRIMINATOR, OBJECT_ATTR_DISCRIMINATOR_VALUE,
} from "@metaobjectsdev/metadata/constants";
import type { MetaModelRead, MetaRead } from "../meta-read.js";
import { resolveObjectRef } from "./group-views.js";
import { tphBaseOf } from "./surface-rules.js";

function readerOf(model: MetaModelRead): JsonNamesReader<MetaRead> {
  return {
    fieldsOf: (object) => object.fields().map((field) => {
      const jsonName = field.attr(FIELD_ATTR_JSON_NAME);
      return {
        name: field.name,
        jsonName: typeof jsonName === "string" ? jsonName : field.name,
        target: resolveObjectRef(model, field.attr(FIELD_ATTR_OBJECT_REF), object.package ?? model.package),
        map: field.subType === FIELD_SUBTYPE_MAP,
      };
    }),
    hierarchyOf: (object) => tphBaseOf(model, object) !== object ? undefined : {
      discriminator: object.attr(OBJECT_ATTR_DISCRIMINATOR) as string,
      subtypes: model.objects().flatMap((entity) => {
        const value = entity.attr(OBJECT_ATTR_DISCRIMINATOR_VALUE);
        return entity.isAbstract === true || entity === object || typeof value !== "string" || value === "" || tphBaseOf(model, entity) !== object
          ? [] : [{ value, entity }];
      }),
    },
    baseOf: (object) => {
      const base = tphBaseOf(model, object);
      return base === object ? undefined : base;
    },
  };
}

/** The `jsonNames` member of what a descriptor says about `object`; nothing when every name is the model's. */
export function jsonNamesMember(model: MetaModelRead, object: MetaRead | undefined): { readonly jsonNames?: JsonNames } {
  const jsonNames = object === undefined ? undefined : jsonNamesTable(readerOf(model), object);
  return jsonNames === undefined ? {} : { jsonNames };
}
