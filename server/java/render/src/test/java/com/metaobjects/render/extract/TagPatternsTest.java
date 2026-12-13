package com.metaobjects.render.extract;

import org.junit.Test;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotSame;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

/**
 * Replies share the patterns that find their tags. These tests hold the shared patterns to what a
 * pattern compiled for one call finds.
 */
public class TagPatternsTest {

    @Test
    public void aPatternIsCompiledOncePerNameAndCaseRule() {
        assertSame(TagPatterns.of(false).close("reused"), TagPatterns.of(false).close("reused"));
        assertNotSame(TagPatterns.of(false).close("reused"), TagPatterns.of(true).close("reused"));
        for (int round = 0; round < 2; round++) {
            assertNull(Locate.xml("<Reply>a</Reply>", "reply", false));
            assertEquals("<Reply>a</Reply>", Locate.xml("<Reply>a</Reply>", "reply", true));
        }
    }

    @Test
    public void aNameIsReadAsTextNotAsAPattern() {
        assertNull(Locate.xml("<axb>1</axb>", "a.b", false));
        assertEquals("<a.b>1</a.b>", Locate.xml("<a.b>1</a.b>", "a.b", false));
    }

    @Test
    public void namesFromAReplyCannotGrowTheMaps() throws Exception {
        inParallel(t -> {
            for (int i = 0; i < TagPatterns.LIMIT; i++) {
                String name = "name" + t + "_" + i;
                String element = "<" + name + ">v</" + name + ">";
                assertEquals(element, Locate.xml("x " + element + " y", name, false));
                assertTrue(TagPatterns.of(false).held() <= TagPatterns.LIMIT);
            }
        });
    }

    @Test
    public void theSharedCorpusReadsTheSameInAnyOrderAndFromSeveralThreads() throws Exception {
        List<Object[]> cases = new ArrayList<>(ExtractConformanceTest.cases());
        assertFalse(cases.isEmpty());
        Collections.reverse(cases);
        for (Object[] c : cases) read(c);
        inParallel(t -> {
            for (int i = 0; i < cases.size() * 3; i++) read(cases.get((i + t) % cases.size()));
        });
    }

    private static void read(Object[] corpusCase) throws Exception {
        new ExtractConformanceTest((String) corpusCase[0], (Path) corpusCase[1]).classificationAndCanonicalValueMatch();
    }

    private interface Work { void run(int thread) throws Exception; }

    private static void inParallel(Work work) throws Exception {
        int threads = 8;
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        try {
            CountDownLatch start = new CountDownLatch(1);
            List<Future<?>> running = new ArrayList<>();
            for (int t = 0; t < threads; t++) {
                int thread = t;
                running.add(pool.submit(() -> {
                    start.await();
                    work.run(thread);
                    return null;
                }));
            }
            start.countDown();
            for (Future<?> f : running) f.get();
        } finally {
            pool.shutdownNow();
        }
    }
}
