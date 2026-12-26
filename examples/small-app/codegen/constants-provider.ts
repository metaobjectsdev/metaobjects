// Project-owned metamodel provider for scalar rule constants (`constant.*`) and a typed
// requirement link (`@dependsOnValue`) that points at them. Copy and adapt this recipe in your
// own project; `constant` is not a built-in MetaObjects type.
import {
  ATTR_SUBTYPE_BOOLEAN,
  ATTR_SUBTYPE_DOUBLE,
  ATTR_SUBTYPE_INT,
  ATTR_SUBTYPE_STRING,
  MetaData,
  REQUIREMENT_SUBTYPE_ARCHITECTURAL,
  REQUIREMENT_SUBTYPE_FUNCTIONAL,
  TYPE_METADATA,
  TYPE_REQUIREMENT,
  TypeId,
  type MetaDataTypeProvider,
} from "@metaobjectsdev/metadata";

class MetaConstant extends MetaData {}

const CONSTANT_SUBTYPES = [
  ["int", ATTR_SUBTYPE_INT, "Integer constant."],
  ["decimal", ATTR_SUBTYPE_DOUBLE, "Decimal constant (stored as a double attribute value)."],
  ["string", ATTR_SUBTYPE_STRING, "String constant."],
  ["boolean", ATTR_SUBTYPE_BOOLEAN, "Boolean constant."],
] as const;

export const constantsProvider: MetaDataTypeProvider = {
  id: "runlog-constants",
  dependencies: ["metaobjects-core-types", "metaobjects-requirements"],
  description: "Adds scalar constant.* nodes and @dependsOnValue links from requirements.",
  registerTypes(registry): void {
    for (const [subType, valueType, description] of CONSTANT_SUBTYPES) {
      registry.register({
        typeId: new TypeId("constant", subType),
        description,
        factory: (typeId, name) => new MetaConstant(typeId, name),
        childRules: [],
        attributes: [
          {
            name: "literal",
            valueType,
            required: true,
            description: "The scalar value emitted into generated code.",
          },
        ],
      });
    }

    registry.extend(TYPE_METADATA, "root", {
      childRules: [{ childType: "constant", childSubType: "*", childName: "*" }],
    });

    const dependsOnValue = {
      name: "dependsOnValue",
      valueType: ATTR_SUBTYPE_STRING,
      isArray: true,
      required: false,
      ref: { targetType: "constant" },
      description: "Constants whose values this requirement relies on.",
    };

    registry.extend(TYPE_REQUIREMENT, REQUIREMENT_SUBTYPE_FUNCTIONAL, {
      attributes: [dependsOnValue],
    });
    registry.extend(TYPE_REQUIREMENT, REQUIREMENT_SUBTYPE_ARCHITECTURAL, {
      attributes: [dependsOnValue],
    });
  },
};
