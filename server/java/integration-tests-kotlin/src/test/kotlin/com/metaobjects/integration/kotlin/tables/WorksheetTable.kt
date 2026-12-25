package com.metaobjects.integration.kotlin.tables

import org.jetbrains.exposed.sql.Table

/**
 * Hand-written reference Exposed table for the `Worksheet` entity (`worksheets`), the subject of the
 * `roundtrip-db-default` scenario. `title` has a plain `@default`, which Exposed sends itself;
 * `region` and `priority` have a `@dbDefault`, so `databaseGenerated()` leaves them out of an insert
 * that does not set them and the database works out the value.
 */
internal object WorksheetTable : Table("worksheets") {
    val id = long("id").autoIncrement()
    val label = varchar("label", 40).nullable()
    val title = varchar("title", 40).default("Untitled()")
    val region = varchar("region", 40).databaseGenerated()
    val priority = integer("priority").databaseGenerated()

    override val primaryKey = PrimaryKey(id)
}
