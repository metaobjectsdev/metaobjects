package acme.shipping;

import jakarta.validation.constraints.*;

/** GENERATED — wire DTO for ShipmentSummary. Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it. */
public record ShipmentSummaryDto(
    @NotNull Long id,
    @NotNull Status status
) {
    public enum Status { PENDING, SHIPPED, DELIVERED }
}
