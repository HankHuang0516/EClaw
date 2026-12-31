package com.hank.hub

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient

/** 中樞 Android 原生外殼（看板卡 1420）：載同一正式 HTTPS 中樞，不上架/不上傳/不送審。
 *  對外開放的 Activity 不收別的 App 傳來的網址（不讀 hub_url），只收固定警示頁旗標；
 *  其餘一律載中樞首頁。登入走正式頁；記住裝置憑證由伺服器 HttpOnly cookie 保存。 */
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
        }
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
