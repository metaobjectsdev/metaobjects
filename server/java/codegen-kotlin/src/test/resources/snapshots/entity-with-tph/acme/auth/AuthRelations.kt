package acme.auth

import org.jetbrains.exposed.sql.Query
import org.jetbrains.exposed.sql.selectAll

/**
 * GENERATED — extension fns for `Auth` to-many relationships. Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it.
 */
/** Query `Auth.lines` (cardinality=many) on the AuthLine side. */
fun AuthTable.linesQuery(authId: Long): Query =
    AuthLineTable.selectAll().where { AuthLineTable.authId eq authId }
