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
 *  Dot 必修 3 + 三項2/3：PWA/原生同一登入後計數同步，以當前已驗證登入世代
 *  （generation，establish 建立）為準，舊世代更新（登出後在途、換帳號前、撤銷後
 *  延遲）一律不套用；同世代依 generatedAt 防晚到覆蓋；未知/斷線保留最後確認值
 *  不跳 0；登出/失權 clearAll 清世代。私人狀態只存 MODE_PRIVATE
 *  SharedPreferences（核准裝置狀態保存），不進任何快取，登出清除。 */
object BadgeNotifier {
    private const val CHANNEL = "hub-needs-hank"
    private const val NOTIF_ID = 1420
    private const val PREFS = "hub-badge"
    fun requestPermissionIfNeeded(a: Activity) {
        if (Build.VERSION.SDK_INT >= 33 && a.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            a.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1420)
        }
    }
    /** 建立當前已驗證登入世代（頁面核實 /app/me 後經 bridge 呼叫）。
     *  世代/身分變更重置基準並清舊顯示；同世代重複建立不動現值。 */
    fun establish(ctx: Context, identity: String?, generation: String?) {
        if (identity.isNullOrBlank() || generation.isNullOrBlank()) return
        val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (prefs.getString("identity", null) == identity &&
            prefs.getString("generation", null) == generation) return
        prefs.edit().remove("count").remove("generatedAt")
            .putString("identity", identity).putString("generation", generation).apply()
        apply(ctx, 0)
    }
    /** 套用計數：世代或身分與當前已驗證世代不符一律忽略（舊世代延遲更新）；
     *  同世代 generatedAt 比已存舊（晚到）忽略。 */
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
    /** 登出/撤銷/失權：取消通知清角標，基準一併清掉，下一個帳號不被舊 generatedAt 擋。 */
    fun clearAll(ctx: Context) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .remove("count").remove("generatedAt").remove("identity").remove("generation").apply()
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
