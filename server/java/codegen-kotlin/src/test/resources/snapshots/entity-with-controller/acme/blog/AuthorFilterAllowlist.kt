package acme.blog

/**
 * GENERATED — per-entity FR-009 filter and sort allowlist for Author.
 * FIELDS lists the filterable field names; OPS_BY_FIELD constrains the
 * operator vocabulary for each field by its subtype. RULES, SORT and
 * FIELD_NAMES are what ListQueryParser reads.
 */
object AuthorFilterAllowlist {
    val FIELDS: Set<String> = setOf("id", "name")

    val OPS_BY_FIELD: Map<String, Set<String>> = mapOf(
        "id" to setOf("eq", "in"),
        "name" to setOf("eq", "ne", "in", "like", "isNull"),
    )

    val RULES: Map<String, ListFilterRule> = mapOf(
        "id" to ListFilterRule(ListValueKind.NUMBER, listOf("eq", "in"), integer = true),
        "name" to ListFilterRule(ListValueKind.STRING, listOf("eq", "ne", "in", "like", "isNull")),
    )

    val SORT: Map<String, ListSortRule> = mapOf("name" to ListSortRule("desc"))

    val FIELD_NAMES: Set<String> = setOf("id", "name")
}
