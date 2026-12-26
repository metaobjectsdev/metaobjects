package com.metaobjects.requirement;

import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.Node;
import org.w3c.dom.NodeList;
import org.xml.sax.InputSource;

import javax.xml.XMLConstants;
import javax.xml.parsers.DocumentBuilder;
import javax.xml.parsers.DocumentBuilderFactory;
import java.io.IOException;
import java.io.StringReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Strict JUnit XML reader for {@code metaobjects:verify -Dmeta.verify.requirementResults=...}.
 *
 * <p>Reads one or more JUnit XML files (root {@code <testsuites>} or {@code <testsuite>}) and
 * produces a map from exact {@code <testcase name="...">} string to {@link Outcome}. Missing
 * files, unreadable files, malformed XML, DTDs and non-JUnit root elements throw
 * {@link RequirementResultsException} naming the offending file.</p>
 */
public final class RequirementResults {

    private RequirementResults() {}

    public enum Outcome { PASSED, FAILED, SKIPPED }

    public static final class RequirementResultsException extends RuntimeException {
        private final String file;

        public RequirementResultsException(String file, String detail) {
            super("requirement results file '" + file + "' " + detail);
            this.file = file;
        }

        public RequirementResultsException(String file, String detail, Throwable cause) {
            super("requirement results file '" + file + "' " + detail, cause);
            this.file = file;
        }

        public String getFile() {
            return file;
        }
    }

    /** Combine two outcomes for the same test name: {@code FAILED} beats {@code PASSED} beats {@code SKIPPED}. */
    public static Outcome merge(Outcome existing, Outcome incoming) {
        if (existing == null) return incoming;
        if (existing == Outcome.FAILED || incoming == Outcome.FAILED) return Outcome.FAILED;
        if (existing == Outcome.PASSED || incoming == Outcome.PASSED) return Outcome.PASSED;
        return Outcome.SKIPPED;
    }

    /** Parse one JUnit XML document into {@code testcaseName -> Outcome}. */
    public static Map<String, Outcome> parseJUnitXml(String xml, String file) {
        if (xml == null || xml.isBlank()) {
            throw new RequirementResultsException(file, "is not valid JUnit XML: document is empty");
        }
        String content = xml.startsWith("\uFEFF") ? xml.substring(1) : xml;
        Document doc;
        try {
            DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
            factory.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
            factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
            factory.setFeature("http://xml.org/sax/features/external-general-entities", false);
            factory.setFeature("http://xml.org/sax/features/external-parameter-entities", false);
            factory.setExpandEntityReferences(false);
            factory.setNamespaceAware(true);
            DocumentBuilder builder = factory.newDocumentBuilder();
            builder.setErrorHandler(new org.xml.sax.ErrorHandler() {
                @Override public void warning(org.xml.sax.SAXParseException e) {}
                @Override public void error(org.xml.sax.SAXParseException e) throws org.xml.sax.SAXException { throw e; }
                @Override public void fatalError(org.xml.sax.SAXParseException e) throws org.xml.sax.SAXException { throw e; }
            });
            doc = builder.parse(new InputSource(new StringReader(content)));
        } catch (Exception e) {
            throw new RequirementResultsException(file, "is not valid JUnit XML: " + e.getMessage(), e);
        }

        Element root = doc.getDocumentElement();
        if (root == null) {
            throw new RequirementResultsException(file, "is not valid JUnit XML: document is empty");
        }
        String rootName = localName(root);
        if (!"testsuites".equals(rootName) && !"testsuite".equals(rootName)) {
            throw new RequirementResultsException(file,
                "is not valid JUnit XML: root element must be <testsuites> or <testsuite>, got <" + rootName + ">");
        }

        Map<String, Outcome> results = new LinkedHashMap<>();
        collectTestCases(root, results);
        return results;
    }

    private static void collectTestCases(Element elem, Map<String, Outcome> results) {
        if ("testcase".equals(localName(elem))) {
            String name = elem.getAttribute("name");
            if (name != null && !name.isEmpty()) {
                boolean hasFailure = false;
                boolean hasSkipped = false;
                NodeList children = elem.getChildNodes();
                for (int i = 0; i < children.getLength(); i++) {
                    Node child = children.item(i);
                    if (child.getNodeType() != Node.ELEMENT_NODE) continue;
                    String ctag = localName((Element) child);
                    if ("failure".equals(ctag) || "error".equals(ctag)) hasFailure = true;
                    else if ("skipped".equals(ctag)) hasSkipped = true;
                }
                Outcome outcome = hasFailure ? Outcome.FAILED : (hasSkipped ? Outcome.SKIPPED : Outcome.PASSED);
                results.put(name, merge(results.get(name), outcome));
            }
            return;
        }
        NodeList children = elem.getChildNodes();
        for (int i = 0; i < children.getLength(); i++) {
            Node child = children.item(i);
            if (child.getNodeType() == Node.ELEMENT_NODE) {
                collectTestCases((Element) child, results);
            }
        }
    }

    private static String localName(Element elem) {
        String local = elem.getLocalName();
        return local != null ? local : elem.getTagName();
    }

    /** Read and merge one or more JUnit XML files. */
    public static Map<String, Outcome> readJUnitResults(List<String> files, Path cwd) {
        Map<String, Outcome> merged = new LinkedHashMap<>();
        for (String file : files) {
            Path p = Path.of(file);
            Path resolved = (cwd != null && !p.isAbsolute()) ? cwd.resolve(p) : p;
            String xml;
            try {
                xml = Files.readString(resolved, StandardCharsets.UTF_8);
            } catch (NoSuchFileException e) {
                throw new RequirementResultsException(file, "does not exist", e);
            } catch (IOException e) {
                throw new RequirementResultsException(file, "could not be read (" + e.getMessage() + ")", e);
            }
            Map<String, Outcome> parsed = parseJUnitXml(xml, file);
            for (Map.Entry<String, Outcome> entry : parsed.entrySet()) {
                merged.put(entry.getKey(), merge(merged.get(entry.getKey()), entry.getValue()));
            }
        }
        return merged;
    }
}
