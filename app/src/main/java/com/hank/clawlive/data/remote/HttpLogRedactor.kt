package com.hank.clawlive.data.remote

/**
 * Masks credential fields in HTTP log lines (debug builds only; release builds log nothing).
 *
 * One pass over at most [MAX_LENGTH] characters, without recursion, so a large or
 * malformed body cannot slow the app down or overflow the stack.
 */
object HttpLogRedactor {

    const val MAX_LENGTH = 8000

    private const val MASK = "[REDACTED]"
    private const val WORDS =
        "secret|token|password|jwt|api[_-]?key|channel[_-]?key|credential|binding[_-]?code|authorization|cookie"

    val HEADERS = listOf(
        "Authorization", "Cookie", "Set-Cookie", "X-Device-Secret", "X-Bot-Secret",
        "X-Channel-Api-Key", "X-Channel-Api-Secret", "X-Channel-Key", "X-Api-Key"
    )

    private val sensitiveName = Regex(WORDS, RegexOption.IGNORE_CASE)

    // Whole objects of values the person typed in
    private val sensitiveObjects = setOf("vars", "devicevars", "env")

    // \"deviceSecret\": inside a string that holds JSON itself
    private val nestedField = Regex("""(?:$WORDS|\\"vars)[A-Za-z0-9_-]*\\+"\s*:""", RegexOption.IGNORE_CASE)

    // ?deviceSecret=... in an address or a form body
    private val formField = Regex(
        """((?:^|[?&\s"])[A-Za-z0-9_-]{0,40}(?:$WORDS)[A-Za-z0-9_-]{0,40}=)[^&\s"]*""",
        RegexOption.IGNORE_CASE
    )

    fun redact(line: String): String {
        val text = if (line.length > MAX_LENGTH) line.substring(0, MAX_LENGTH) else line
        val masked = maskJson(text).replace(formField) { "${it.groupValues[1]}$MASK" }
        return if (text.length < line.length) "$masked... (${line.length} characters)" else masked
    }

    private fun maskJson(text: String): String {
        val out = StringBuilder(text.length)
        var i = 0
        while (i < text.length) {
            if (text[i] != '"') {
                out.append(text[i])
                i++
                continue
            }
            val end = endOfString(text, i)
            val quoted = text.substring(i, end)
            i = end
            val valueStart = startOfValue(text, end)
            if (valueStart < 0) {
                out.append(if (nestedField.containsMatchIn(quoted)) "\"$MASK\"" else quoted)
                continue
            }
            out.append(quoted)
            val name = quoted.trim('"')
            if (sensitiveName.containsMatchIn(name) || name.lowercase() in sensitiveObjects) {
                out.append(text, end, valueStart).append("\"$MASK\"")
                i = endOfValue(text, valueStart)
            }
        }
        return out.toString()
    }

    /** Index after the closing quote, or the end of a cut-off text. */
    private fun endOfString(text: String, start: Int): Int {
        var i = start + 1
        while (i < text.length) {
            when (text[i]) {
                '\\' -> i++
                '"' -> return i + 1
            }
            i++
        }
        return text.length
    }

    /** Index of the value when a colon follows the string that ends at [end], or -1. */
    private fun startOfValue(text: String, end: Int): Int {
        var i = end
        while (i < text.length && text[i].isWhitespace()) i++
        if (i >= text.length || text[i] != ':') return -1
        i++
        while (i < text.length && text[i].isWhitespace()) i++
        return i
    }

    /** Index after a string, object, array, number or word. */
    private fun endOfValue(text: String, start: Int): Int {
        var i = start
        var depth = 0
        while (i < text.length) {
            when (text[i]) {
                '"' -> {
                    i = endOfString(text, i)
                    if (depth == 0) return i
                    continue
                }
                '{', '[' -> depth++
                '}', ']' -> {
                    if (depth == 0) return i
                    depth--
                    if (depth == 0) return i + 1
                }
                ',' -> if (depth == 0) return i
            }
            i++
        }
        return text.length
    }
}
