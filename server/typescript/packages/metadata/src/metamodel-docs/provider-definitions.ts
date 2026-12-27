// FR-033 S3 — the full set of embedded ProviderDefinitions, in one place.
//
// Provenance (which of the concern providers owns/contributes each type/attr)
// is NOT carried on the composed registry — it is flattened away when providers
// register. The embedded definition modules ARE the source of that fact: each
// `ProviderDefinition.provider` says who declared it, its `types[]` say which
// `type.subType`s it registers (owns), and its `extends[]` say which attrs it
// contributes to types another provider owns. This module re-exports every
// embedded definition as one list so the provenance builder can walk them
// without each consumer re-importing every one.

import type { ProviderDefinition } from "../provider-data.js";
import { FIELD_DEFINITION } from "../core/field/field-definition.embedded.js";
import { OBJECT_DEFINITION } from "../core/object/object-definition.embedded.js";
import { ATTR_DEFINITION } from "../core/attr/attr-definition.embedded.js";
import { VALIDATOR_DEFINITION } from "../core/validator/validator-definition.embedded.js";
import { IDENTITY_DEFINITION } from "../core/identity/identity-definition.embedded.js";
import { INDEX_DEFINITION } from "../core/index/index-definition.embedded.js";
import { RELATIONSHIP_DEFINITION } from "../core/relationship/relationship-definition.embedded.js";
import { DOCUMENTATION_DEFINITION } from "../core/documentation/documentation-definition.embedded.js";
import { ORIGIN_DEFINITION } from "../persistence/origin/origin-definition.embedded.js";
import { SOURCE_DEFINITION } from "../persistence/source/source-definition.embedded.js";
import { DB_DEFINITION } from "../persistence/db/db-definition.embedded.js";
import { VIEW_DEFINITION } from "../presentation/view/view-definition.embedded.js";
import { LAYOUT_DEFINITION } from "../presentation/layout/layout-definition.embedded.js";
import { UI_DEFINITION } from "../presentation/ui/ui-definition.embedded.js";
import { UI_WEB_DEFINITION } from "../presentation/ui-web/ui-web-definition.embedded.js";
import { TEMPLATE_DEFINITION } from "../template/template-definition.embedded.js";
import { PROMPT_DEFINITION } from "../template/prompt-definition.embedded.js";
import { API_DEFINITION } from "../core/api/api-definition.embedded.js";
import { TRANSITION_DEFINITION } from "../core/transition/transition-definition.embedded.js";
import { VIEW_EXPRESSIONS_DEFINITION } from "../persistence/view-expressions/view-expressions-definition.embedded.js";
import { REPORTING_DEFINITION } from "../core/reporting/reporting-definition.embedded.js";
import { REQUIREMENT_DEFINITION } from "../core/requirement/requirement-definition.embedded.js";
import { SYSTEMS_DEFINITION } from "../core/systems/systems-definition.embedded.js";
import { SCREENS_DEFINITION } from "../presentation/screens/screens-definition.embedded.js";
import { RENAMES_DEFINITION } from "../core/renames/renames-definition.embedded.js";

/**
 * Every embedded provider definition the core metamodel composes from. The
 * order is part of the contract: the page builder records the FIRST definition
 * to declare an attr on a type as its provider and default, and every port walks
 * the definitions in this same order. The registry is the authority on what is
 * actually registered.
 */
export const ALL_PROVIDER_DEFINITIONS: readonly ProviderDefinition[] = [
  FIELD_DEFINITION,
  OBJECT_DEFINITION,
  ATTR_DEFINITION,
  VALIDATOR_DEFINITION,
  IDENTITY_DEFINITION,
  INDEX_DEFINITION,
  RELATIONSHIP_DEFINITION,
  DOCUMENTATION_DEFINITION,
  ORIGIN_DEFINITION,
  SOURCE_DEFINITION,
  DB_DEFINITION,
  VIEW_DEFINITION,
  LAYOUT_DEFINITION,
  UI_DEFINITION,
  UI_WEB_DEFINITION,
  TEMPLATE_DEFINITION,
  PROMPT_DEFINITION,
  // The business-rules pack (metaobjects-rules), the view-expressions pack, the
  // reporting pack, the requirements pack and the systems vocabulary (ADR-0070).
  API_DEFINITION,
  TRANSITION_DEFINITION,
  VIEW_EXPRESSIONS_DEFINITION,
  REPORTING_DEFINITION,
  REQUIREMENT_DEFINITION,
  SYSTEMS_DEFINITION,
  SCREENS_DEFINITION,
  RENAMES_DEFINITION,
];
