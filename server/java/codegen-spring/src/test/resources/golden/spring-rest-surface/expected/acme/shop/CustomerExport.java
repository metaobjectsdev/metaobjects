package acme.shop;

import java.util.List;

/**
 * GENERATED — the CSV export of the Customer list: its columns,
 * each cell's wire form, and the CSV body. The
 * route reads {@link #MAX_ROWS}; the shared {@link ReportExportWriter} writes the bytes.
 */
public final class CustomerExport {
    private CustomerExport() {}

    /** The most rows one export answers; one more is 400 export_too_large. */
    public static final int MAX_ROWS = 100000;

    /** The exported fields, in order: the CSV header row. */
    public static final List<String> FIELDS = List.of("id", "name", "status", "balance", "createdAt");

    /** One row's cells in wire form: currency as integer minor units, a date as YYYY-MM-DD,
     *  a decimal as the wire setting writes it, a boolean as true/false, null as null. */
    public static List<ReportExportWriter.Cell> cells(CustomerDto row) {
        return List.of(
                ReportExportWriter.raw(row.id()),
                ReportExportWriter.text(row.name()),
                ReportExportWriter.text(row.status()),
                ReportExportWriter.decimal(row.balance()),
                ReportExportWriter.raw(row.createdAt()));
    }

    /** The rows as RFC 4180 CSV bytes (UTF-8). */
    public static byte[] csv(List<CustomerDto> rows) {
        return ReportExportWriter.csv(FIELDS, rows.stream().map(CustomerExport::cells).toList());
    }
}
