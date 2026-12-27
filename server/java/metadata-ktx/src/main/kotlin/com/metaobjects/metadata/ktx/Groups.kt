package com.metaobjects.metadata.ktx

import com.metaobjects.MetaData
import com.metaobjects.field.InputMode
import com.metaobjects.screens.GroupViewEntry
import com.metaobjects.screens.MetaGroup
import com.metaobjects.screens.MetaGroups

/**
 * Idiomatic Kotlin helpers for view groups (`group.views`, ADR-0075).
 *
 * Delegates to [MetaGroups] so Java and Kotlin share the exact same resolving accessors and
 * section 3.3 defaults.
 */

/** Return the flat ordered view entries of group [name] on [obj], opening nested sections in place. */
fun groupViews(obj: MetaData, name: String): List<GroupViewEntry> = MetaGroups.groupViews(obj, name)

/** Return the flat ordered view entries of group [name] on this object, opening nested sections in place. */
@JvmName("groupViewsExt")
fun MetaData.groupViews(name: String): List<GroupViewEntry> = MetaGroups.groupViews(this, name)

/** Return the distinct settable fields of [obj]'s `create` or `update` group, sections included. */
fun groupSettableFields(obj: MetaData, mode: InputMode): List<MetaData> = MetaGroups.groupSettableFields(obj, mode)

/** Return the distinct settable fields of this object's `create` or `update` group, sections included. */
@JvmName("groupSettableFieldsExt")
fun MetaData.groupSettableFields(mode: InputMode): List<MetaData> = MetaGroups.groupSettableFields(this, mode)

/** All effective `group.views` groups on this object, in effective order. */
fun MetaData.groups(): List<MetaGroup> = MetaGroups.groups(this)

/** Find an effective `group.views` group on this object by [name], or null. */
fun MetaData.group(name: String): MetaGroup? = MetaGroups.group(this, name)
