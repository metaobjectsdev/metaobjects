package acme.auth

import org.jetbrains.exposed.sql.ReferenceOption
import org.jetbrains.exposed.sql.Table

/**
 * GENERATED — Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it.
 */
object AuthLineTable : Table("auth_lines") {
    val id = long("id").autoIncrement()
    val label = varchar("label", 40).nullable()
    val authId = long("auth_id").references(AuthTable.id, onDelete = ReferenceOption.CASCADE)

    override val primaryKey = PrimaryKey(id)
}
