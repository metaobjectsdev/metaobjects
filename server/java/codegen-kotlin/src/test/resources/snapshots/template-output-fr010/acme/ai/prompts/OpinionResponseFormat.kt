// GENERATED — DO NOT EDIT — output-format prompt for template.output `acme::ai::Opinion`
// Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it.

package acme.ai.prompts

import com.metaobjects.render.extract.FieldKind
import com.metaobjects.render.extract.Format
import com.metaobjects.render.prompt.OutputFormatRenderer
import com.metaobjects.render.prompt.OutputFormatSpec
import com.metaobjects.render.prompt.PromptField
import com.metaobjects.render.prompt.PromptOverrides
import com.metaobjects.render.prompt.PromptStyle

/** Output-format prompt fragment for the `Opinion` template.output. */
object OpinionResponseFormat {
    private val SPEC: OutputFormatSpec =
        OutputFormatSpec(Format.JSON, "OpinionOutputPayload", PromptStyle.GUIDE, listOf(PromptField("text", FieldKind.STRING, true, false, null, null, "A well-reasoned response.", null, null), PromptField("confidence", FieldKind.ENUM, true, false, listOf("HIGH", "OK", "LOW"), mapOf("HIGH" to "Very confident", "LOW" to "Best guess", "OK" to "Reasonably confident"), null, null, null), PromptField("note", FieldKind.STRING, false, false, null, null, null, null, null)))
    fun renderFormat(): String = OutputFormatRenderer.render(SPEC, PromptOverrides.none())
    fun renderFormat(overrides: PromptOverrides): String = OutputFormatRenderer.render(SPEC, overrides)
}
