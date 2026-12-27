package acme.ops

/**
 * GENERATED — Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it.
 */
data class OrderReportArgs(
    val orderId: Long? = null,
) {
    /** Fluent builder — lets a JAVA caller set a subset of properties. */
    class Builder {
        private var orderId: Long? = null

        fun orderId(v: Long?): Builder {
            this.orderId = v
            return this
        }

        fun build(): OrderReportArgs = OrderReportArgs(orderId = orderId)
    }

    companion object {
        @JvmStatic
        fun builder(): Builder = Builder()
    }
}
