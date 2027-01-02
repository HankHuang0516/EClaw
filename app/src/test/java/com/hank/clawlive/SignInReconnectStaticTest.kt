package com.hank.clawlive

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** After signing in again, live updates and push must resume without an app restart. */
class SignInReconnectStaticTest {

    @Test
    fun `every place that stores a new login announces it`() {
        val manager = readSource("com/hank/clawlive/data/local/DeviceManager.kt")
        for (name in listOf("setCredentials", "updateDeviceSecret")) {
            val body = manager.substringAfter("fun $name(").substringBefore("\n    }")
            assertTrue(name, body.trimEnd().endsWith("onCredentialsChanged?.invoke()"))
        }
        val writes = Regex("putString\\(KEY_DEVICE_SECRET, new").findAll(manager).count()
        assertEquals("a new writer must announce the change too", 2, writes)
    }

    @Test
    fun `the app reconnects and registers push for the new login`() {
        val app = readSource("com/hank/clawlive/ClawApplication.kt")
        val listener = app.substringAfter("onCredentialsChanged = {").substringBefore("}")
        assertTrue(listener.contains("SocketManager.reconnect(this)"))
        assertTrue(listener.contains("refreshAndRegisterFcmToken()"))
    }

    private fun readSource(relPath: String): String =
        listOf(File("src/main/java/$relPath"), File("app/src/main/java/$relPath")).first { it.exists() }.readText()
}
