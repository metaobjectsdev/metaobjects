package com.metaobjects.metadata.ktx

import com.metaobjects.render.InMemoryProvider
import com.metaobjects.render.RenderException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class RenderTest {

    @Test fun `render builder renders inline template`() {
        val out = render {
            template = "Hello {{name}}!"
            payload = mapOf("name" to "Ada")
            provider = InMemoryProvider(emptyMap())
        }
        assertEquals("Hello Ada!", out)
    }

    @Test fun `render builder via ref + provider`() {
        val out = render {
            ref = "g/s"
            payload = mapOf("name" to "Bob")
            provider = InMemoryProvider(mapOf("g/s" to "Hi {{name}}"))
        }
        assertEquals("Hi Bob", out)
    }

    @Test fun `render builder default format is text`() {
        val out = render {
            template = "{{value}}"
            payload = mapOf("value" to "<b>raw</b>")
            provider = InMemoryProvider(emptyMap())
        }
        assertEquals("<b>raw</b>", out)
    }

    @Test fun `render builder honors format html`() {
        val out = render {
            template = "{{value}}"
            payload = mapOf("value" to "<b>raw</b>")
            provider = InMemoryProvider(emptyMap())
            format = "html"
        }
        assertEquals("&lt;b&gt;raw&lt;/b&gt;", out)
    }

    @Test fun `render builder throws when neither template nor ref set`() {
        assertFailsWith<RenderException> {
            render {
                payload = mapOf("k" to "v")
                provider = InMemoryProvider(emptyMap())
            }
        }
    }

    @Test fun `render builder throws when both template and ref set`() {
        assertFailsWith<RenderException> {
            render {
                template = "inline"
                ref = "g/s"
                payload = mapOf("k" to "v")
                provider = InMemoryProvider(mapOf("g/s" to "via-ref"))
            }
        }
    }

    @Test fun `render builder null inner field hides outer field of same name`() {
        val out = render {
            template = """
                {{#items}}
                {{label}}: val=[{{title}}] sec=[{{#title}}yes{{/title}}] inv=[{{^title}}no{{/title}}] dot=[{{owner.name}}] dotsec=[{{#owner.name}}yes{{/owner.name}}] dotinv=[{{^owner.name}}no{{/owner.name}}]
                {{/items}}
                {{#nested}}
                nested: val=[{{title}}] sec=[{{#title}}yes{{/title}}] inv=[{{^title}}no{{/title}}]
                {{/nested}}
            """.trimIndent() + "\n"
            payload = mapOf(
                "title" to "Outer",
                "owner" to mapOf("name" to "OuterOwner"),
                "items" to listOf(
                    mapOf("label" to "null-inner", "title" to null, "owner" to null),
                    mapOf("label" to "filled-inner", "title" to "Inner", "owner" to mapOf("name" to "InnerOwner")),
                    mapOf("label" to "absent-inner"),
                    mapOf("label" to "null-leaf", "title" to null, "owner" to mapOf("name" to null)),
                ),
                "nested" to mapOf("title" to null),
            )
            provider = InMemoryProvider(emptyMap())
        }
        assertEquals(
            "null-inner: val=[] sec=[] inv=[no] dot=[OuterOwner] dotsec=[yes] dotinv=[]\n" +
                "filled-inner: val=[Inner] sec=[yes] inv=[] dot=[InnerOwner] dotsec=[yes] dotinv=[]\n" +
                "absent-inner: val=[Outer] sec=[yes] inv=[] dot=[OuterOwner] dotsec=[yes] dotinv=[]\n" +
                "null-leaf: val=[] sec=[] inv=[no] dot=[] dotsec=[] dotinv=[no]\n" +
                "nested: val=[] sec=[] inv=[no]\n",
            out,
        )
    }
}
