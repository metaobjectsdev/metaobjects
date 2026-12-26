package acme.auth

/**
 * GENERATED — per-entity FR-009 filter and sort allowlist for AuthLine.
 * FIELDS lists the filterable field names; OPS_BY_FIELD constrains the
 * operator vocabulary for each field by its subtype. RULES, SORT and
 * FIELD_NAMES are what ListQueryParser reads.
 */
object AuthLineFilterAllowlist {
    val FIELDS: Set<String> = emptySet()

    val OPS_BY_FIELD: Map<String, Set<String>> = emptyMap()

    val RULES: Map<String, ListFilterRule> = emptyMap()

    val SORT: Map<String, ListSortRule> = emptyMap()

    val FIELD_NAMES: Set<String> = setOf("id", "label")
}
