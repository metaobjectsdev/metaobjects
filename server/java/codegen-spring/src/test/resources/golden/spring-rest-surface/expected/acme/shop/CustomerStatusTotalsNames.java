package acme.shop;

import java.util.Map;

/**
 * GENERATED — per-object physical database names for CustomerStatusTotals.
 */
public abstract class CustomerStatusTotalsNames {
    public static final String TYPE = "object";
    public static final String SUB_TYPE = "report";
    /** Short name: unique inside its package; what the object manager takes. */
    public static final String NAME = "CustomerStatusTotals";
    /** Full name: package and name, unique in the whole model; what timers, logs and loader lookups take. */
    public static final String FULL_NAME = "acme::shop::CustomerStatusTotals";

    public static final String SOURCE_PRIMARY_TYPE = "source";
    public static final String SOURCE_PRIMARY_SUB_TYPE = "rdb";
    public static final String SOURCE_PRIMARY_KIND = "view";
    public static final String SOURCE_PRIMARY_VIEW = "v_customer_status_totals";

    public static final String ACTIVE_CUSTOMERS_FIELD = "activeCustomers";
    public static final String ACTIVE_CUSTOMERS_COLUMN = "active_customers";
    public static final String CUSTOMERS_FIELD = "customers";
    public static final String CUSTOMERS_COLUMN = "customers";
    public static final String STATUS_FIELD = "status";
    public static final String STATUS_COLUMN = "status";

    public static final Map<String, String> COLUMNS_BY_FIELD = Map.ofEntries(
        Map.entry("activeCustomers", ACTIVE_CUSTOMERS_COLUMN),
        Map.entry("customers", CUSTOMERS_COLUMN),
        Map.entry("status", STATUS_COLUMN)
    );

    protected CustomerStatusTotalsNames() {}
}
