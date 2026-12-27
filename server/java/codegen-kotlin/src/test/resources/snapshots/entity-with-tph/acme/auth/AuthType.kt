package acme.auth

import kotlinx.serialization.Serializable

/**
 * GENERATED — Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it.
 */
@Serializable
enum class AuthType {
    Bridge,
    Coupon,
    Permit,
}
