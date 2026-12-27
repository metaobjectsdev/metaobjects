package acme.demo

import org.jetbrains.exposed.sql.Table

/**
 * GENERATED — Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it.
 */
object AuthorTable : Table(AuthorNames.SOURCE_PRIMARY_TABLE) {
    val id = long(AuthorNames.ID_COLUMN).autoIncrement()
    val callPurpose = varchar(AuthorNames.CALL_PURPOSE_COLUMN, 40).nullable()

    override val primaryKey = PrimaryKey(id)
}
