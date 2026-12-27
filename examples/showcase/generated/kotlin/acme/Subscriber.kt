package acme

import com.fasterxml.jackson.annotation.JsonIgnoreProperties
import jakarta.validation.constraints.NotNull
import jakarta.validation.constraints.Size
import java.time.Instant

/**
 * GENERATED — Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it.
 */
@JsonIgnoreProperties(ignoreUnknown = true)
data class Subscriber(
    val id: Long? = null,
    @field:NotNull
    @field:Size(min = 1, max = 320)
    val email: String,
    val name: String? = null,
    @field:NotNull
    val status: SubscriberStatus,
    val createdAt: Instant? = null,
) {
    /** Fluent builder — lets a JAVA caller set a subset of properties. */
    class Builder {
        private var id: Long? = null
        private var email: String? = null
        private var name: String? = null
        private var status: SubscriberStatus? = null
        private var createdAt: Instant? = null

        fun id(v: Long?): Builder {
            this.id = v
            return this
        }

        fun email(v: String?): Builder {
            this.email = v
            return this
        }

        fun name(v: String?): Builder {
            this.name = v
            return this
        }

        fun status(v: SubscriberStatus?): Builder {
            this.status = v
            return this
        }

        fun createdAt(v: Instant?): Builder {
            this.createdAt = v
            return this
        }

        fun build(): Subscriber = Subscriber(
            id = id,
            email = requireNotNull(email) { "email is required" },
            name = name,
            status = requireNotNull(status) { "status is required" },
            createdAt = createdAt,
        )
    }

    companion object {
        @JvmStatic
        fun builder(): Builder = Builder()
    }
}
