package acme.shipping;

import jakarta.validation.constraints.*;

/** GENERATED — wire DTO for Crate. Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it. */
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown = true)
public record CrateDto(
    @NotNull Long id,
    @NotNull Status stage
) {
    public enum Status { PENDING, SHIPPED, DELIVERED }

    /** A fluent builder, so a caller can set a subset of the components. */
    public static Builder builder() { return new Builder(); }

    /** Builds a {@link CrateDto}; an unset component stays null. */
    public static final class Builder {
        private Long id;
        private Status stage;

        private Builder() {}

        public Builder id(Long v) { this.id = v; return this; }
        public Builder stage(Status v) { this.stage = v; return this; }

        public CrateDto build() { return new CrateDto(id, stage); }
    }
}
