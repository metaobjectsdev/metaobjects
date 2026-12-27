package acme.blog

import org.jetbrains.exposed.sql.ReferenceOption
import org.jetbrains.exposed.sql.Table

/**
 * GENERATED — Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it.
 */
object PostTable : Table("posts") {
    val id = long("id").autoIncrement()
    val title = varchar("title", 255).nullable()
    val authorId = long("author_id").references(AuthorTable.id, onDelete = ReferenceOption.CASCADE)

    override val primaryKey = PrimaryKey(id)
}
