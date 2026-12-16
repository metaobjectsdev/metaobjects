// ADR-0070 Amendment 3 — the rules on a `credential` that no reference facet states: it has one
// issuer, and its @maxAge is a duration. Every port implements the same rules WITH THE SAME
// MESSAGE TEXT; `error-credential-*` and `systems-credential-link` under fixtures/conformance/
// are the contract.
//
//   C1 ERR_BAD_ATTR_VALUE   a credential sets both @issuerSystem and @issuerOrganization
//   C2 ERR_BAD_ATTR_VALUE   @maxAge is not an unsigned ISO 8601 duration (`P365D`, `P1Y`, `PT12H`)

import type { MetaData } from "../shared/meta-data.js";
import { ParseError } from "../errors.js";
import { TYPE_CREDENTIAL, TYPE_SYSTEM } from "../shared/base-types.js";
import { ISO_DURATION_RE } from "../core/reporting/reporting-constants.js";
import {
  CREDENTIAL_ATTR_ISSUER_ORGANIZATION,
  CREDENTIAL_ATTR_ISSUER_SYSTEM,
  CREDENTIAL_ATTR_MAX_AGE,
} from "../core/systems/systems-constants.js";

export function validateCredentials(root: MetaData): ParseError[] {
  const errors: ParseError[] = [];
  for (const system of root.children()) {
    if (system.type !== TYPE_SYSTEM) continue;
    for (const credential of system.children()) {
      if (credential.type !== TYPE_CREDENTIAL) continue;
      const label = `credential.${credential.subType} "${system.name}.${credential.name}"`;
      const fail = (message: string): void => {
        errors.push(new ParseError(message, { code: "ERR_BAD_ATTR_VALUE", source: credential.source }));
      };
      if (
        credential.attr(CREDENTIAL_ATTR_ISSUER_SYSTEM) !== undefined &&
        credential.attr(CREDENTIAL_ATTR_ISSUER_ORGANIZATION) !== undefined
      ) {
        fail(
          `${label} sets both @${CREDENTIAL_ATTR_ISSUER_SYSTEM} and @${CREDENTIAL_ATTR_ISSUER_ORGANIZATION}; a credential has one issuer, so remove one.`,
        );
      }
      const maxAge = credential.attr(CREDENTIAL_ATTR_MAX_AGE);
      if (maxAge !== undefined && !(typeof maxAge === "string" && maxAge.startsWith("P") && ISO_DURATION_RE.test(maxAge))) {
        fail(
          `${label} attribute '@${CREDENTIAL_ATTR_MAX_AGE}' has value '${String(maxAge)}', which is not an ISO 8601 duration (for example P365D, P1Y or PT12H).`,
        );
      }
    }
  }
  return errors;
}
