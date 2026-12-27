package acme.catalog

import org.jetbrains.exposed.sql.Table

/**
 * GENERATED — Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it.
 */
object ProductTable : Table("products") {
    val id = long("id").autoIncrement()
    val name = varchar("name", 40)
    val price = portableDecimal("price", 10, 2).nullable()
    val rating = float("rating").nullable()

    override val primaryKey = PrimaryKey(id)
}
