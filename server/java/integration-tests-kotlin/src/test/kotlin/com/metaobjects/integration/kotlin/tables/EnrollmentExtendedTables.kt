package com.metaobjects.integration.kotlin.tables

import org.jetbrains.exposed.sql.Table

/**
 * Hand-written reference Exposed table + replica view for `EnrollmentExtended` (`enrollments` /
 * `v_enrollment_extended`), the subject of `extended-object-read`. Writes target the table; reads
 * select from the view carrying the joined `programTitle`.
 */
internal object EnrollmentExtendedTable : Table("enrollments") {
    val id = long("id").autoIncrement()
    val programId = long("programId")
    val memberName = varchar("memberName", 80)

    override val primaryKey = PrimaryKey(id)
}

internal object EnrollmentExtendedView : Table("v_enrollment_extended") {
    val id = long("id")
    val programId = long("programId")
    val memberName = varchar("memberName", 80)
    val programTitle = varchar("programTitle", 200)

    override val primaryKey = PrimaryKey(id)
}
