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
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

/** 待裁決數字角標：單一專用通知（固定 ID）setNumber(件數)。
 *  支援數字角標的 launcher 顯示數字、只支援點的顯示點；0 取消通知清角標。
 *  Dot 必修 3：PWA/原生同一登入後計數同步，依 generatedAt 防晚到覆蓋；
 *  未知/斷線不呼叫 applyCount，保留最後確認值，不跳 0；換帳號重置基準；登出/失權 clearAll。 */
object BadgeNotifier {
    private const val CHANNEL = "hub-needs-hank"
    private const val NOTIF_ID = 1420
    private const val PREFS = "hub-badge"
    fun requestPermissionIfNeeded(a: Activity) {
        if (Build.VERSION.SDK_INT >= 33 && a.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            a.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1420)
        }
    }
    /** 套用計數：generatedAt 比已存舊（晚到）就忽略；identity 換了（換帳號）先重置基準再套用。 */
    fun applyCount(ctx: Context, count: Int, generatedAt: Long, identity: String?) {
        if (count < 0 || count > 100000) return
        val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val storedIdentity = prefs.getString("identity", null)
        val switched = identity != null && storedIdentity != null && identity != storedIdentity
        if (!switched && generatedAt > 0 && generatedAt < prefs.getLong("generatedAt", 0L)) return
        val edit = prefs.edit().putInt("count", count)
        if (generatedAt > 0) edit.putLong("generatedAt", generatedAt)
        else if (switched) edit.remove("generatedAt")
        if (identity != null) edit.putString("identity", identity)
        edit.apply()
        apply(ctx, count)
    }
    /** 登出/撤銷/失權：取消通知清角標，基準一併清掉，下一個帳號不被舊 generatedAt 擋。 */
    fun clearAll(ctx: Context) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .remove("count").remove("generatedAt").remove("identity").apply()
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.cancel(NOTIF_ID)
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
