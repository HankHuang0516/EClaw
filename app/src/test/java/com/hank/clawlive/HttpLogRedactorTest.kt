package com.hank.clawlive

import com.hank.clawlive.data.remote.HttpLogRedactor
import com.hank.clawlive.data.remote.HttpLogRedactor.redact
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

class HttpLogRedactorTest {

    @Test
    fun `masks credential fields in a JSON body and keeps the rest`() {
        assertEquals(
            """{"deviceId":"device-a","deviceSecret":"[REDACTED]","botSecret" : "[REDACTED]","entityId":0}""",
            redact("""{"deviceId":"device-a","deviceSecret":"example","botSecret" : "ex\"ample","entityId":0}""")
        )
        assertEquals("""{"user":{"authToken":"[REDACTED]","name":"A"}}""", redact("""{"user":{"authToken":"example","name":"A"}}"""))
    }

    @Test
    fun `masks device variables`() {
        assertEquals(
            """{"ok":true,"vars":"[REDACTED]","count":2}""",
            redact("""{"ok":true,"vars":{"A":"x}y","B":"z"},"count":2}""")
        )
    }

    @Test
    fun `masks addresses and form bodies`() {
        assertEquals(
            "--> GET https://example.test/api/entities?deviceId=device-a&deviceSecret=[REDACTED] http/1.1",
            redact("--> GET https://example.test/api/entities?deviceId=device-a&deviceSecret=example http/1.1")
        )
        assertEquals("password=[REDACTED]&name=A", redact("password=example&name=A"))
    }

    @Test
    fun `masks nested values and lists`() {
        assertEquals("""{"vars":"[REDACTED]","n":1}""", redact("""{"vars":{"A":{"B":"example"},"C":["example"]},"n":1}"""))
        assertEquals("""{"vars":"[REDACTED]","n":1}""", redact("""{"vars":[{"key":"A","value":"example"}],"n":1}"""))
        assertEquals("""{"secrets":"[REDACTED]","tokens":"[REDACTED]"}""", redact("""{"secrets":["example","b"],"tokens":[["example"]]}"""))
        assertEquals("""{"bindingCode":"[REDACTED]","n":1}""", redact("""{"bindingCode":123456,"n":1}"""))
        assertEquals("""{"list":[{"botSecret":"[REDACTED]"},{"name":"A"}]}""", redact("""{"list":[{"botSecret":"example"},{"name":"A"}]}"""))
    }

    @Test
    fun `masks a string that holds JSON`() {
        assertEquals("""{"body":"[REDACTED]","n":1}""", redact("""{"body":"{\"deviceSecret\":\"example\"}","n":1}"""))
        assertEquals("""{"body":"[REDACTED]"}""", redact("""{"body":"{\\\"deviceSecret\\\":\\\"example\\\"}"}"""))
        assertEquals("""{"body":"[REDACTED]"}""", redact("""{"body":"{\"vars\":{\"A\":\"example\"}}"}"""))
        val quote = """{"text":"she said \"token\" twice"}"""
        assertEquals(quote, redact(quote))
    }

    @Test
    fun `masks credential headers`() {
        listOf("X-Channel-Api-Key", "X-Device-Secret", "Authorization").forEach { assertEquals(true, it in HttpLogRedactor.HEADERS) }
    }

    @Test
    fun `cuts long bodies before masking`() {
        val body = """{"text":"${"a\\n".repeat(20000)}","deviceSecret":"example"}"""
        val logged = redact(body)
        assertEquals(true, logged.length < HttpLogRedactor.MAX_LENGTH + 100)
        assertEquals(true, logged.endsWith("(${body.length} characters)"))
        val cut = redact("""{"deviceSecret":"${"e".repeat(20000)}"}""")
        assertEquals("""{"deviceSecret":"[REDACTED]"... (20019 characters)""", cut)
        assertEquals(true, redact("[".repeat(50000)).startsWith("[["))
    }

    @Test
    fun `leaves ordinary lines alone`() {
        val line = """<-- 200 https://example.test/api/status?deviceId=device-a (12ms) {"message":"hello"}"""
        assertEquals(line, redact(line))
    }

    @Test
    fun `release builds do not log requests`() {
        val source = File("src/main/java/com/hank/clawlive/data/remote/NetworkModule.kt").readText()
        assertEquals(1, Regex("""addInterceptor\(loggingInterceptor\)""").findAll(source).count())
        assertEquals(1, Regex("""if \(BuildConfig\.DEBUG\) HttpLoggingInterceptor\.Level\.BODY else HttpLoggingInterceptor\.Level\.NONE""").findAll(source).count())
    }
}
