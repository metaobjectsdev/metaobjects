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
package com.metaobjects.loader;

import com.metaobjects.ErrorCode;
import com.metaobjects.MetaDataException;
import com.metaobjects.registry.SharedRegistryTestBase;
import org.junit.Test;

import java.util.ArrayList;
import java.util.List;

import static org.junit.Assert.assertEquals;

/**
 * Two out-of-set values on ONE node are two findings through the full loader, as in the
 * TypeScript reference (attr-schema-validate Check 3): the closed-set findings share code and
 * source envelope, so the load-level dedupe must keep them apart by message.
 */
public class ClosedSetValuesLoadTest extends SharedRegistryTestBase {

    private static List<MetaDataException> loadFindings(String json) {
        MetaDataLoader loader = new MetaDataLoader(
                LoaderOptions.create(false, false, true), MetaDataLoader.SUBTYPE_MANUAL, "closed-set-values");
        loader.setSourceURIs(java.util.Collections.emptyList());
        loader.init();
        List<MetaDataException> found = new ArrayList<>();
        try {
            loader.load(List.of(new InMemoryStringSource(json, "meta.ledger.json")));
        } catch (MetaDataException thrown) {
            found.addAll(loader.getErrors());
            found.add(thrown);
        }
        return found;
    }

    private static List<String> messages(List<MetaDataException> found) {
        List<String> out = new ArrayList<>();
        for (MetaDataException e : found) {
            assertEquals(e.getMessage(), ErrorCode.ERR_BAD_ATTR_VALUE, e.getCode().orElseThrow());
            out.add(e.getMessage());
        }
        return out;
    }

    @Test
    public void twoBadAttrsOnOneBindingAreTwoErrors() {
        String json = "{ \"metadata.root\": { \"package\": \"acme::ledger\", \"children\": ["
            + "{ \"object.value\": { \"name\": \"SettlementLine\", \"children\": [ { \"field.string\": { \"name\": \"reference\" } } ] } },"
            + "{ \"api.batch\": { \"name\": \"SettlementFeed\", \"children\": [ { \"operation.export\": {"
            + "  \"name\": \"dailySettlement\", \"@outputRef\": \"SettlementLine\", \"@frequency\": \"daily\", \"children\": ["
            + "    { \"binding.file\": { \"@transport\": \"sftp\", \"@fileName\": \"settlement-{date}.csv\","
            + "      \"@format\": \"fixedWidth\", \"@encryption\": \"rot13\" } } ] } } ] } } ] } }";
        assertEquals(List.of(
                "binding.file attribute '@format' has value 'fixedWidth' which is not one of the allowed values: "
                    + "csv, jsonLines, parquet",
                "binding.file attribute '@encryption' has value 'rot13' which is not one of the allowed values: "
                    + "none, pgp"),
            messages(loadFindings(json)));
    }

    @Test
    public void twoBadElementsOfOneArrayAttrAreTwoErrors() {
        String json = "{ \"metadata.root\": { \"package\": \"acme::ledger\", \"children\": ["
            + "{ \"object.entity\": { \"name\": \"Purchase\", \"children\": ["
            + "  { \"field.long\": { \"name\": \"id\" } },"
            + "  { \"field.timestamp\": { \"name\": \"purchasedAt\" } },"
            + "  { \"identity.primary\": { \"@fields\": [\"id\"] } },"
            + "  { \"dimension.time\": { \"name\": \"purchasedAt\", \"@of\": \"Purchase.purchasedAt\", \"@grains\": [\"day\", \"fortnight\", \"decade\"] } }"
            + "] } } ] } }";
        assertEquals(List.of(
                "dimension.time 'purchasedAt' attribute '@grains' has value 'fortnight' which is not one of the "
                    + "allowed values: hour, day, week, month, quarter, year",
                "dimension.time 'purchasedAt' attribute '@grains' has value 'decade' which is not one of the "
                    + "allowed values: hour, day, week, month, quarter, year"),
            messages(loadFindings(json)));
    }
}
