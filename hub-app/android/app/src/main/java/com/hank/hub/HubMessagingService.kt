package com.hank.hub

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/** FCM 背景更新角標：payload 只帶 count、generatedAt、identity、generation，
 *  不帶私人內容。世代不符（舊世代延遲 push）不套用，同世代晚到不倒退
 *  （BadgeNotifier.applyCount）；badgeClear（登出/撤銷/失權）帶 identity+
 *  generation，與普通更新同樣核實當前世代才清，舊世代清除不清新世代。 */
class HubMessagingService : FirebaseMessagingService() {
    override fun onMessageReceived(msg: RemoteMessage) {
        if (msg.data["badgeClear"] == "true") {
            BadgeNotifier.clearVerified(this, msg.data["identity"], msg.data["generation"]); return
        }
        val count = msg.data["count"]?.toIntOrNull() ?: return // 未知保留，不跳 0
        val gen = msg.data["generatedAt"]?.toLongOrNull() ?: 0L
        BadgeNotifier.applyCount(this, count, gen, msg.data["identity"], msg.data["generation"])
    }
    override fun onNewToken(token: String) {
        // 新 token 立刻嘗試註冊（登入狀態下綁身分+裝置）；未登入則標 dirty，開 App 登入後重試。
        getSharedPreferences("hub-badge", MODE_PRIVATE).edit().putBoolean("tokenDirty", true).apply()
        PushRegistrar.registerIfPossible(this)
    }
}
