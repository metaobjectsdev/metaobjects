package acme.catalog

/**
 * GENERATED — per-entity FR-009 filter and sort allowlist for Product.
 * FIELDS lists the filterable field names; OPS_BY_FIELD constrains the
 * operator vocabulary for each field by its subtype. RULES, SORT and
 * FIELD_NAMES are what ListQueryParser reads.
 */
object ProductFilterAllowlist {
    val FIELDS: Set<String> = setOf("id", "price", "rating")

    val OPS_BY_FIELD: Map<String, Set<String>> = mapOf(
        "id" to setOf("eq", "in"),
        "price" to setOf("eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull"),
        "rating" to setOf("eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull"),
    )

    val RULES: Map<String, ListFilterRule> = mapOf(
        "id" to ListFilterRule(ListValueKind.NUMBER, listOf("eq", "in"), integer = true),
        "price" to ListFilterRule(ListValueKind.NUMBER, listOf("eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull"), format = "decimal"),
        "rating" to ListFilterRule(ListValueKind.NUMBER, listOf("eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull")),
    )

    val SORT: Map<String, ListSortRule> = mapOf("price" to ListSortRule(), "rating" to ListSortRule())

    val FIELD_NAMES: Set<String> = setOf("id", "name", "price", "rating")
}
