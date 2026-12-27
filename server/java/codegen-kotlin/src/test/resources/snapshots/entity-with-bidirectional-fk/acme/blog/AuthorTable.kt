package acme.blog

import org.jetbrains.exposed.sql.Table

/**
 * GENERATED — Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it.
 */
object AuthorTable : Table("authors") {
    val id = long("id").autoIncrement()
    val name = varchar("name", 100).nullable()

    override val primaryKey = PrimaryKey(id)
}
