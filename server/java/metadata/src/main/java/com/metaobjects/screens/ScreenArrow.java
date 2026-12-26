package com.metaobjects.screens;

/** One directed move between two places on the screen map. */
public record ScreenArrow(
        String from,
        String to,
        String kind) {}
