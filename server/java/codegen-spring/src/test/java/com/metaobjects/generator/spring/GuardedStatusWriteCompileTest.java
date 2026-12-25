package com.metaobjects.generator.spring;

import com.metaobjects.generator.GeneratorBase;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.registry.SharedRegistryTestBase;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

/**
 * The guarded status write the agent skills teach
 * ({@code agent-context/skills/metaobjects-runtime-ui}), compiled against generated output, so
 * the example cannot go stale unnoticed.
 */
public class GuardedStatusWriteCompileTest extends SharedRegistryTestBase {

    private static final String MODEL = """
        { "metadata.root": { "package": "acme", "children": [
          { "object.entity": { "name": "Order", "children": [
            { "source.rdb": { "@table": "orders" } },
            { "field.long": { "name": "id" } },
            { "field.enum": { "name": "status", "@values": ["PENDING", "PAID"], "@required": true } },
            { "identity.primary": { "name": "pk", "@fields": "id" } }
          ]}}
        ]}}
        """;

    private static final String EXAMPLE = """
        package acme;

        import acme.OrderDto.OrderStatus;
        import com.metaobjects.manager.ObjectManager;
        import java.util.List;

        final class Payments {
            static boolean markPaid(ObjectManager om, long id) {
                int moved = om.inTransaction(oc -> om.execute(oc,
                    "UPDATE " + OrderNames.SOURCE_PRIMARY_TABLE
                    + " SET " + OrderNames.STATUS_COLUMN + " = ?"
                    + " WHERE " + OrderNames.ID_COLUMN + " = ? AND " + OrderNames.STATUS_COLUMN + " = ?",
                    List.of(OrderStatus.PAID.name(), id, OrderStatus.PENDING.name())));
                return moved > 0;
            }
        }
        """;

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    @Test
    public void theTaughtGuardedWriteCompilesAgainstTheGeneratedNamesAndEnum() throws Exception {
        Path gen = tmp.newFolder("gen").toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(
            tmp.newFolder("ws").toPath(), "guarded-write", MODEL);
        for (GeneratorBase g : List.of(new SpringDtoGenerator(), new SpringNamesGenerator())) {
            g.setArgs(Map.of("outputDir", gen.toString()));
            g.execute(loader);
        }
        Files.writeString(gen.resolve("acme/Payments.java"), EXAMPLE);
        SpringTestFixtures.compileGenerated(gen, tmp.newFolder("classes").toPath());
    }
}
