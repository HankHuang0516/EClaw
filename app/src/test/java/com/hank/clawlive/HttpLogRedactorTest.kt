package com.hank.clawlive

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
