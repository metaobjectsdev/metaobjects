package com.metaobjects.generator.direct.object;

import com.metaobjects.field.MetaField;
import com.metaobjects.generator.GeneratorIOException;
import com.metaobjects.generator.GeneratorIOWriter;
import com.metaobjects.generator.direct.GenerationContext;
import com.metaobjects.generator.util.GeneratorUtil;
import com.metaobjects.generator.writer.CodeWriter;
import com.metaobjects.generator.writer.WriterException;
import com.metaobjects.generator.writer.WriterOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.object.MetaObject;
import com.metaobjects.util.MetaDataUtil;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.PrintWriter;
import java.util.*;

/**
 * Base class for Object Code Writers that support language-agnostic object generation.
 * This provides common functionality for writing code from MetaObjects while allowing
 * language-specific implementations to customize syntax and conventions.
 *
 * <p>Every line goes through the code writer ({@link #out()}, ADR-0063): an emission step
 * writes lines and opens and closes blocks on it, and the writer owns indentation, blank
 * lines and line width. {@link #close()} prints the finished file to the {@link PrintWriter}
 * the generator handed in.</p>
 */
public abstract class BaseObjectCodeWriter extends GeneratorIOWriter<BaseObjectCodeWriter> {

    private static final Logger log = LoggerFactory.getLogger(BaseObjectCodeWriter.class);

    // Language-specific attribute constants should be defined in subclasses

    protected boolean debug = false;
    protected GenerationContext context;
    protected Collection<MetaObject> filteredObjects;

    // Configuration properties (language-agnostic)
    protected String type = "interface";
    protected String pkgPrefix="";
    protected String pkgSuffix="";
    protected String namePrefix="";
    protected String nameSuffix="";
    protected boolean addArrays=false;
    protected boolean addKeys=false;

    // Generation State Variables
    protected MetaObject metaObject = null;
    protected String pkg = null;
    protected String name = null;
    protected String superPkg = null;
    protected String superName = null;
    protected String fullSuperName = null;
    protected MetaObject superObject = null;
    /** True when the class does not extend its metadata super (an incompatible field redeclaration). */
    protected boolean standalone = false;

    protected Map<MetaField,MetaObject> objectReferenceMap = new HashMap<>();
    protected List<String> importList = new ArrayList<>();
    protected Map<MetaObject,String> pkgPrefixMap = new HashMap<>();

    /** Where the finished file is printed on {@link #close()}. */
    protected final PrintWriter pw;
    /** The indent unit the writer lays the file out with ({@link #withIndentor}). */
    protected String indent = WriterOptions.JAVA.indent();
    private CodeWriter out;

    //////////////////////////////////////////////////////////////////////
    // Abstract methods for language-specific implementation

    /**
     * Get the language-specific type mapping for a MetaField
     */
    protected abstract String getLanguageType(MetaField field);
    
    /**
     * Get the language-specific getter method name for a field
     */
    protected abstract String getGetterMethodName(MetaField field);
    
    /**
     * Get the language-specific setter method name for a field
     */
    protected abstract String getSetterMethodName(MetaField field);
    
    /**
     * Get the language-specific parameter name for a field
     */
    protected abstract String getParameterName(MetaField field);
    
    /**
     * Get the language-specific class/type name for a MetaObject
     */
    protected abstract String getClassName(MetaObject mo);
    
    /**
     * Write language-specific getter method
     */
    protected abstract void writeGetter(String getterName, String typeName, MetaField field);
    
    /**
     * Write language-specific setter method  
     */
    protected abstract void writeSetter(String setterName, String paramName, String typeName, MetaField field);
    
    /**
     * Write language-specific object header (class/interface declaration)
     */
    protected abstract void writeObjectHeader(List<String> docs, String pkg, String name, List<String> importList, String fullSuperName);
    
    /**
     * Write language-specific object footer
     */
    protected abstract void writeObjectFooter();
    
    /**
     * Write language-specific comment
     */
    protected abstract void writeComment(String comment);
    
    /**
     * Write language-specific new line
     */
    protected abstract void writeNewLine();
    
    /**
     * Get the language-specific package name from a MetaObject
     */
    protected abstract String getLanguagePackage(MetaObject mo);
    
    /**
     * Get the language-specific attribute name for custom field names
     */
    protected abstract String getLanguageNameAttribute();

    //////////////////////////////////////////////////////////////////////
    // Constructors

    public BaseObjectCodeWriter(MetaDataLoader loader, PrintWriter pw) {
        super(loader);
        this.pw = pw;
        this.context = new GenerationContext(loader);
    }
    
    public BaseObjectCodeWriter(MetaDataLoader loader, PrintWriter pw, GenerationContext context) {
        super(loader);
        this.pw = pw;
        this.context = context;
    }

    //////////////////////////////////////////////////////////////////////
    // The code writer

    /** The indent unit to lay the file out with. Set it before the first line is written. */
    public BaseObjectCodeWriter withIndentor(String indent) {
        this.indent = indent;
        return this;
    }

    /** The writer every emission step writes to, created on first use. */
    protected CodeWriter out() {
        if (out == null) out = createCodeWriter(WriterOptions.JAVA.withIndent(indent));
        return out;
    }

    /** The writer for this language. Override to supply a dialect (the Java writer does). */
    protected CodeWriter createCodeWriter(WriterOptions options) {
        return new CodeWriter(options);
    }

    /** Print the finished file. The writer refuses a file whose blocks are not all closed. */
    @Override
    public void close() throws GeneratorIOException {
        try {
            if (out != null) pw.print(out.toString());
        } catch (WriterException e) {
            throw new GeneratorIOException(this, "Error laying out Object Code: " + e.getMessage(), e);
        } finally {
            pw.close();
        }
    }

    //////////////////////////////////////////////////////////////////////
    // Configuration Methods (fluent interface)

    public BaseObjectCodeWriter forType(String type) {
        this.type = type;
        context.setProperty("generator.type", type);
        return this;
    }

    public BaseObjectCodeWriter withPkgPrefix(String pkgPrefix) {
        this.pkgPrefix = pkgPrefix;
        context.setProperty("package.prefix", pkgPrefix);
        return this;
    }

    public BaseObjectCodeWriter withPkgSuffix(String pkgSuffix) {
        this.pkgSuffix = pkgSuffix;
        context.setProperty("package.suffix", pkgSuffix);
        return this;
    }

    public BaseObjectCodeWriter withNamePrefix(String namePrefix) {
        this.namePrefix = namePrefix;
        context.setProperty("name.prefix", namePrefix);
        return this;
    }

    public BaseObjectCodeWriter withNameSuffix(String nameSuffix) {
        this.nameSuffix = nameSuffix;
        context.setProperty("name.suffix", nameSuffix);
        return this;
    }

    public BaseObjectCodeWriter addArrayMethods(boolean addArrays) {
        this.addArrays = addArrays;
        context.setProperty("generate.arrayMethods", addArrays);
        return this;
    }

    public BaseObjectCodeWriter addKeyMethods(boolean addKeys) {
        this.addKeys = addKeys;
        context.setProperty("generate.keyMethods", addKeys);
        return this;
    }
    
    public BaseObjectCodeWriter withContext(GenerationContext context) {
        this.context = context;
        return this;
    }
    
    
    public GenerationContext getContext() {
        return context;
    }

    //////////////////////////////////////////////////////////////////////
    // Main Generation Method

    public String writeObject(MetaObject mo) throws GeneratorIOException {
        initVariables(mo);
        
        // Set up context
        context.setCurrentObject(mo)
               .setCurrentPackage(pkg)
               .setCurrentClassName(name);

        try {
            // Initialize object reference mappings
            initObjectReferenceMap(mo);
            initPackagePrefixMap(objectReferenceMap.values());
            initImportList(objectReferenceMap.values());
            
            
            // Merge context imports with local imports
            importList.addAll(context.getImports());
            
            // Generate header documentation.
            //
            // The GENERATED marker leads, and is load-bearing rather than decorative: it is
            // the token GeneratedFileWriter reads to tell this toolchain's output from a
            // file somebody owns. Without it the per-object classes were indistinguishable
            // from hand-written code, so a sibling generator emitting at the same path
            // declined to overwrite them and the adopter silently kept the wrong type.
            // Deleting this line is the documented gesture for taking ownership of the file.
            //
            // No timestamp: a "Generated On" line made every regeneration of an unchanged model
            // rewrite every generated file. The header is a function of the metadata alone.
            List<String> docs = Arrays.asList(
                    "GENERATED — regenerated from metadata. Delete this line to own this file.",
                    "MetaObject:               " + mo.getName(),
                    "SuperObject:              " + (superObject != null ? superObject.getName() : ""),
                    "MetaDataLoader:           " + getLoader().toString(),
                    "Context:                  " + (context != null ? "initialized" : "null")
            );
            
            
            writeObjectHeader(docs, pkg, name, importList, fullSuperName);

            writeObjectMethods(mo);

            writeObjectFooter();
            

            return (pkg != null && !pkg.isEmpty()) ? pkg + "." + name : name;
        }
        catch(Exception e) {
            throw new GeneratorIOException(this, "Error writing Object Code: " + e, e);
        }
    }
    

    protected void writeObjectMethods(MetaObject mo) {
        for (MetaField mf : emittedFields(mo)) {
            context.setCurrentField(mf);
            

            // Check if we should generate getters/setters (plugins might disable this)
            boolean generateGetters = context.getBooleanProperty("generate.getters", true);
            boolean generateSetters = context.getBooleanProperty("generate.setters", true);

            if (generateGetters || generateSetters) {
                String getterName = getGetterMethodName(mf);
                String setterName = getSetterMethodName(mf);
                String paramName = getParameterName(mf);
                String typeName = getLanguageType(mf);


                writeNewLine();
                writeComment("Methods for MetaField: " + mf.getName());
                writeNewLine();
                
                if (generateGetters) {
                    writeGetter(getterName, typeName, mf);
                }
                
                if (generateSetters) {
                    writeSetter(setterName, paramName, typeName, mf);
                }
            }
            
        }
    }

    //////////////////////////////////////////////////////////////////////
    // Utility Methods

    /**
     * The fields this class declares: the object's own, or, for a {@link #standalone} class, every
     * effective field (ADR-0039: the resolving read, because the super is not extended).
     */
    protected Collection<MetaField> emittedFields(MetaObject mo) {
        return mo.getMetaFields(standalone);
    }

    /** True iff {@code mo} redeclares a field of {@code sup} (or its ancestors) with another subtype. */
    private static boolean redeclaresIncompatibly(MetaObject mo, MetaObject sup) {
        // own fields on purpose: only the layer declared here can redeclare
        for (MetaField own : mo.getMetaFields(false)) {
            if (!sup.hasMetaField(own.getName())) continue;
            MetaField inherited = sup.getMetaField(own.getName());
            if (!inherited.getSubType().equals(own.getSubType())) return true;
        }
        return false;
    }

    protected void initVariables(MetaObject mo) {
        metaObject = mo;
        standalone = false;
        pkg = getLanguagePackage(mo);
        name = getClassName(mo);

        if (hasSuperObject(mo)) {
            superObject = mo.getSuperObject();
            superPkg = getLanguagePackage(superObject);
            superName = getClassName(superObject);

            if (redeclaresIncompatibly(mo, superObject)) {
                // A Java subclass cannot narrow a getter to an unrelated return type, so a class
                // for an object that redeclares an inherited field with another type stands alone
                // and carries every effective field itself.
                standalone = true;
                fullSuperName = null;
            } else if (!pkg.equals(superPkg)) {
                fullSuperName = superPkg + "." + superName;
            } else {
                fullSuperName = superName;
            }
        } else {
            superObject = null;
            superPkg = null;
            superName = null;
            fullSuperName = null;
        }
    }
    
    protected void initObjectReferenceMap(MetaObject mo) {
        for (MetaField mf : emittedFields(mo)) {
            if (MetaDataUtil.hasObjectRef(mf)) {
                objectReferenceMap.put(mf, MetaDataUtil.getObjectRef(mf));
            }
        }
    }

    /**
     * Short names that two or more distinct referenced objects (the super object included) share
     * across packages. Neither can be imported, and a bare use would bind to the wrong one, so
     * each is written fully qualified. Computed by {@link #initPackagePrefixMap}, which runs first.
     */
    private Set<String> ambiguousRefNames = Set.of();

    private Set<String> ambiguousNames(Collection<MetaObject> refObjects) {
        Map<String, Set<String>> pkgsByName = new HashMap<>();
        List<MetaObject> all = new ArrayList<>(refObjects);
        if (superObject != null) all.add(superObject);
        for (MetaObject mo : all) {
            pkgsByName.computeIfAbsent(getClassName(mo), k -> new HashSet<>()).add(getLanguagePackage(mo));
        }
        Set<String> out = new HashSet<>();
        for (Map.Entry<String, Set<String>> e : pkgsByName.entrySet()) {
            if (e.getValue().size() > 1) out.add(e.getKey());
        }
        return out;
    }

    protected void initPackagePrefixMap(Collection<MetaObject> refObjects) {
        ambiguousRefNames = ambiguousNames(refObjects);
        if (superObject != null) {
            addPackagePrefixToMap(superObject);
        }

        for (MetaObject refmo : refObjects) {
            addPackagePrefixToMap(refmo);
        }
    }

    protected void initImportList(Collection<MetaObject> refObjects) {
        if (superObject != null) {
            addImportToList(superObject);
        }

        for (MetaObject refmo : refObjects) {
            addImportToList(refmo);
        }
    }

    private boolean hasSuperObject(MetaObject mo) {
        return mo.getSuperData() != null && mo.getSuperData() instanceof MetaObject;
    }

    protected void addPackagePrefixToMap(MetaObject refmo) {
        String p = getLanguagePackage(refmo);
        String n = getClassName(refmo);
        if (!pkg.equals(p) && (name.equals(n) || ambiguousRefNames.contains(n))) {
            pkgPrefixMap.put(refmo,p+".");
        } else {
            pkgPrefixMap.put(refmo,"");
        }
    }

    private void addImportToList(MetaObject mo) {
        String p = getLanguagePackage(mo);
        String n = getClassName(mo);
        if (!pkg.equals(p) &&
                !name.equals(n)
                && !ambiguousRefNames.contains(n)
                && !importList.contains(p)) {
            importList.add(p+"."+n);
        }
    }

    // Package handling method moved to language-specific implementations

    protected boolean isNotBlank(String str) {
        return str != null && !str.trim().isEmpty();
    }
}