package acme.ops

import jakarta.validation.constraints.Size

/**
 * GENERATED — Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it.
 */
data class OrderReport(
    @field:Size(max = 50)
    val status: String? = null,
    val totalCents: Long? = null,
)
