package com.hank.clawlive

import com.hank.clawlive.data.remote.DeviceSecretRefresher
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DeviceSecretRefresherTest {

    private fun reply(deviceId: String, current: Boolean = true) =
        """{"success":true,"user":{"deviceId":"$deviceId","deviceSecret":"example-new","deviceSecretCurrent":$current}}"""

    @Test
    fun `takes the secret of this device`() {
        assertEquals("example-new", DeviceSecretRefresher.secretFrom(reply("device-a"), "device-a"))
    }

    @Test
    fun `ignores another device and unusable replies`() {
        assertNull(DeviceSecretRefresher.secretFrom(reply("device-b"), "device-a"))
        assertNull(DeviceSecretRefresher.secretFrom(reply("device-a", current = false), "device-a"))
        assertNull(DeviceSecretRefresher.secretFrom("""{"success":false}""", "device-a"))
        assertNull(DeviceSecretRefresher.secretFrom("<html>", "device-a"))
    }
}
