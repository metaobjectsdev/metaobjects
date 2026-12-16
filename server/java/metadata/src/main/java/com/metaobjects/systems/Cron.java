/*
 * Copyright 2026 Doug Mealing LLC dba Meta Objects
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
package com.metaobjects.systems;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * {@code app.job @schedule}, a five-field cron expression in UTC, read into the values each field
 * matches. The core rule {@code ERR_SCHEDULE_BREAKS_PROMISE} ({@link SystemsRules}) judges a job's
 * schedule with it. Mirrors {@code server/typescript/packages/metadata/src/core/systems/cron.ts}.
 *
 * <p>What cron implementations disagree on is refused, not guessed: a day field that starts with
 * {@code *} but is not {@code *} beside a restricted other day field ({@code 0 0 *&#47;2 * 1}), a
 * range that wraps ({@code 22-2}), and a step on a single value ({@code 5/15}).</p>
 */
public final class Cron {

    private Cron() {}

    /**
     * Each field's matching values, sorted; {@code null} for {@code *}, every value. A job runs
     * when EITHER day field matches if both are restricted. {@code weekday} counts 1 (Monday) to
     * 7 (Sunday).
     */
    public record Schedule(List<Integer> minute, List<Integer> hour, List<Integer> day,
                           List<Integer> month, List<Integer> weekday) {}

    /** A cron line read: the {@link Schedule}, or why it has no one meaning. Exactly one is non-null. */
    public record Reading(Schedule schedule, String why) {}

    private record Field(String name, int min, int max, List<String> names) {}

    private static final List<String> WEEKDAYS = List.of("sun", "mon", "tue", "wed", "thu", "fri", "sat");
    private static final List<String> MONTHS =
        List.of("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec");

    private static final List<Field> FIELDS = List.of(
        new Field("minute", 0, 59, null),
        new Field("hour", 0, 23, null),
        new Field("day of month", 1, 31, null),
        new Field("month", 1, 12, MONTHS),
        new Field("day of week", 0, 7, WEEKDAYS));

    private static final Pattern DIGITS = Pattern.compile("^[0-9]+$");
    private static final Pattern PART = Pattern.compile("^([^/-]+)(?:-([^/-]+))?(?:/([0-9]+))?$");
    private static final Pattern WHITESPACE = Pattern.compile("\\s+");

    private static final class NotCron extends RuntimeException {
        NotCron(String message) {
            super(message, null, false, false);
        }
    }

    /**
     * A digit string read as TypeScript's {@code Number()} reads it: a double, so a field of any
     * length is a value (out of range when too big), never an overflow that throws past the reader.
     */
    private static double number(String digits) {
        return Double.parseDouble(digits);
    }

    /**
     * A non-negative whole double written as JavaScript writes it, so a message names the value
     * exactly as the TypeScript reader's does: plain digits below 1e21 (the shortest round-trip
     * digits padded with zeros), exponent form ({@code 1e+29}) from 1e21 up.
     */
    static String jsNumber(double n) {
        if (Double.isInfinite(n)) return "Infinity";
        // Double.toString is the shortest round-trip form (JDK 19+), as JavaScript's is.
        BigDecimal d = new BigDecimal(Double.toString(n)).stripTrailingZeros();
        if (n < 1e21) return d.toPlainString();
        String digits = d.unscaledValue().toString();
        int exponent = d.precision() - d.scale() - 1;
        String mantissa = digits.length() == 1 ? digits : digits.charAt(0) + "." + digits.substring(1);
        return mantissa + "e+" + exponent;
    }

    private static double value(String text, Field f) {
        int named = f.names() == null ? -1 : f.names().indexOf(text.toLowerCase(Locale.ROOT));
        if (named >= 0) return named + f.min();
        if (!DIGITS.matcher(text).matches()) throw new NotCron("\"" + text + "\" is not a " + f.name());
        double n = number(text);
        if (n < f.min() || n > f.max()) {
            throw new NotCron(f.name() + " " + jsNumber(n) + " is outside " + f.min() + " to " + f.max());
        }
        return n;
    }

    /** The values one field matches, sorted, Sunday as 7; {@code null} for {@code *}, every value. */
    private static List<Integer> matches(String text, Field f) {
        if (text.equals("*")) return null;
        TreeSet<Integer> out = new TreeSet<>();
        for (String part : text.split(",", -1)) {
            Matcher m = PART.matcher(part);
            if (!m.matches()) throw new NotCron("\"" + part + "\" is not a " + f.name());
            String from = m.group(1);
            String to = m.group(2);
            String step = m.group(3);
            double stepBy = step == null ? 1d : number(step);
            if (step != null && stepBy == 0) throw new NotCron("\"" + part + "\" steps by 0");
            if (from.equals("*") && to != null) throw new NotCron("\"" + part + "\" is not a " + f.name());
            if (step != null && !from.equals("*") && to == null) {
                throw new NotCron("cron implementations read \"" + part + "\", a step on a single value, differently: write the range ("
                    + from + "-" + f.max() + "/" + step + ")");
            }
            // Day of week counts to 7 so that a range may end on Sunday (5-7); `*` stops at Saturday.
            int last = f.max() == 7 ? 6 : f.max();
            double lo = from.equals("*") ? f.min() : value(from, f);
            double hi = from.equals("*") ? last : to == null ? lo : value(to, f);
            if (hi < lo) throw new NotCron("\"" + part + "\" ends before it starts");
            for (double v = lo; v <= hi; v += stepBy) {
                int iv = (int) v;
                out.add(f.max() == 7 ? (iv % 7 == 0 ? 7 : iv % 7) : iv);
            }
        }
        return List.copyOf(out);
    }

    /** A cron expression's five fields, or why it has no one meaning. */
    public static Reading read(String text) {
        String trimmed = text.strip();
        String[] fields = trimmed.isEmpty() ? new String[]{""} : WHITESPACE.split(trimmed);
        if (fields.length != FIELDS.size()) {
            return new Reading(null, "it has " + fields.length + " field" + (fields.length == 1 ? "" : "s")
                + ", and a schedule is a five-field cron expression");
        }
        try {
            List<List<Integer>> values = new ArrayList<>();
            for (int i = 0; i < fields.length; i++) values.add(matches(fields[i], FIELDS.get(i)));
            List<Integer> day = values.get(2);
            List<Integer> weekday = values.get(4);
            if (day != null && weekday != null && (fields[2].startsWith("*") || fields[4].startsWith("*"))) {
                return new Reading(null, "cron implementations disagree on whether \"" + fields[2] + "\" and \""
                    + fields[4] + "\" must both match or either may: list the days instead of stepping over \"*\"");
            }
            return new Reading(new Schedule(values.get(0), values.get(1), day, values.get(3), weekday), null);
        } catch (NotCron e) {
            return new Reading(null, e.getMessage());
        }
    }
}
