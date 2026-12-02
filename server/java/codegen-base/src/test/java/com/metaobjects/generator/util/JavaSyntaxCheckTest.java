package com.metaobjects.generator.util;

import com.metaobjects.generator.GeneratorException;
import org.junit.Test;

import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

public class JavaSyntaxCheckTest {

    @Test
    public void withNoJdkCompilerValidJavaIsRefusedNotPassedUnchecked() {
        JavaSyntaxCheck onAJre = new JavaSyntaxCheck(() -> null);
        try {
            onAJre.firstError("Ok.java", "// GENERATED\nrecord Ok(int a) {}\n");
            fail("expected ERR_GEN_SYNTAX: a bare JRE cannot parse generated Java");
        } catch (GeneratorException e) {
            String m = e.getMessage();
            assertTrue(m, m.contains("ERR_GEN_SYNTAX") && m.contains("Ok.java") && m.contains("JDK"));
        }
    }

    @Test
    public void withTheSystemCompilerValidJavaParses() {
        assertTrue(new JavaSyntaxCheck().firstError("Ok.java", "// GENERATED\nrecord Ok(int a) {}\n").isEmpty());
    }
}
