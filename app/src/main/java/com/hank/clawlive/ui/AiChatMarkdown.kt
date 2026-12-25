package com.hank.clawlive.ui

/** Turns an AI assistant answer into the HTML shown in the chat. Same link rule as portal/shared/ai-chat.js. */
object AiChatMarkdown {
    private const val SITE = "https://eclawbot.com"
    private val BOLD = Regex("\\*\\*(.+?)\\*\\*")
    private val CODE = Regex("`([^`]+)`")
    private val CODE_BLOCK = Regex("```\\w*\\n([\\s\\S]*?)```")

    // Web and mail addresses and pages of our site become links; anything else stays as written.
    private val LINK = Regex("""\[([^\]]+)\]\(((?:https?://|mailto:|/(?!/))[^\s"'`<>()]*)\)""")

    fun toHtml(text: String): String {
        var html = text
            .replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
        html = html.replace(BOLD, "<b>$1</b>")
        html = html.replace(CODE, "<tt>$1</tt>")
        html = html.replace(CODE_BLOCK, "<pre>$1</pre>")
        html = html.replace(LINK) { match ->
            val (label, address) = match.destructured
            val href = if (address.startsWith("/")) SITE + address else address
            "<a href=\"$href\">$label</a>"
        }
        return html.replace("\n", "<br>")
    }
}
