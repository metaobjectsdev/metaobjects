package acme.shipping;

import jakarta.validation.constraints.*;

/** GENERATED — wire DTO for Parcel. Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it. */
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown = true)
public record ParcelDto(
    @NotNull Long id,
    @NotNull Status phase
) {
    public enum Status { PENDING, SHIPPED, DELIVERED }

    /** A fluent builder, so a caller can set a subset of the components. */
    public static Builder builder() { return new Builder(); }

    /** Builds a {@link ParcelDto}; an unset component stays null. */
    public static final class Builder {
        private Long id;
        private Status phase;

        private Builder() {}

        public Builder id(Long v) { this.id = v; return this; }
        public Builder phase(Status v) { this.phase = v; return this; }

        public ParcelDto build() { return new ParcelDto(id, phase); }
    }
}
