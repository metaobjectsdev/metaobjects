package acme.demo

import org.jetbrains.exposed.sql.Table
import org.jetbrains.exposed.sql.javatime.date

/**
 * GENERATED — Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it.
 */
object AuthorTable : Table("authors") {
    val id = long("id").autoIncrement()
    val name = varchar("name", 100)
    val bio = text("bio").nullable()
    val age = integer("age").nullable()
    val active = bool("active").nullable()
    val ratio = double("ratio").nullable()
    val birthday = date("birthday").nullable()
    val createdAt = instantWithTimeZone("created_at").nullable()

    override val primaryKey = PrimaryKey(id)
}
