package com.metaobjects.metadata.ktx

import com.metaobjects.MetaData
import com.metaobjects.screens.MetaGroup
import com.metaobjects.screens.MetaGroups

/**
 * Idiomatic Kotlin helpers for field groups (`group.members` / `member.field`, ADR-0075).
 *
 * Delegates to [MetaGroups] so Java and Kotlin share the exact same resolving accessors and
 * section 3 defaults.
 */

/** Return the ordered field names of group [name] on [obj], applying the ADR-0075 defaults. */
fun groupMembers(obj: MetaData, name: String): List<String> = MetaGroups.groupMembers(obj, name)

/** Return the ordered field names of group [name] on this object, applying the ADR-0075 defaults. */
@JvmName("groupMembersExt")
fun MetaData.groupMembers(name: String): List<String> = MetaGroups.groupMembers(this, name)

/** All effective `group.members` groups on this object, in effective order. */
fun MetaData.groups(): List<MetaGroup> = MetaGroups.groups(this)

/** Find an effective `group.members` group on this object by [name], or null. */
fun MetaData.group(name: String): MetaGroup? = MetaGroups.group(this, name)
