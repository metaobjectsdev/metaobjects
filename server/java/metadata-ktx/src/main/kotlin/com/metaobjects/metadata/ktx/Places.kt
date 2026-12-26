package com.metaobjects.metadata.ktx

import com.metaobjects.MetaData
import com.metaobjects.screens.ScreenMap
import com.metaobjects.screens.ScreenMaps

/**
 * Idiomatic Kotlin helpers for screens places and the screen map (`place.page`, `@opens`).
 *
 * Delegates to [ScreenMaps] so Java and Kotlin share the exact same place resolution,
 * free/written arrow derivation, and canonical fixed ordering.
 */

/** Return the complete screen map (places and arrows, free and written) of [root] in canonical fixed order. */
fun screenMap(root: MetaData): ScreenMap = ScreenMaps.screenMap(root)

/** Return the complete screen map (places and arrows, free and written) of this root in canonical fixed order. */
@JvmName("screenMapExt")
fun MetaData.screenMap(): ScreenMap = ScreenMaps.screenMap(this)
