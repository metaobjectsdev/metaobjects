package com.metaobjects.screens;

/** One place on the screen map. */
public record ScreenPlace(
        String name,
        String kind,
        String title,
        String parent,
        String object,
        String group) {}
