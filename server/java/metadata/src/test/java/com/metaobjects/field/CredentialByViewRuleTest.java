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
package com.metaobjects.field;

import com.metaobjects.loader.DirectorySource;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.modelrules.ModelRuleContext;
import com.metaobjects.modelrules.ModelRulesCheck;
import com.metaobjects.requirement.RequirementCheck.Diagnostic;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Locale;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

/**
 * Verifies {@link CredentialByViewRule} ({@code WARN_CREDENTIAL_BY_VIEW}).
 */
public class CredentialByViewRuleTest {

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    private ModelRulesCheck.Result run(String json) throws Exception {
        Path dir = tmp.newFolder().toPath();
        Files.writeString(dir.resolve("meta.model.json"), json, StandardCharsets.UTF_8);
        MetaDataLoader loader = new MetaDataLoader(
                LoaderOptions.create(false, false, true),
                MetaDataLoader.SUBTYPE_MANUAL,
                "credential_by_view");
        loader.init();
        loader.load(new DirectorySource(dir, new DirectorySource.Options()).expandToList());
        assertTrue("expected clean load, got: " + loader.getErrors(), loader.getErrors().isEmpty());
        return ModelRulesCheck.check(loader.getRoot(), loader.getRoot().getModelRules(), ModelRuleContext.EMPTY);
    }

    @Test
    public void warnsOnViewPasswordWithoutSecret() throws Exception {
        ModelRulesCheck.Result result = run("""
            {
              "metadata.root": { "package": "acme::auth", "children": [
                { "object.entity": { "name": "Account", "children": [
                  { "field.long": { "name": "id" } },
                  { "field.string": { "name": "passwordHash", "children": [ { "view.password": {} } ] } },
                  { "identity.primary": { "name": "pk", "@fields": ["id"] } }
                ] } }
              ] }
            }
            """);
        assertEquals(1, result.diagnostics().size());
        Diagnostic d = result.diagnostics().get(0);
        assertEquals("warn", d.severity().name().toLowerCase(Locale.ROOT));
        assertEquals(CredentialByViewRule.WARN_CREDENTIAL_BY_VIEW, d.code());
        assertEquals("acme::auth::Account.passwordHash", d.path());
        assertTrue(d.message().contains("view.password without @secret: true"));
        assertTrue(d.message().contains("meta upgrade --apply"));
    }

    /** A value object is sent whole, so its member's value IS sent: a different finding, with a different fix. */
    @Test
    public void saysAValueObjectsMemberIsSent() throws Exception {
        ModelRulesCheck.Result result = run("""
            {
              "metadata.root": { "package": "acme::auth", "children": [
                { "object.value": { "name": "Login", "children": [
                  { "field.string": { "name": "password", "children": [ { "view.password": {} } ] } },
                  { "field.string": { "name": "token", "@secret": true, "children": [ { "view.password": {} } ] } }
                ] } }
              ] }
            }
            """);
        assertEquals(1, result.diagnostics().size());
        Diagnostic d = result.diagnostics().get(0);
        assertEquals("warn", d.severity().name().toLowerCase(Locale.ROOT));
        assertEquals(CredentialByViewRule.WARN_CREDENTIAL_BY_VIEW, d.code());
        assertEquals("field \"password\" of value object \"Login\" uses view.password, but its value IS sent: a value "
            + "object goes into an answer whole, and view.password only masks the form input. Move the secret to the "
            + "entity, as a field of its own, and mark it @secret: true.", d.message());
    }

    @Test
    public void silentWhenFieldCarriesSecretTrue() throws Exception {
        ModelRulesCheck.Result result = run("""
            {
              "metadata.root": { "package": "acme::auth", "children": [
                { "object.entity": { "name": "Account", "children": [
                  { "field.long": { "name": "id" } },
                  { "field.string": { "name": "passwordHash", "@secret": true, "children": [ { "view.password": {} } ] } },
                  { "field.string": { "name": "apiKey", "@secret": true } },
                  { "identity.primary": { "name": "pk", "@fields": ["id"] } }
                ] } }
              ] }
            }
            """);
        assertTrue("expected no diagnostics, got: " + result.diagnostics(), result.diagnostics().isEmpty());
    }

    @Test
    public void warnsOnceWhenViewPasswordIsInheritedFromBase() throws Exception {
        ModelRulesCheck.Result result = run("""
            {
              "metadata.root": { "package": "acme::auth", "children": [
                { "field.string": { "name": "PasswordField", "abstract": true, "children": [ { "view.password": {} } ] } },
                { "object.entity": { "name": "Account", "children": [
                  { "field.long": { "name": "id" } },
                  { "field.string": { "name": "passwordHash", "extends": "PasswordField" } },
                  { "identity.primary": { "name": "pk", "@fields": ["id"] } }
                ] } }
              ] }
            }
            """);
        assertEquals(1, result.diagnostics().size());
        assertEquals("acme::auth::PasswordField", result.diagnostics().get(0).path());
    }

    @Test
    public void silentWhenSecretTrueIsInheritedFromBase() throws Exception {
        ModelRulesCheck.Result result = run("""
            {
              "metadata.root": { "package": "acme::auth", "children": [
                { "field.string": { "name": "SecretField", "abstract": true, "@secret": true } },
                { "object.entity": { "name": "Account", "children": [
                  { "field.long": { "name": "id" } },
                  { "field.string": { "name": "passwordHash", "extends": "SecretField", "children": [ { "view.password": {} } ] } },
                  { "identity.primary": { "name": "pk", "@fields": ["id"] } }
                ] } }
              ] }
            }
            """);
        assertTrue("expected no diagnostics, got: " + result.diagnostics(), result.diagnostics().isEmpty());
    }
}
