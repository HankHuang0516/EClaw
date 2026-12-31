package com.hank.hub

import android.Manifest
import android.app.Activity
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.webkit.CookieManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/** 待裁決數字角標：單一專用通知（固定 ID）setNumber(件數)。
 *  支援數字角標的 launcher 顯示數字、只支援點的顯示點；0 取消通知清角標。
 *  Dot 必修 3 + 三項2/3 + 剩兩項2：PWA/原生同一登入後計數同步，世代建立/
 *  清除由同一權威狀態管理（本物件 synchronized 轉換 + revision 單調遞增 +
 *  退休世代清單）；建立不同世代與清除類推播先向伺服器核實當前世代
 *  （/app/me）才套用，舊世代更新/清除/establish（登出後在途、換帳號前、
 *  撤銷後延遲）一律不套用、不清新世代；同世代依 generatedAt 防晚到覆蓋；
 *  未知/斷線保留最後確認值不跳 0。私人狀態只存 MODE_PRIVATE
 *  SharedPreferences（核准裝置狀態保存），不進任何快取，登出清除
 *  （退休清單只留世代雜湊配對）。 */
object BadgeNotifier {
    private const val CHANNEL = "hub-needs-hank"
    private const val NOTIF_ID = 1420
    private const val PREFS = "hub-badge"
    private const val ME_URL = "https://eclawbot.com/api/aihankapps/hub/app/me"
    fun requestPermissionIfNeeded(a: Activity) {
        if (Build.VERSION.SDK_INT >= 33 && a.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            a.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1420)
        }
    }
    private fun retired(prefs: android.content.SharedPreferences): MutableList<String> =
        (prefs.getString("retired", "") ?: "").split("\n").filter { it.isNotBlank() }.toMutableList()
    private fun retire(list: MutableList<String>, identity: String?, generation: String?) {
        if (identity.isNullOrBlank() || generation.isNullOrBlank()) return
        val key = "$identity|$generation"
        list.remove(key); list.add(key)
        while (list.size > 8) list.removeAt(0)
    }
    /** 建立登入世代（頁面核實 /app/me 後經 bridge 呼叫）：同世代不動現值；
     *  不同世代再向伺服器核實為當前世代才建立，舊在途 establish 不覆蓋新世代。 */
    fun establish(ctx: Context, identity: String?, generation: String?) {
        if (identity.isNullOrBlank() || generation.isNullOrBlank()) return
        val app = ctx.applicationContext
        val startRevision: Long
        synchronized(this) {
            val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            if (prefs.getString("identity", null) == identity &&
                prefs.getString("generation", null) == generation) return
            startRevision = prefs.getLong("revision", 0L)
        }
        thread {
            when (val current = verifyCurrentGeneration()) {
                // 核實期間已有清除/建立轉換（revision 變更）就不套用在途結果，
                // 下一輪同步以當時權威狀態再建立，避免清除後復活。
                is CurrentGeneration.Verified ->
                    establishVerified(app, current.identity, current.generation, startRevision)
                CurrentGeneration.None -> clearAll(app, startRevision) // 伺服器已無登入；延遲 None 不清核實後新世代
                CurrentGeneration.Unknown -> Unit // 核實不到保留現值，下次同步再建立
            }
        }
    }
    @Synchronized
    private fun establishVerified(ctx: Context, identity: String, generation: String,
                                  expectedRevision: Long? = null) {
        val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (prefs.getString("identity", null) == identity &&
            prefs.getString("generation", null) == generation) return
        if (expectedRevision != null && prefs.getLong("revision", 0L) != expectedRevision) return
        val list = retired(prefs)
        retire(list, prefs.getString("identity", null), prefs.getString("generation", null))
        list.remove("$identity|$generation")
        prefs.edit().remove("count").remove("generatedAt")
            .putString("identity", identity).putString("generation", generation)
            .putString("retired", list.joinToString("\n"))
            .putLong("revision", prefs.getLong("revision", 0L) + 1).apply()
        apply(ctx, 0)
    }
    /** 套用計數：世代或身分與當前已驗證世代不符一律忽略（舊世代延遲更新）；
     *  同世代 generatedAt 比已存舊（晚到）忽略。 */
    @Synchronized
    fun applyCount(ctx: Context, count: Int, generatedAt: Long, identity: String?, generation: String?) {
        if (count < 0 || count > 100000) return
        val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val storedGeneration = prefs.getString("generation", null) ?: return
        if (generation != storedGeneration || identity != prefs.getString("identity", null)) return
        if (generatedAt > 0 && generatedAt < prefs.getLong("generatedAt", 0L)) return
        val edit = prefs.edit().putInt("count", count)
        if (generatedAt > 0) edit.putLong("generatedAt", generatedAt)
        edit.apply()
        apply(ctx, count)
    }
    /** 條件清除：只清指定世代，當前已是新世代時舊清除不套用（清除與普通
     *  更新同樣核實世代）。 */
    @Synchronized
    fun clearFor(ctx: Context, identity: String?, generation: String?,
                 expectedRevision: Long? = null) {
        val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        // 非同步核實期間已有建立/清除轉換（revision 變更）：延遲結果不套用，
        // 不清掉核實開始後才建立的新登入世代（與 establish 同一權威狀態）。
        if (expectedRevision != null && prefs.getLong("revision", 0L) != expectedRevision) return
        val storedIdentity = prefs.getString("identity", null)
        val storedGeneration = prefs.getString("generation", null)
        if (!generation.isNullOrBlank() && storedGeneration != null &&
            (identity != storedIdentity || generation != storedGeneration)) return
        clearLocked(ctx, identity ?: storedIdentity, generation ?: storedGeneration)
    }
    /** 清除類推播/登入頁：先核實伺服器當前世代，仍是被清世代或已換新世代
     *  都不清新世代；伺服器無登入才清；核實不到保留。 */
    fun clearVerified(ctx: Context, identity: String?, generation: String?) {
        val app = ctx.applicationContext
        val startRevision: Long
        synchronized(this) {
            val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val storedGeneration = prefs.getString("generation", null)
            if (!generation.isNullOrBlank() && storedGeneration != null &&
                (identity != prefs.getString("identity", null) || generation != storedGeneration)) return
            startRevision = prefs.getLong("revision", 0L)
        }
        thread {
            // 核實結果延遲回來時若權威狀態已轉換（新登入建立/清除），
            // 舊結果一律不套用：不清新世代、不以舊世代覆寫新狀態。
            when (val current = verifyCurrentGeneration()) {
                is CurrentGeneration.Verified ->
                    establishVerified(app, current.identity, current.generation, startRevision)
                CurrentGeneration.None -> clearFor(app, identity, generation, startRevision)
                CurrentGeneration.Unknown -> Unit
            }
        }
    }
    /** 權威清除（伺服器已核實無登入）：取消通知清角標，世代進退休清單。 */
    @Synchronized
    fun clearAll(ctx: Context, expectedRevision: Long? = null) {
        val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        // 非同步核實延遲結果：期間已有建立/清除轉換就不套用，不清新世代。
        if (expectedRevision != null && prefs.getLong("revision", 0L) != expectedRevision) return
        clearLocked(ctx, prefs.getString("identity", null), prefs.getString("generation", null))
    }
    private fun clearLocked(ctx: Context, identity: String?, generation: String?) {
        val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val list = retired(prefs)
        retire(list, identity, generation)
        prefs.edit().remove("count").remove("generatedAt").remove("identity").remove("generation")
            .putString("retired", list.joinToString("\n"))
            .putLong("revision", prefs.getLong("revision", 0L) + 1).apply()
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.cancel(NOTIF_ID)
    }
    fun storedPair(ctx: Context): Pair<String?, String?> {
        val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return prefs.getString("identity", null) to prefs.getString("generation", null)
    }
    private sealed class CurrentGeneration {
        data class Verified(val identity: String, val generation: String) : CurrentGeneration()
        object None : CurrentGeneration()
        object Unknown : CurrentGeneration()
    }
    // 向伺服器核實當前世代（cookie 只帶給 eclawbot.com 本站，不寫 log）。
    private fun verifyCurrentGeneration(): CurrentGeneration {
        return try {
            val cookies = CookieManager.getInstance().getCookie("https://eclawbot.com/")
            if (cookies.isNullOrBlank()) return CurrentGeneration.Unknown
            val conn = URL(ME_URL).openConnection() as HttpURLConnection
            conn.connectTimeout = 10000
            conn.readTimeout = 10000
            conn.setRequestProperty("Cookie", cookies)
            conn.setRequestProperty("Cache-Control", "no-store")
            val code = conn.responseCode
            if (code == 401 || code == 403) { conn.disconnect(); return CurrentGeneration.None }
            if (code !in 200..299) { conn.disconnect(); return CurrentGeneration.Unknown }
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            conn.disconnect()
            val json = JSONObject(body)
            val identity = json.optString("identity")
            val generation = json.optString("generation")
            if (identity.isBlank() || generation.isBlank()) CurrentGeneration.Unknown
            else CurrentGeneration.Verified(identity, generation)
        } catch (_: Exception) {
            CurrentGeneration.Unknown
        }
    }
    fun apply(ctx: Context, count: Int) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        if (count <= 0) { nm.cancel(NOTIF_ID); return }
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "待裁決", NotificationManager.IMPORTANCE_DEFAULT))
        val open = PendingIntent.getActivity(ctx, 0,
            Intent(ctx, MainActivity::class.java).putExtra(MainActivity.EXTRA_OPEN_ALERTS, true),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val n = NotificationCompat.Builder(ctx, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("中樞")
            .setContentText("有 $count 件待裁決")
            .setNumber(count)
            .setContentIntent(open)
            .setOnlyAlertOnce(true)
            .build()
        if (Build.VERSION.SDK_INT < 33 || ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) {
            NotificationManagerCompat.from(ctx).notify(NOTIF_ID, n)
        }
    }
}
