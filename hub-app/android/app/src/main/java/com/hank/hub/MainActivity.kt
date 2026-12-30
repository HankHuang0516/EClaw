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
 *  登入走正式頁；記住裝置憑證由伺服器 HttpOnly cookie 保存（WebView cookie jar），
 *  不把通行碼/密碼寫進 App、URL 或儲存。非核准 origin 開系統瀏覽器、不傳 cookie。 */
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
                if (u.scheme == "https" && u.host == "eclawbot.com") return false
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(u.toString())))
                return true
            }
        }
        val target = intent?.getStringExtra("hub_url") ?: HUB_URL
        web.loadUrl(target)
        BadgeNotifier.requestPermissionIfNeeded(this)
    }
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.getStringExtra("hub_url")?.let { web.loadUrl(it) }
    }
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() { if (web.canGoBack()) web.goBack() else super.onBackPressed() }
    companion object { const val HUB_URL = "https://eclawbot.com/AiHankApps/hub/" }
}
