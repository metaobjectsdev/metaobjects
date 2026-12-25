package com.metaobjects.metadata.ktx

import com.metaobjects.MetaData
import com.metaobjects.screens.GroupViewEntry
import com.metaobjects.screens.MetaGroup
import com.metaobjects.screens.MetaGroups

/**
 * Idiomatic Kotlin helpers for view groups (`group.views`, ADR-0075).
 *
 * Delegates to [MetaGroups] so Java and Kotlin share the exact same resolving accessors and
 * section 3.3 defaults.
 */

/** Return the ordered view entries of group [name] on [obj], applying the ADR-0075 defaults. */
fun groupViews(obj: MetaData, name: String): List<GroupViewEntry> = MetaGroups.groupViews(obj, name)

/** Return the ordered view entries of group [name] on this object, applying the ADR-0075 defaults. */
@JvmName("groupViewsExt")
fun MetaData.groupViews(name: String): List<GroupViewEntry> = MetaGroups.groupViews(this, name)

/** All effective `group.views` groups on this object, in effective order. */
fun MetaData.groups(): List<MetaGroup> = MetaGroups.groups(this)

/** Find an effective `group.views` group on this object by [name], or null. */
fun MetaData.group(name: String): MetaGroup? = MetaGroups.group(this, name)
