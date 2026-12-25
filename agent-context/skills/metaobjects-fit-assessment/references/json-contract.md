# JSON contract — `fit-assessment.json`

```jsonc
{
  "assessed_project": "<name or remote URL — not a local path>",
  "assessment_version": "v3",
  "date": "YYYY-MM-DD",
  "mode": "quick | full",
  "verdicts": {
    "recommended_tier": "metadata-only | contract-spine | generators | full",
    "generators_target": "optional — the layers or subsystem, when the tier is generators",
    "confidence": "high | medium | low",
    "higher_tiers": [{ "tier": "full", "adds": "...", "needs_first": "..." }],
    "trajectory": "answered: <by whom> | assumed: <which branch>",
    "pillars": {
      "codegen": "strong-fit | fit | fit-with-a-work-item | nothing-to-model-yet",
      "runtime": "...", "drift": "...", "prompts": "..."
    }
  },
  "seams": [
    {
      "id": "kebab-stable-id",
      "kind": "file-record | server-to-page | page-to-server | browser-storage | cli-json | tool-input | file-store | message | service",
      "shape": "what crosses the boundary",
      "producer": "file:line",
      "consumers": ["file:line"],
      "existing_gate": "none | <what already checks it>",
      "closing_gate": "the MetaObjects gate, per § Capability sheet",
      "drift_incidents": 0, // integer (0 = looked, found none) or null when git history is unavailable
      "work_items": ["<id of a work item this seam waits on>"]
    }
  ],
  "work_items": [
    {
      "id": "kebab-stable-id",
      "missing": "what MetaObjects does not ship, in one line",
      "needed_for": ["file:line"],
      "ships_today": "the closest shipped capability, per § Capability sheet",
      "until_it_lands": "what the app does now",
      "size": "small | medium | large",
      "holds_back": "nothing | <the surface the app keeps writing by hand until then>"
    }
  ],
  "census_reconciliation": {
    "live_tables": 0,
    "orm_model_classes_all_lanes": 0,
    "predicted_object_entity": 0,
    "predicted_object_projection": 0,
    "predicted_object_value": 0,
    "seam_shapes": 0,
    "opaque_json_columns": 0,
    "ui_surfaces_total": 0,
    "prompt_sites": 0
  },
  "claims": [
    {
      "id": "kebab-stable-id",
      "claim_type": "fit | tier | census | drift | migrates | stays-bespoke | requirement-plan | leverage | benefit | vocab | limit | wedge",
      "claim": "one-sentence prediction",
      "pillar": "codegen | runtime | drift | prompt | n/a",
      "surface": "entity | dto | validator | repository | route | view | ui | prompt | migration | schema | payload | contract",
      "capability": "the registry capability or generator this maps to",
      "locations": ["file:line", "commit-sha"],
      "evidence": "what was read/verified",
      "impact": "LOC / call-sites / risk",
      "effort": "trivial | small | medium | large",
      "confidence": "high | medium | low",
      "checkable": true,
      "horizon": "now | later",
      "metadata_sketch": "optional — read-only proposal",
      "parity_gate": "optional — the check proving behavior-equivalence"
    }
  ]
}
```

`recommended_tier` has four values and no fifth: there is no value for declining. Use
`drift_incidents: null` when git history is unavailable and `0` when you looked and found none;
either counts the same as a seam with incidents (the count only orders the first wave). Every
gap is one `work_items` entry (M9), and no `verdicts` entry is lowered by one.

Every prose prediction gets a claim. Each P5-c line is a `requirement-plan` claim: `locations`
cite the hand-written surface, `metadata_sketch` holds the requirement, `parity_gate` names the
test, and no `verdicts` entry may rest on one. Ceiling statements carry `horizon: "later"`. Drift rows
carry `checkable: true` with real locations. The quick pass emits no JSON unless asked.
