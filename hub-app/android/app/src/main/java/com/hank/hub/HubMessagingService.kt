package com.hank.hub

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/** FCM 背景更新角標：payload 只帶 count、generatedAt、identity，不帶私人內容。
 *  晚到舊 push 不倒退（BadgeNotifier.applyCount 依 generatedAt 判斷）；
 *  badgeClear（登出/撤銷/失權）清角標與基準。 */
class HubMessagingService : FirebaseMessagingService() {
    override fun onMessageReceived(msg: RemoteMessage) {
        if (msg.data["badgeClear"] == "true") { BadgeNotifier.clearAll(this); return }
        val count = msg.data["count"]?.toIntOrNull() ?: return // 未知保留，不跳 0
        val gen = msg.data["generatedAt"]?.toLongOrNull() ?: 0L
        BadgeNotifier.applyCount(this, count, gen, msg.data["identity"])
    }
    override fun onNewToken(token: String) {
        // 新 token 立刻嘗試註冊（登入狀態下綁身分+裝置）；未登入則標 dirty，開 App 登入後重試。
        getSharedPreferences("hub-badge", MODE_PRIVATE).edit().putBoolean("tokenDirty", true).apply()
        PushRegistrar.registerIfPossible(this)
    }
}
