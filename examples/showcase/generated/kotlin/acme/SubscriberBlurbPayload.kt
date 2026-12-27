package acme

import jakarta.validation.constraints.NotNull

/**
 * GENERATED — Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it.
 */
data class SubscriberBlurbPayload(
    val name: String? = null,
    @field:NotNull
    val status: SubscriberBlurbPayloadStatus,
) {
    /** Fluent builder — lets a JAVA caller set a subset of properties. */
    class Builder {
        private var name: String? = null
        private var status: SubscriberBlurbPayloadStatus? = null

        fun name(v: String?): Builder {
            this.name = v
            return this
        }

        fun status(v: SubscriberBlurbPayloadStatus?): Builder {
            this.status = v
            return this
        }

        fun build(): SubscriberBlurbPayload = SubscriberBlurbPayload(
            name = name,
            status = requireNotNull(status) { "status is required" },
        )
    }

    companion object {
        @JvmStatic
        fun builder(): Builder = Builder()
    }
}
