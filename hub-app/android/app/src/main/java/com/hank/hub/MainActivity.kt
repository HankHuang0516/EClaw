package com.hank.hub

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.JavascriptInterface
import android.webkit.WebViewClient

/** 中樞 Android 原生外殼（看板卡 1420）：載同一正式 HTTPS 中樞，不上架/不上傳/不送審。
 *  對外開放的 Activity 不收別的 App 傳來的網址（不讀 hub_url），只收固定警示頁旗標；
 *  其餘一律載中樞首頁。登入走正式頁；記住裝置憑證由伺服器 HttpOnly cookie 保存。
 *  角標與 PWA 同一登入後計數同步：頁面讀 badge-count 後經 HubNativeBadge bridge 套用
 *  （只收件數/generatedAt/identity，不收網址/憑證；外部頁不進 WebView，bridge 不外露）。
 *  登入頁出現＝登出/撤銷/失權，清角標；登入後頁面載入完成時註冊 FCM token。 */
class MainActivity : Activity() {
    private lateinit var web: WebView
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        web = WebView(this)
        setContentView(web)
        CookieManager.getInstance().setAcceptCookie(true)
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                val u = req.url
                // 只放行中樞路徑在 WebView 內載入
                if (u.scheme == "https" && u.host == "eclawbot.com" &&
                    (u.path ?: "").startsWith("/AiHankApps/hub/")) return false
                // 其他 https 開系統瀏覽器；非 https 一律不開
                if (u.scheme == "https") {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(u.toString())))
                }
                return true
            }
            override fun onPageFinished(view: WebView, url: String) {
                super.onPageFinished(view, url)
                val path = Uri.parse(url).path ?: ""
                if (path == "/AiHankApps/hub/login") {
                    BadgeNotifier.clearVerified(this@MainActivity, null, null) // 核實當前世代才清，不清新登入
                } else if (path.startsWith("/AiHankApps/hub/")) {
                    PushRegistrar.registerIfPossible(this@MainActivity) // 登入後註冊/補註冊 FCM
                }
            }
        }
        // 角標 bridge：只給中樞頁面（WebView 只載中樞路徑）套用計數/清除，不提供其他能力。
        // 三方法皆 @JavascriptInterface（無標註真 WebView 呼叫不到）；自動化測試
        // 只斷言標註存在，真 WebView 實際呼叫與角標顯示留 Mac+Hank 實機驗證，不假驗。
        web.addJavascriptInterface(object {
            @JavascriptInterface
            fun establish(identity: String, generation: String) {
                BadgeNotifier.establish(this@MainActivity,
                    identity.takeIf { it.isNotBlank() && it.length <= 160 },
                    generation.takeIf { it.isNotBlank() && it.length <= 160 })
            }
            @JavascriptInterface
            fun apply(count: Int, generatedAt: Long, identity: String, generation: String) {
                BadgeNotifier.applyCount(this@MainActivity, count, generatedAt,
                    identity.takeIf { it.isNotBlank() && it.length <= 160 },
                    generation.takeIf { it.isNotBlank() && it.length <= 160 })
            }
            @JavascriptInterface
            fun clear(identity: String, generation: String) {
                // 清除帶世代：只清該世代，新登入世代已建立時舊清除不套用
                if (generation.isBlank()) BadgeNotifier.clearVerified(this@MainActivity, null, null)
                else BadgeNotifier.clearFor(this@MainActivity,
                    identity.takeIf { it.isNotBlank() && it.length <= 160 },
                    generation.takeIf { it.isNotBlank() && it.length <= 160 })
            }
        }, "HubNativeBadge")
        web.loadUrl(targetFor(intent))
        BadgeNotifier.requestPermissionIfNeeded(this)
    }
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        web.loadUrl(targetFor(intent))
    }
    private fun targetFor(intent: Intent?): String =
        if (intent?.getBooleanExtra(EXTRA_OPEN_ALERTS, false) == true) ALERTS_URL else HUB_URL
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() { if (web.canGoBack()) web.goBack() else super.onBackPressed() }
    companion object {
        const val HUB_URL = "https://eclawbot.com/AiHankApps/hub/"
        const val ALERTS_URL = "https://eclawbot.com/AiHankApps/hub/#alerts"
        const val EXTRA_OPEN_ALERTS = "open_alerts"
    }
}
