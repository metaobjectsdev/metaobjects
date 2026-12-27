package com.metaobjects.renames;

import com.metaobjects.MetaRoot;
import com.metaobjects.config.RulesSettings;
import com.metaobjects.loader.InMemoryStringSource;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.MetaDataSource;
import com.metaobjects.requirement.RequirementCheck;
import org.junit.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.function.UnaryOperator;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

/** What an old name is called now, for any message that quotes one (ADR-0076). */
public class FormerNameHintsTest {

    private static final String CRM = """
        {"metadata.root": {"package": "acme::crm", "children": [
          {"object.value": {"name": "Client", "@renamedFrom": {"name": "acme::crm::Customer"}, "children": [
            {"field.string": {"name": "workEmail", "@renamedFrom": {"name": "acme::crm::Client.email"}}},
            {"field.string": {"name": "phone"}}]}},
          {"object.value": {"name": "Lead", "extends": "Client", "children": [{"field.int": {"name": "score"}}]}},
          {"object.value": {"name": "Order", "children": [{"field.int": {"name": "total"}}]}}
        ]}}""";

    private static final String SHOP = """
        {"metadata.root": {"package": "acme::shop", "children": [
          {"object.value": {"name": "Customer", "children": [{"field.string": {"name": "nick"}}]}}
        ]}}""";

    private static MetaRoot load(String... documents) {
        List<MetaDataSource> sources = new ArrayList<>();
        for (int i = 0; i < documents.length; i++) {
            sources.add(new InMemoryStringSource(documents[i], "meta." + i + ".json", MetaDataSource.MetaDataFormat.JSON));
        }
        MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL, "former_names");
        loader.init();
        loader.load(sources);
        assertTrue(loader.getErrors().toString(), loader.getErrors().isEmpty());
        return loader.getRoot();
    }

    @Test
    public void theSentenceFollowsAMessageThatQuotesAnOldName() {
        UnaryOperator<String> hint = RenamedFrom.formerNameHints(load(CRM));
        String client = " 'Customer' is an old name: it was renamed to 'acme::crm::Client'.";
        assertEquals(client, hint.apply("\"Customer\" does not resolve."));
        assertEquals(client, hint.apply("'..::crm::Customer' does not resolve."));
        assertEquals(client, hint.apply("the SuperClass [Customer] does not exist."));
        assertEquals(" 'Customer.phone' is an old name: it was renamed to 'acme::crm::Client.phone'.",
            hint.apply("\"Customer.phone\" does not resolve."));
        assertEquals(" 'Client.email' is an old name: it was renamed to 'acme::crm::Client.workEmail'.",
            hint.apply("\"Client.email.size\" does not resolve."));
    }

    @Test
    public void aMembersOldNameAloneNeedsItsOwnerInTheMessage() {
        UnaryOperator<String> hint = RenamedFrom.formerNameHints(load(CRM));
        assertEquals(". 'email' is an old name: it was renamed to 'acme::crm::Client.workEmail'.",
            hint.apply("\"Client\" has no field \"email\""));
        assertEquals(" 'email' is an old name: it was renamed to 'acme::crm::Lead.workEmail'.",
            hint.apply("\"Lead\" has no field \"email\"."));
        assertEquals("", hint.apply("\"Order\" has no field \"email\"."));
        assertEquals("", hint.apply("\"Client\" has no field \"fax\"."));
        assertEquals("", hint.apply("Client has no email."));
        assertEquals("", hint.apply("'@renamedFrom' key 'name' names 'acme::crm::Client.email'."));
    }

    @Test
    public void aNameStillInUseIsNotAnOldOne() {
        UnaryOperator<String> hint = RenamedFrom.formerNameHints(load(CRM, SHOP));
        assertEquals("", hint.apply("\"Customer\" is an object.value."));
        assertTrue(hint.apply("\"acme::crm::Customer\" does not resolve.").contains("'acme::crm::Client'"));
    }

    /** The same rule in the requirement gate, where it replaces the did-you-mean guess. */
    @Test
    public void aDanglingImplementedByNamingAnOldNameIsToldTheNewOne() {
        String ledger = """
            {"metadata.root": {"package": "acme::crm", "children": [
              {"requirement.functional": {"name": "keepClients", "@level": 4, "@status": "live",
                "@statement": "A client's details are kept.", "@counterexample": "A saved client is lost.",
                "@implementedBy": ["Customer"], "children": [
                  {"requirement.functional": {"name": "clientEmail", "@level": 5, "@status": "live",
                    "@statement": "A client has one work email.", "@counterexample": "The email is lost.",
                    "@implementedBy": ["acme::crm::Client.email"]}}]}}
            ]}}""";
        MetaRoot root = load(CRM, ledger);
        RequirementCheck.Scan scan = RequirementCheck.scan(root,
            new RequirementCheck.Options(null, false, RulesSettings.DEFAULT.requirementsMissing(), null, false));
        List<String> dangling = RequirementCheck.check(root, scan).stream()
            .filter(d -> "ERR_REQUIREMENT_DANGLING_REF".equals(d.code()))
            .map(RequirementCheck.Diagnostic::message).toList();
        assertEquals(List.of("'Customer' does not resolve in the loaded model (status 'live' \u2014 the model moved "
            + "and the requirement is stale). 'Customer' is an old name: it was renamed to 'acme::crm::Client'.",
            "'acme::crm::Client.email' does not resolve in the loaded model (status 'live' \u2014 the model moved "
            + "and the requirement is stale). 'acme::crm::Client.email' is an old name: it was renamed to "
            + "'acme::crm::Client.workEmail'."), dangling);
    }

    @Test
    public void aModelWithNoRenameAddsNothing() {
        assertEquals("", RenamedFrom.formerNameHints(load(SHOP)).apply("\"Customer\" does not resolve."));
    }
}
