package acme.report

import org.jetbrains.exposed.sql.Table

/** READ-ONLY VIEW — generated from view metadata; do not insert/update/delete directly. */
/**
 * GENERATED — Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it.
 */
object SalesReportTable : Table("v_sales_report") {
    val id = long("id").nullable()
    val regionName = varchar("region_name", 100).nullable()
    val totalCents = long("total_cents").nullable()
}
