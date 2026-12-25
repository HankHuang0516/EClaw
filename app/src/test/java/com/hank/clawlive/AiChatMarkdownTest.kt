package com.hank.clawlive

import com.hank.clawlive.ui.AiChatMarkdown
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Links in the AI assistant's answers. The cases are those of backend/tests/jest/ai-chat-links.test.js. */
class AiChatMarkdownTest {
    @Test
    fun `web and mail addresses become links`() {
        for (url in listOf("https://eclawbot.com/r/settings", "https://github.com/a/b/issues/1", "http://example.test/x?a=1&b=2#c", "mailto:someone@example.test")) {
            assertEquals("see <a href=\"${url.replace("&", "&amp;")}\">here</a>.", AiChatMarkdown.toHtml("see [here]($url)."))
        }
    }

    @Test
    fun `a page of our site opens on our site`() {
        assertEquals("<a href=\"https://eclawbot.com/portal/settings.html\">設定</a>", AiChatMarkdown.toHtml("[設定](/portal/settings.html)"))
    }

    @Test
    fun `anything else stays text`() {
        for (url in listOf(
            "https://example.test/\" title=\"x", "https://example.test/' title='x", "https://example.test/ x", "https://example.test/`a`",
            "mailto:a@example.test\" x=\"", "script:x", "intent:x", "//example.test/x", "data:text/plain,x", " https://example.test"
        )) {
            val html = AiChatMarkdown.toHtml("see [here]($url) end")
            assertFalse(url, html.contains("<a "))
            assertTrue(url, html.contains("[here]("))
        }
    }

    @Test
    fun `the rest of the formatting is unchanged`() {
        assertEquals("<b>a</b> <tt>b</tt><br>&lt;i&gt; \$1", AiChatMarkdown.toHtml("**a** `b`\n<i> \$1"))
    }

    @Test
    fun `the chat uses it`() {
        val sheet = File("src/main/java/com/hank/clawlive/ui/AiChatBottomSheet.kt").readText()
        assertTrue(sheet.contains("AiChatMarkdown.toHtml("))
        assertFalse(sheet.contains("<a href="))
    }
}
