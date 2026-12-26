// ADR-0070 Amendment 3 — the rules on a `credential` that no reference facet states: it has one
// issuer, and its @maxAge is a duration. Every port implements the same rules WITH THE SAME
// MESSAGE TEXT; `error-credential-*` and `systems-credential-link` under fixtures/conformance/
// are the contract.
//
//   C1 ERR_BAD_ATTR_VALUE   a credential sets both @issuerSystem and @issuerOrganization
//   C2 ERR_BAD_ATTR_VALUE   @maxAge is not an unsigned ISO 8601 duration (`P365D`, `P1Y`, `PT12H`)

import type { MetaData } from "../shared/meta-data.js";
import { ParseError } from "../errors.js";
import { TYPE_CREDENTIAL, TYPE_ORGANIZATION, TYPE_ROLE, TYPE_SYSTEM } from "../shared/base-types.js";
import { ISO_DURATION_RE } from "../core/reporting/reporting-constants.js";
import { lookupReference } from "./symbol-table.js";
import {
  CREDENTIAL_ATTR_ISSUER_ORGANIZATION,
  CREDENTIAL_ATTR_ISSUER_SYSTEM,
  CREDENTIAL_ATTR_MAX_AGE,
  ROLE_ATTR_HELD_BY,
  ROLE_ATTR_HOLDS,
  ROLE_SUBTYPE_SERVICE,
  ROLE_SUBTYPE_TOKEN,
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

/**
 * ADR-0070 Amendment 9 — a `role.service` may list a `role.token` in `@holds` only when that
 * token's `@heldBy` names the service role's system. The owner of the token still decides.
 */
export function validateTokenHolds(root: MetaData): ParseError[] {
  const errors: ParseError[] = [];
  for (const system of root.children()) {
    if (system.type !== TYPE_SYSTEM) continue;
    for (const role of system.children()) {
      if (role.type !== TYPE_ROLE || role.subType !== ROLE_SUBTYPE_SERVICE) continue;
      const rawHolds = role.attr(ROLE_ATTR_HOLDS);
      const refs = typeof rawHolds === "string"
        ? (rawHolds === "" ? [] : [rawHolds])
        : Array.isArray(rawHolds)
          ? rawHolds.filter((v): v is string => typeof v === "string" && v !== "")
          : [];
      for (const ref of refs) {
        const found = lookupReference(role, ROLE_ATTR_HOLDS, ref, { targetType: TYPE_ROLE, targetSubTypes: [ROLE_SUBTYPE_TOKEN] });
        if (found.ambiguous !== undefined || found.path === undefined) continue;
        const token = found.path[found.path.length - 1];
        if (token === undefined || token.type !== TYPE_ROLE || token.subType !== ROLE_SUBTYPE_TOKEN) continue;
        const tokenTop = found.path[0]!;
        const tokenAddress = `${tokenTop.resolutionKey()}.${token.name}`;
        const heldByRaw = token.attr(ROLE_ATTR_HELD_BY);
        let heldByNode: MetaData | undefined;
        if (typeof heldByRaw === "string" && heldByRaw !== "") {
          const heldFound = lookupReference(token, ROLE_ATTR_HELD_BY, heldByRaw, { targetType: [TYPE_ORGANIZATION, TYPE_SYSTEM] });
          if (heldFound.ambiguous === undefined && heldFound.path !== undefined) {
            heldByNode = heldFound.path[heldFound.path.length - 1];
          }
        }
        if (heldByNode === system) continue;
        const message =
          heldByNode === undefined
            ? `role.service "${system.name}.${role.name}" @${ROLE_ATTR_HOLDS} "${tokenAddress}", which declares no @${ROLE_ATTR_HELD_BY}; a role may hold a token only when the token's @${ROLE_ATTR_HELD_BY} names its system "${system.resolutionKey()}".`
            : `role.service "${system.name}.${role.name}" @${ROLE_ATTR_HOLDS} "${tokenAddress}", whose @${ROLE_ATTR_HELD_BY} is "${heldByNode.resolutionKey()}" (${heldByNode.type}.${heldByNode.subType}), not system "${system.resolutionKey()}"; the owner of the token decides which system may hold it.`;
        errors.push(new ParseError(message, { code: "ERR_TOKEN_NOT_HELD_BY_SYSTEM", source: role.source }));
      }
    }
  }
  return errors;
}
