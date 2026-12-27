package acme.auth

import org.jetbrains.exposed.sql.Table

/**
 * GENERATED — Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it.
 */
object AuthTable : Table("auths") {
    val id = long("id").autoIncrement()
    val type = customEnumeration("type", "TEXT", { v -> AuthType.valueOf(v as String) }, { e -> e.name }).nullable()
    val reference = varchar("reference", 80)
    val quantity = integer("quantity").nullable()
    val couponAmount = portableDecimal("coupon_amount", 10, 2).nullable()
    val permitNumber = varchar("permit_number", 80).nullable()

    override val primaryKey = PrimaryKey(id)
}
