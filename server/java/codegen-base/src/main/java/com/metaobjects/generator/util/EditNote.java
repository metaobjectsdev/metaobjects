package com.metaobjects.generator.util;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * What a generated file's "do not edit" note says about editing it, the one sentence every Java and
 * Kotlin generator writes, and the notes earlier versions wrote where it is now.
 *
 * <p>It must be true on these ports: {@code mvn metaobjects:generate} never merges a hand edit (it
 * leaves the edited file, or replaces it under {@code handEdits: overwrite}) and
 * {@code mvn metaobjects:verify} fails on one.
 *
 * <p>When you change {@link GeneratorUtil#EDIT_NOTE}, move the old text to {@link #RETIRED}: {@code generate} rewrites
 * an unedited file from its recorded hash, and {@code verify} reads this class to say that a file
 * differs only in its note.
 */
public final class EditNote {

    private EditNote() {}

    /** The command that regenerates. */
    public static final String GEN_COMMAND = "mvn metaobjects:generate";

    /** The command that fails on a hand edit. */
    public static final String VERIFY_COMMAND = "mvn metaobjects:verify";

    /** The note. */
    public static final String NOTE = GeneratorUtil.EDIT_NOTE;

    /**
     * Each earlier note, mapped to what a file carrying {@link #NOTE} has in its place beside the
     * note (usually nothing). Add to it; never remove from it. Longest first, so a note is matched
     * before a shorter one inside it.
     */
    private static final Map<String, String> RETIRED = new LinkedHashMap<>();
    static {
        RETIRED.put("DO NOT EDIT: this file is rewritten whole.", "DO NOT EDIT.");
        RETIRED.put("Do not hand-edit; regenerated from metadata.", "");
        RETIRED.put("do not hand-edit. Regenerated from metadata.", "");
        RETIRED.put("Do not hand-edit.", "");
        RETIRED.put("do not hand-edit.", "");
    }

    /**
     * Whether {@code committed} differs from {@code fresh} only in the note: {@code fresh} is what a
     * generator writes now, {@code committed} is what an earlier version wrote from the same model.
     * Code lines are compared exactly. Comment lines are compared as running text, because a note
     * sits on a line of its own now and was part of a sentence before.
     */
    public static boolean differsOnlyInNote(String committed, String fresh) {
        if (committed.equals(fresh) || !prose(fresh).contains(NOTE)) return false;
        if (prose(committed).contains(NOTE)) return false;
        return comparable(committed).equals(comparable(fresh));
    }

    /** The lines of {@code source}, each run of comment lines made into one line of running text. */
    private static List<String> comparable(String source) {
        List<String> out = new ArrayList<>();
        List<String> comment = new ArrayList<>();
        for (String line : source.split("\\R", -1)) {
            String text = commentText(line);
            if (text == null) {
                flush(out, comment);
                out.add(line);
            } else {
                comment.add(text);
            }
        }
        flush(out, comment);
        return out;
    }

    private static void flush(List<String> out, List<String> comment) {
        if (comment.isEmpty()) return;
        String text = squash(String.join(" ", comment)).replace(NOTE, "");
        for (Map.Entry<String, String> e : RETIRED.entrySet()) text = text.replace(e.getKey(), e.getValue());
        out.add("//" + squash(text));
        comment.clear();
    }

    /** Every comment of {@code source} as running text. */
    private static String prose(String source) {
        StringBuilder out = new StringBuilder();
        for (String line : source.split("\\R", -1)) {
            String text = commentText(line);
            if (text != null) out.append(' ').append(text);
        }
        return squash(out.toString());
    }

    /** The words of a comment line, or {@code null} when the line is code. */
    private static String commentText(String line) {
        String t = line.trim();
        if (!t.startsWith("//") && !t.startsWith("/*") && !t.startsWith("*")) return null;
        if (t.startsWith("//")) return t.substring(2).trim();
        if (t.endsWith("*/")) t = t.substring(0, t.length() - 2);
        return t.replaceFirst("^/?\\*+", "").trim();
    }

    private static String squash(String text) {
        return text.replaceAll("\\s+", " ").trim();
    }
}
