package com.hank.clawlive.data.remote

import android.content.Context
import android.webkit.CookieManager
import com.google.gson.JsonParser
import com.hank.clawlive.data.local.DeviceManager
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import timber.log.Timber
import java.io.IOException
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Picks up a changed device secret while the server still accepts the previous
 * one. The server marks such responses with [STALE_HEADER]; the current secret
 * is then read through the signed-in WebView session. Without a session the
 * user signs in again as before.
 */
object DeviceSecretRefresher : Interceptor {

    const val STALE_HEADER = "X-Device-Secret-Stale"
    private const val BASE_URL = "https://eclawbot.com"
    private const val SESSION_COOKIE = "eclaw_session="

    private var appContext: Context? = null
    private val running = AtomicBoolean(false)

    // Cookies the server refused; asking again helps only after a new sign-in.
    @Volatile private var endedCookies: String? = null

    // Own client: the shared one logs response bodies, and this body holds the secret.
    private val client by lazy { OkHttpClient() }

    fun init(context: Context) {
        appContext = context.applicationContext
    }

    override fun intercept(chain: Interceptor.Chain): Response {
        val response = chain.proceed(chain.request())
        if (response.header(STALE_HEADER) == "1") refresh()
        return response
    }

    /** The secret to store, or null when the reply is for another device or not confirmed as current. */
    fun secretFrom(body: String, deviceId: String): String? = try {
        val user = JsonParser.parseString(body).asJsonObject.getAsJsonObject("user")
        user?.takeIf { it.get("deviceId")?.asString == deviceId && it.get("deviceSecretCurrent")?.asBoolean == true }
            ?.get("deviceSecret")?.asString
    } catch (_: Exception) {
        null
    }

    private fun refresh() {
        val context = appContext ?: return
        if (!running.compareAndSet(false, true)) return
        try {
            val cookies = CookieManager.getInstance().getCookie(BASE_URL)
            if (cookies == null || !cookies.contains(SESSION_COOKIE) || cookies == endedCookies) {
                running.set(false)
                return
            }
            val request = Request.Builder().url("$BASE_URL/api/auth/me").header("Cookie", cookies).build()
            client.newCall(request).enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    running.set(false)
                }

                override fun onResponse(call: Call, response: Response) {
                    try {
                        response.use {
                            if (it.code == 401) endedCookies = cookies
                            if (!it.isSuccessful) return
                            val manager = DeviceManager.getInstance(context)
                            val secret = secretFrom(it.body?.string().orEmpty(), manager.deviceId) ?: return
                            manager.updateDeviceSecret(manager.deviceId, secret)
                            Timber.i("[DeviceSecret] refreshed")
                        }
                    } catch (_: Exception) {
                        // Next marked response tries again.
                    } finally {
                        running.set(false)
                    }
                }
            })
        } catch (_: Exception) {
            running.set(false)
        }
    }
}
