package com.metaobjects.screens;

import java.util.List;

/** The complete screen map of a loaded model, in canonical fixed order. */
public record ScreenMap(
        List<ScreenPlace> places,
        List<ScreenArrow> arrows) {}
