package com.hank.hub

import android.content.Context
import android.webkit.CookieManager
import com.google.firebase.messaging.FirebaseMessaging
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/** FCM 推播註冊接線（看板卡 1420 Dot 必修 3）：登入後把 FCM token 註冊到中樞
 *  POST /api/aihankapps/hub/app/push-registrations，伺服器綁目前登入身分+裝置；
 *  登出/撤銷/失權時伺服器同步刪註冊。未登入（401）保留 tokenDirty，下次開 App/登入後重試。
 *  token 只送中樞正式 HTTPS，不寫 log；cookie 只帶給 eclawbot.com 本站。 */
object PushRegistrar {
    private const val REGISTER_URL = "https://eclawbot.com/api/aihankapps/hub/app/push-registrations"
    fun registerIfPossible(ctx: Context) {
        FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
            if (!task.isSuccessful) return@addOnCompleteListener
            val token = task.result ?: return@addOnCompleteListener
            thread { post(ctx.applicationContext, token) }
        }
    }
    private fun post(ctx: Context, token: String) {
        val prefs = ctx.getSharedPreferences("hub-badge", Context.MODE_PRIVATE)
        val (pairIdentity, pairGeneration) = BadgeNotifier.storedPair(ctx)
        try {
            val cookies = CookieManager.getInstance().getCookie("https://eclawbot.com/")
            if (cookies.isNullOrBlank()) { prefs.edit().putBoolean("tokenDirty", true).apply(); return }
            val conn = URL(REGISTER_URL).openConnection() as HttpURLConnection
            conn.requestMethod = "POST"
            conn.connectTimeout = 10000
            conn.readTimeout = 10000
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json")
            conn.setRequestProperty("Origin", "https://eclawbot.com")
            conn.setRequestProperty("Cookie", cookies)
            val body = JSONObject().put("platform", "android").put("endpoint", token).toString()
            conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            val code = conn.responseCode
            conn.disconnect()
            when (code) {
                200 -> prefs.edit().putBoolean("tokenDirty", false).apply()
                401 -> prefs.edit().putBoolean("tokenDirty", true).apply() // 還沒登入，登入後重試
                403 -> { // 無裁決權限：清角標，不再註冊
                    prefs.edit().putBoolean("tokenDirty", false).apply()
                    BadgeNotifier.clearFor(ctx, pairIdentity, pairGeneration) // 只清註冊當下世代，不清新登入
                }
                else -> prefs.edit().putBoolean("tokenDirty", true).apply()
            }
        } catch (_: Exception) {
            prefs.edit().putBoolean("tokenDirty", true).apply() // 斷線保留，下次重試
        }
    }
}
