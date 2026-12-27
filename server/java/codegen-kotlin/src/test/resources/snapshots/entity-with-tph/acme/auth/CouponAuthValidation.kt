package acme.auth

import jakarta.validation.constraints.NotNull
import jakarta.validation.constraints.Size
import java.math.BigDecimal

/**
 * GENERATED — Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it.
 * FR-036 validation-only shape for the CouponAuth TPH subtype: the base controller's
 * per-subtype POST/PATCH validates present values against these field constraints
 * (the folded union base data class is annotation-free). Never persisted or bound.
 */
data class CouponAuthValidation(
    val couponAmount: BigDecimal? = null,
    @field:NotNull
    @field:Size(min = 1, max = 80)
    val reference: String? = null,
)
