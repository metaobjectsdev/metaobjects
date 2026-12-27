package acme.catalog

import com.fasterxml.jackson.annotation.JsonIgnoreProperties
import com.fasterxml.jackson.databind.annotation.JsonDeserialize
import com.fasterxml.jackson.databind.annotation.JsonSerialize
import jakarta.validation.constraints.NotNull
import jakarta.validation.constraints.Size
import java.math.BigDecimal

/**
 * GENERATED — Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it.
 */
@JsonIgnoreProperties(ignoreUnknown = true)
data class Product(
    val id: Long? = null,
    @field:NotNull
    @field:Size(min = 1, max = 40)
    val name: String,
    @get:JsonSerialize(using = MetaDecimalWire.Serializer::class)
    @param:JsonDeserialize(using = MetaDecimalWire.Deserializer::class)
    val price: BigDecimal? = null,
    val rating: Float? = null,
) {
    /** Fluent builder — lets a JAVA caller set a subset of properties. */
    class Builder {
        private var id: Long? = null
        private var name: String? = null
        private var price: BigDecimal? = null
        private var rating: Float? = null

        fun id(v: Long?): Builder {
            this.id = v
            return this
        }

        fun name(v: String?): Builder {
            this.name = v
            return this
        }

        fun price(v: BigDecimal?): Builder {
            this.price = v
            return this
        }

        fun rating(v: Float?): Builder {
            this.rating = v
            return this
        }

        fun build(): Product = Product(
            id = id,
            name = requireNotNull(name) { "name is required" },
            price = price,
            rating = rating,
        )
    }

    companion object {
        @JvmStatic
        fun builder(): Builder = Builder()
    }
}
