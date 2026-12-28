// The columns a reference joins on, for the generators that turn one into a relation or a join.

import type { MetaObject, MetaReferenceIdentity, ReferenceKeyPair } from "@metaobjectsdev/metadata";

/**
 * Every column pair of a reference over more than one column, or undefined for a one-column
 * reference. Throws when the two sides differ in number: a join on the columns that do pair would
 * match other rows.
 */
export function compositeKeyPairs(holder: MetaObject, ref: MetaReferenceIdentity): readonly ReferenceKeyPair[] | undefined {
  if (ref.fields.length < 2) return undefined;
  const pairs = ref.keyPairs();
  if (pairs === undefined) {
    throw new Error(
      `identity.reference "${ref.name}" on "${holder.name}" has ${ref.fields.length} @fields ` +
        `(${ref.fields.join(", ")}), which do not match the key of "${ref.referencesRaw}" one for one. ` +
        `Name the referenced fields: @references: "<Entity>.<field>,<field>".`,
    );
  }
  return pairs;
}
