package acme;

import jakarta.validation.constraints.*;

/** GENERATED — value object SubscriberBlurbPayload. Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it. */
public record SubscriberBlurbPayload(
    String name,
    @NotNull Status status
) {
    public enum Status { active, paused, cancelled }

    /** A fluent builder, so a caller can set a subset of the components. */
    public static Builder builder() { return new Builder(); }

    /** Builds a {@link SubscriberBlurbPayload}; an unset component stays null. */
    public static final class Builder {
        private String name;
        private Status status;

        private Builder() {}

        public Builder name(String v) { this.name = v; return this; }
        public Builder status(Status v) { this.status = v; return this; }

        public SubscriberBlurbPayload build() { return new SubscriberBlurbPayload(name, status); }
    }
}
