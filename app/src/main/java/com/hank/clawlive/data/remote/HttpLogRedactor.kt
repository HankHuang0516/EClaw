package com.hank.clawlive.data.remote

/** Masks credential fields in HTTP log lines (debug builds only; release builds log nothing). */
object HttpLogRedactor {

    private const val MASK = "[REDACTED]"
    private const val NAME = "[A-Za-z0-9_-]*(?:secret|token|password|jwt|api_?key|credential)[A-Za-z0-9_-]*"

    val HEADERS = listOf("Authorization", "Cookie", "Set-Cookie", "X-Device-Secret", "X-Bot-Secret")

    // "deviceSecret":"..." in a JSON body
    private val jsonField = Regex("""("$NAME"\s*:\s*)"(?:[^"\\]|\\.)*"""", RegexOption.IGNORE_CASE)

    // "vars":{...}: every value of the device variables
    private val jsonVars = Regex(""""vars"\s*:\s*\{(?:"(?:[^"\\]|\\.)*"|[^"}])*\}""", RegexOption.IGNORE_CASE)

    // ?deviceSecret=... in an address or a form body
    private val formField = Regex("""((?:^|[?&\s])$NAME=)[^&\s]*""", RegexOption.IGNORE_CASE)

    fun redact(line: String): String = line
        .replace(jsonVars) { "\"vars\":\"$MASK\"" }
        .replace(jsonField) { "${it.groupValues[1]}\"$MASK\"" }
        .replace(formField) { "${it.groupValues[1]}$MASK" }
}
