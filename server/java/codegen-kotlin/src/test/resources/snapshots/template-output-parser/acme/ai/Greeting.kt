package acme.ai

/**
 * GENERATED — Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it.
 */
data class Greeting(
    val text: String? = null,
) {
    /** Fluent builder — lets a JAVA caller set a subset of properties. */
    class Builder {
        private var text: String? = null

        fun text(v: String?): Builder {
            this.text = v
            return this
        }

        fun build(): Greeting = Greeting(text = text)
    }

    companion object {
        @JvmStatic
        fun builder(): Builder = Builder()
    }
}
