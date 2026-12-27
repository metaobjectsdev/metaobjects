package com.metaobjects.mojo;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.metaobjects.agentcontext.AgentContextScaffold;
import com.metaobjects.generator.util.GeneratedFileWriter;
import org.apache.maven.RepositoryUtils;
import org.apache.maven.artifact.Artifact;
import org.apache.maven.execution.MavenSession;
import org.apache.maven.lifecycle.internal.LifecycleExecutionPlanCalculator;
import org.apache.maven.model.Plugin;
import org.apache.maven.model.PluginExecution;
import org.apache.maven.plugin.AbstractMojo;
import org.apache.maven.plugin.MavenPluginManager;
import org.apache.maven.plugin.MojoExecution;
import org.apache.maven.plugins.annotations.Component;
import org.apache.maven.plugins.annotations.Mojo;
import org.apache.maven.plugins.annotations.Parameter;
import org.apache.maven.project.DefaultDependencyResolutionRequest;
import org.apache.maven.project.MavenProject;
import org.apache.maven.project.ProjectDependenciesResolver;
import org.codehaus.plexus.util.xml.Xpp3Dom;

import java.io.File;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;

/**
 * {@code mvn -q metaobjects:agent-check} — what the Claude Code Stop hook runs
 * ({@code agent-docs -Dmetaobjects.endOfTurnCheck=on}). It reads the event on stdin, runs codegen
 * verify only when the model or a generated file changed since the last clean check, and prints
 * one JSON object or nothing. It never fails the build: whatever goes wrong here is one line for
 * the person, never a held agent.
 *
 * <p>An aggregator: it runs once in a reactor build and checks every module that configures the
 * plugin, with the configuration of each of its {@code generate} executions.</p>
 */
@Mojo(name = "agent-check", aggregator = true, threadSafe = true, requiresProject = true)
public class AgentCheckMojo extends AbstractMojo {

    static final String STATE_FILE = ".metaobjects/.gen-state/agent-check-jvm.json";

    @Parameter(defaultValue = "${session}", readonly = true)
    MavenSession session;

    @Parameter(defaultValue = "${mojoExecution}", readonly = true)
    MojoExecution execution;

    @Parameter(defaultValue = "${project.basedir}", readonly = true)
    File baseDir;

    @Component
    MavenPluginManager pluginManager;

    @Component
    LifecycleExecutionPlanCalculator planCalculator;

    @Component
    ProjectDependenciesResolver dependenciesResolver;

    /**
     * One configuration to verify. The calls are by name: a module with its own plugin
     * dependencies loads the verify goal in a class loader of its own.
     */
    record Run(File moduleDir, Object verify) {
        String[] call(String method) throws Exception {
            ClassLoader previous = Thread.currentThread().getContextClassLoader();
            Thread.currentThread().setContextClassLoader(verify.getClass().getClassLoader());
            try {
                Class<?> goal = verify.getClass();
                while (!goal.getName().equals(MetaDataVerifyMojo.class.getName())) goal = goal.getSuperclass();
                java.lang.reflect.Method m = goal.getDeclaredMethod(method);
                m.setAccessible(true);
                return (String[]) m.invoke(verify);
            } finally {
                Thread.currentThread().setContextClassLoader(previous);
            }
        }
    }

    @Override
    public void execute() {
        PrintStream out = System.out;
        // Anything a generator or a library prints must not reach the one stream the hook reads.
        System.setOut(System.err);
        try {
            String output = check(new String(System.in.readAllBytes(), StandardCharsets.UTF_8));
            if (output != null) out.println(output);
        } catch (Throwable t) {
            out.println(json(Map.of("systemMessage", "MetaObjects check skipped: " + AgentCheck.oneLine(describe(t)))));
        } finally {
            out.flush();
            System.setOut(out);
        }
    }

    /** The one JSON object to print for this event, or null to say nothing. */
    String check(String eventText) throws Exception {
        JsonObject event = JsonParser.parseString(eventText).getAsJsonObject();
        String sessionId = event.has("session_id") ? event.get("session_id").getAsString() : "";
        Path root = baseDir.toPath().toAbsolutePath().normalize();
        // The other worktree is another copy of the project; Maven loaded this one's settings.
        String elsewhere = event.has("cwd") ? otherWorktree(root, Path.of(event.get("cwd").getAsString())) : null;

        List<Run> runs = List.of();
        String unreadable = null;
        String fingerprint;
        if (elsewhere != null) {
            fingerprint = "worktree " + elsewhere;
            unreadable = "the session is working in another git worktree (" + elsewhere + ")";
        } else {
            try {
                runs = runs();
                if (runs.isEmpty()) throw new IllegalStateException(
                        "no module of this build configures a MetaObjects <loader>");
                StringBuilder all = new StringBuilder();
                for (Run run : runs) {
                    all.append(run.moduleDir()).append(' ').append(run.call("agentCheckInputs")[0]).append('\n');
                }
                fingerprint = AgentCheck.sha256(all.toString());
            } catch (Exception e) {
                // Settings that cannot be read: said once in a session, like any other result.
                unreadable = describe(e);
                fingerprint = AgentCheck.sha256(unreadable);
            }
        }

        AgentCheck.Now now = new AgentCheck.Now(sessionId, fingerprint, toolVersion(),
                event.has("stop_hook_active") && event.get("stop_hook_active").getAsBoolean());
        Path home = stateHome(root, runs);
        Path stateFile = home.resolve(STATE_FILE);
        AgentCheck.State state = readState(stateFile);
        if (!AgentCheck.needsCheck(state, now)) return null;

        AgentCheck.Verdict verdict = new AgentCheck.Verdict(AgentCheck.Kind.CLEAN, "");
        AgentCheck.Commands commands = new AgentCheck.Commands(EditNoteCommands.GEN, EditNoteCommands.VERIFY);
        if (unreadable != null) {
            verdict = new AgentCheck.Verdict(AgentCheck.Kind.COULD_NOT_CHECK, AgentCheck.oneLine(unreadable));
        } else {
            List<String> wrong = new ArrayList<>();
            String couldNot = null;
            for (Run run : runs) {
                String[] result = run.call("agentCheckVerify");
                AgentCheck.Kind kind = AgentCheck.Kind.valueOf(result[0]);
                if (kind == AgentCheck.Kind.CLEAN) continue;
                if (kind == AgentCheck.Kind.WRONG) {
                    String only = onlyModule(root, run.moduleDir().toPath());
                    if (wrong.isEmpty()) commands = new AgentCheck.Commands(result[2] + only, result[3] + only);
                    // The verify text names the commands too; they need the same module.
                    String text = result[1].replace(result[2], result[2] + only);
                    if (!wrong.contains(text)) wrong.add(text);
                } else if (couldNot == null) {
                    couldNot = result[1];
                }
            }
            if (!wrong.isEmpty()) {
                verdict = new AgentCheck.Verdict(AgentCheck.Kind.WRONG, AgentCheck.cutText(String.join("\n", wrong)));
            } else if (couldNot != null) {
                verdict = new AgentCheck.Verdict(AgentCheck.Kind.COULD_NOT_CHECK, AgentCheck.oneLine(couldNot));
            }
        }

        AgentCheck.Result result = AgentCheck.decide(state, now, verdict, commands);
        if (Files.isDirectory(home.resolve(".metaobjects"))) {
            GeneratedFileWriter.writeIfChanged(stateFile, new Gson().toJson(result.state()) + "\n");
        }
        return result.output() == null ? null : json(result.output());
    }

    /** The bare commands, for a result that comes before any module's configuration is read. */
    private static final class EditNoteCommands {
        static final String GEN = com.metaobjects.generator.util.EditNote.GEN_COMMAND;
        static final String VERIFY = com.metaobjects.generator.util.EditNote.VERIFY_COMMAND + " -Dmeta.verify.mode=codegen";
    }

    /** The configured verify goals to run, one per module and {@code generate} execution. */
    List<Run> runs() throws Exception {
        List<Run> runs = new ArrayList<>();
        for (MavenProject module : session.getProjects()) {
            Plugin plugin = module.getPlugin(AbstractMetaDataMojo.PLUGIN_KEY);
            if (plugin == null) continue;
            Xpp3Dom shared = plugin.getConfiguration() instanceof Xpp3Dom dom ? dom : null;
            Map<String, Xpp3Dom> configurations = new java.util.LinkedHashMap<>();
            Map<String, String> phases = new java.util.HashMap<>();
            for (PluginExecution e : plugin.getExecutions()) {
                if (!e.getGoals().contains("generate") || "none".equals(e.getPhase())) continue;
                Xpp3Dom own = e.getConfiguration() instanceof Xpp3Dom dom ? new Xpp3Dom(dom) : new Xpp3Dom("configuration");
                configurations.put(e.getId(), shared == null ? own : Xpp3Dom.mergeXpp3Dom(own, new Xpp3Dom(shared)));
                phases.put(e.getId(), e.getPhase() == null ? "generate-sources" : e.getPhase());
            }
            if (configurations.isEmpty() && shared != null) configurations.put("default-cli", new Xpp3Dom(shared));
            configurations.values().removeIf(c -> c.getChild("loader") == null);
            if (configurations.isEmpty()) continue;

            resolveDependencies(module);
            MavenSession moduleSession = session.clone();
            moduleSession.setCurrentProject(module);
            for (Map.Entry<String, Xpp3Dom> c : configurations.entrySet()) {
                MojoExecution verify = new MojoExecution(plugin, "verify", c.getKey());
                verify.setConfiguration(c.getValue());
                verify.setLifecyclePhase(phases.get(c.getKey()));
                planCalculator.setupMojoExecution(moduleSession, module, verify);
                runs.add(new Run(module.getBasedir(), pluginManager.getConfiguredMojo(
                        org.apache.maven.plugin.Mojo.class, moduleSession, verify)));
            }
        }
        return runs;
    }

    /** The module's classpath, resolved here so that a failure is a line and not a broken build. */
    private void resolveDependencies(MavenProject module) throws Exception {
        DefaultDependencyResolutionRequest request =
                new DefaultDependencyResolutionRequest(module, session.getRepositorySession());
        Set<Artifact> artifacts = new LinkedHashSet<>();
        RepositoryUtils.toArtifacts(artifacts, dependenciesResolver.resolve(request).getDependencyGraph().getChildren(),
                List.of(module.getArtifact().getId()), null);
        module.setArtifacts(artifacts);
    }

    private String toolVersion() {
        try {
            if (execution != null && execution.getPlugin().getVersion() != null) return execution.getPlugin().getVersion();
        } catch (RuntimeException ignored) {
            // fall through
        }
        return AgentContextScaffold.installedVersion();
    }

    /**
     * What a command typed at the build's root needs to run in this module alone: without it
     * the goal also runs in every other project of the reactor, which may configure no loader.
     */
    static String onlyModule(Path root, Path moduleDir) {
        String relative = root.relativize(moduleDir.toAbsolutePath().normalize()).toString();
        return relative.isEmpty() ? "" : " -pl " + relative.replace(File.separatorChar, '/');
    }

    /** Where the state file goes: the build's own directory, else the first module with settings. */
    private static Path stateHome(Path root, List<Run> runs) {
        if (Files.isDirectory(root.resolve(".metaobjects"))) return root;
        for (Run run : runs) {
            Path module = run.moduleDir().toPath();
            if (Files.isDirectory(module.resolve(".metaobjects"))) return module;
        }
        return root;
    }

    private static AgentCheck.State readState(Path file) {
        try {
            AgentCheck.State state = new Gson().fromJson(Files.readString(file), AgentCheck.State.class);
            return state == null ? AgentCheck.State.EMPTY : state;
        } catch (IOException | RuntimeException e) {
            return AgentCheck.State.EMPTY;
        }
    }

    /** The top of the worktree {@code eventDir} is in, when it is another one of this repository. */
    static String otherWorktree(Path projectDir, Path eventDir) {
        String[] here = worktreeOf(projectDir);
        String[] there = worktreeOf(eventDir);
        if (here == null || there == null || here[0].equals(there[0]) || !here[1].equals(there[1])) return null;
        return there[0];
    }

    /** {@code [top level, common git directory]}, or null outside a repository or without git. */
    private static String[] worktreeOf(Path dir) {
        try {
            Process git = new ProcessBuilder("git", "-C", dir.toString(), "rev-parse",
                    "--path-format=absolute", "--show-toplevel", "--git-common-dir")
                    .redirectError(ProcessBuilder.Redirect.DISCARD).start();
            String text = new String(git.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
            if (!git.waitFor(10, TimeUnit.SECONDS) || git.exitValue() != 0) return null;
            String[] lines = text.split("\\R");
            return lines.length < 2 ? null : new String[] {lines[0], lines[1]};
        } catch (IOException e) {
            return null;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return null;
        }
    }

    private static String describe(Throwable t) {
        Throwable cause = t instanceof java.lang.reflect.InvocationTargetException && t.getCause() != null ? t.getCause() : t;
        return cause.getMessage() == null ? cause.getClass().getSimpleName() : cause.getMessage();
    }

    private static String json(Map<String, String> output) {
        return new GsonBuilder().disableHtmlEscaping().create().toJson(output);
    }
}
