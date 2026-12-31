package com.hank.clawlive

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** A tap on the wallpaper is a reaction on the phone: no request, and no words the entity did not say. */
class WallpaperTapStaticTest {
    @Test
    fun aTapSendsNothingAndPutsNoWordsInTheEntitysMouth() {
        val service = readSource("com/hank/clawlive/service/ClawWallpaperService.kt")
        val api = readSource("com/hank/clawlive/data/remote/ClawApiService.kt")
        val repository = readSource("com/hank/clawlive/data/repository/StateRepository.kt")

        assertFalse(api.contains("api/wakeup"))
        assertFalse(repository.contains("wakeUp"))
        assertFalse(service.contains("Waking up"))
        assertFalse(service.contains("I'm Awake"))
        assertTrue(service.contains("private fun handleTap()"))
        // It goes back to how it was.
        assertTrue(service.contains("from = CharacterState.EXCITED, to = first.state"))
    }

    private fun readSource(relPath: String): String =
        listOf(File("src/main/java/$relPath"), File("app/src/main/java/$relPath"))
            .firstOrNull { it.isFile }?.readText()
            ?: error("Could not locate $relPath from ${File(".").absolutePath}")
}
