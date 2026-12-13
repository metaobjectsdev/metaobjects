package com.metaobjects.render.extract;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;

/** The patterns that find one named element, each compiled once per element name. */
final class TagPatterns {
    private static final TagPatterns EXACT = new TagPatterns(0);
    private static final TagPatterns ANY_CASE = new TagPatterns(Pattern.CASE_INSENSITIVE);

    /** Names come from a model's reply, so each map is emptied when it is full. */
    static final int LIMIT = 256;

    private final int flags;
    private final Map<String, Pattern> open = new ConcurrentHashMap<>();
    private final Map<String, Pattern> close = new ConcurrentHashMap<>();
    private final Map<String, Pattern> openStart = new ConcurrentHashMap<>();

    private TagPatterns(int flags) { this.flags = flags; }

    static TagPatterns of(boolean caseInsensitive) { return caseInsensitive ? ANY_CASE : EXACT; }

    /** The whole open tag of {@code name}. */
    Pattern open(String name) { return get(open, name, "<", "(\\s[^>]*)?>"); }

    /** The close tag of {@code name}. */
    Pattern close(String name) { return get(close, name, "</", "\\s*>"); }

    /** The start of an open tag of {@code name}, up to the end of the name. */
    Pattern openStart(String name) { return get(openStart, name, "<", "(?=[\\s/>])"); }

    private Pattern get(Map<String, Pattern> compiled, String name, String before, String after) {
        Pattern hit = compiled.get(name);
        if (hit != null) return hit;
        Pattern made = Pattern.compile(before + Pattern.quote(name) + after, flags);
        synchronized (compiled) {
            if (compiled.size() >= LIMIT) compiled.clear();
            compiled.put(name, made);
        }
        return made;
    }

    /** The most patterns any one of this set's maps holds. */
    int held() { return Math.max(open.size(), Math.max(close.size(), openStart.size())); }
}
