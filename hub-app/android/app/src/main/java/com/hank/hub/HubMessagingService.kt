package com.hank.hub

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/** FCM 背景更新角標：payload 只帶 count 與 generatedAt，不帶私人內容。
 *  晚到舊 push 不倒退：generatedAt 比已存舊就忽略。 */
class HubMessagingService : FirebaseMessagingService() {
    override fun onMessageReceived(msg: RemoteMessage) {
        val count = msg.data["count"]?.toIntOrNull() ?: return
        val gen = msg.data["generatedAt"]?.toLongOrNull() ?: 0L
        val prefs = getSharedPreferences("hub-badge", MODE_PRIVATE)
        if (gen < prefs.getLong("generatedAt", 0L)) return
        prefs.edit().putLong("generatedAt", gen).putInt("count", count).apply()
        BadgeNotifier.apply(this, count)
    }
    override fun onNewToken(token: String) {
        // 接線後：登入狀態下把 FCM token 註冊到中樞（伺服器只存雜湊對照裝置），不寫 log。
        getSharedPreferences("hub-badge", MODE_PRIVATE).edit().putBoolean("tokenDirty", true).apply()
    }
}
