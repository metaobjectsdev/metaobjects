package acme.report

import jakarta.validation.constraints.Size

/**
 * GENERATED — Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it.
 */
data class SalesReport(
    val id: Long? = null,
    @field:Size(max = 100)
    val regionName: String? = null,
    val totalCents: Long? = null,
)
