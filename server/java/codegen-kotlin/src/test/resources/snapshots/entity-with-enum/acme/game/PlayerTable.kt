package acme.game

import org.jetbrains.exposed.sql.Table

/**
 * GENERATED — Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it.
 */
object PlayerTable : Table("players") {
    val id = long("id").autoIncrement()
    val username = varchar("username", 50).nullable()
    val status = customEnumeration("status", "TEXT", { v -> PlayerStatus.valueOf(v as String) }, { e -> e.name }).nullable()

    override val primaryKey = PrimaryKey(id)
}
