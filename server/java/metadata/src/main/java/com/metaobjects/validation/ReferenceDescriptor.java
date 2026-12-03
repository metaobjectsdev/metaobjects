package com.metaobjects.validation;

/**
 * Declares that an attribute on a node is a cross-reference to another node: the attribute name
 * plus its {@link ReferenceFacet}. A provider either attaches these to its type definition in
 * code, or (the data form) sets {@code ref} on the attribute in its definition file
 * ({@code spec/metamodel-definitions.md}); the registry-derived walk enforces both against the
 * symbol table, so {@code @objectRef}/{@code @references}/future kinds are validated uniformly,
 * and a downstream provider's reference attr is covered for free.
 *
 * @param attr  the attr carrying the reference value (e.g. "objectRef")
 * @param facet what the value must resolve to, and the codes raised when it does not
 */
public record ReferenceDescriptor(String attr, ReferenceFacet facet) {}
