package acme.auth

/**
 * GENERATED — per-entity FR-009 filter and sort allowlist for Auth.
 * FIELDS lists the filterable field names; OPS_BY_FIELD constrains the
 * operator vocabulary for each field by its subtype. RULES, SORT and
 * FIELD_NAMES are what ListQueryParser reads.
 */
object AuthFilterAllowlist {
    val FIELDS: Set<String> = setOf("id", "type", "reference", "quantity", "couponAmount", "permitNumber")

    val OPS_BY_FIELD: Map<String, Set<String>> = mapOf(
        "id" to setOf("eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull"),
        "type" to setOf("eq", "ne", "in", "like", "isNull"),
        "reference" to setOf("eq", "ne", "in", "like", "isNull"),
        "quantity" to setOf("eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull"),
        "couponAmount" to setOf("eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull"),
        "permitNumber" to setOf("eq", "ne", "in", "like", "isNull"),
    )

    val RULES: Map<String, ListFilterRule> = mapOf(
        "id" to ListFilterRule(ListValueKind.NUMBER, listOf("eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull"), integer = true),
        "type" to ListFilterRule(ListValueKind.STRING, listOf("eq", "ne", "in", "like", "isNull"), enumValues = listOf("Bridge", "Coupon", "Permit")),
        "reference" to ListFilterRule(ListValueKind.STRING, listOf("eq", "ne", "in", "like", "isNull")),
        "quantity" to ListFilterRule(ListValueKind.NUMBER, listOf("eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull"), integer = true, int32 = true),
        "couponAmount" to ListFilterRule(ListValueKind.NUMBER, listOf("eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull"), format = "decimal"),
        "permitNumber" to ListFilterRule(ListValueKind.STRING, listOf("eq", "ne", "in", "like", "isNull")),
    )

    val SORT: Map<String, ListSortRule> = mapOf(
        "id" to ListSortRule(),
        "type" to ListSortRule(),
        "reference" to ListSortRule("desc"),
    )

    val FIELD_NAMES: Set<String> = setOf("id", "type", "reference", "quantity", "couponAmount", "permitNumber")
}
