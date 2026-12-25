package com.hank.clawlive.data.remote

import android.annotation.SuppressLint
import com.google.gson.GsonBuilder
import com.google.gson.JsonDeserializer
import com.google.gson.reflect.TypeToken
import com.hank.clawlive.BuildConfig
import com.hank.clawlive.data.model.AgentCardCapability
import com.hank.clawlive.data.model.CharacterState
import com.hank.clawlive.data.model.CharacterStateJsonAdapter
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.logging.HttpLoggingInterceptor
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.Locale
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

/**
 * Creates a trust-all OkHttpClient for debug builds.
 * This bypasses SSL cert validation, which is needed on emulators with outdated CA stores.
 * ONLY active when BuildConfig.DEBUG == true; release builds use the normal client.
 */
@SuppressLint("TrustAllX509TrustManager", "CustomX509TrustManager")
internal fun buildDebugOkHttpClient(
    connectTimeoutSec: Long = 15,
    readTimeoutSec: Long = 60,
    writeTimeoutSec: Long = 15
): OkHttpClient {
    val trustAll = object : X509TrustManager {
        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {}
        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {}
        override fun getAcceptedIssuers(): Array<X509Certificate> = arrayOf()
    }
    val sslContext = SSLContext.getInstance("TLS").apply {
        init(null, arrayOf(trustAll), SecureRandom())
    }
    return OkHttpClient.Builder()
        .sslSocketFactory(sslContext.socketFactory, trustAll)
        .hostnameVerifier { _, _ -> true }
        .connectTimeout(connectTimeoutSec, TimeUnit.SECONDS)
        .readTimeout(readTimeoutSec, TimeUnit.SECONDS)
        .writeTimeout(writeTimeoutSec, TimeUnit.SECONDS)
        .build()
}

object NetworkModule {

    private const val BASE_URL = "https://eclawbot.com/"

    init {
    }

    // Debug builds log requests with credential fields masked. Release builds log nothing.
    private val loggingInterceptor = HttpLoggingInterceptor { line ->
        HttpLoggingInterceptor.Logger.DEFAULT.log(HttpLogRedactor.redact(line))
    }.apply {
        HttpLogRedactor.HEADERS.forEach { redactHeader(it) }
        level = if (BuildConfig.DEBUG) HttpLoggingInterceptor.Level.BODY else HttpLoggingInterceptor.Level.NONE
    }

    private val telemetryInterceptor = TelemetryInterceptor()

    // Tells the server which language its own sentences should be in.
    private val languageInterceptor = Interceptor { chain ->
        val request = chain.request()
        chain.proceed(
            if (request.header("Accept-Language") != null) request
            else request.newBuilder().header("Accept-Language", Locale.getDefault().toLanguageTag()).build()
        )
    }

    val okHttpClient: OkHttpClient = if (BuildConfig.DEBUG) {
        // Emulator may have outdated CA store; trust-all in debug only
        buildDebugOkHttpClient(readTimeoutSec = 60).newBuilder()
            .addInterceptor(languageInterceptor)
            .addInterceptor(DeviceSecretRefresher)
            .addInterceptor(telemetryInterceptor)
            .addInterceptor(loggingInterceptor)
            .build()
    } else {
        OkHttpClient.Builder()
            .addInterceptor(languageInterceptor)
            .addInterceptor(DeviceSecretRefresher)
            .addInterceptor(telemetryInterceptor)
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .writeTimeout(15, TimeUnit.SECONDS)
            .build()
    }

    // Backend serialises agentCard.capabilities as either a string array
    // (entity identity.public form: ["chat","faq",...]) or an object array
    // (full agent-card form: [{id,name,description}, ...]). Tolerate both by
    // wrapping plain strings into AgentCardCapability(name=str, description="").
    private val agentCardCapabilityDeserializer =
        JsonDeserializer<AgentCardCapability> { element, _, ctx ->
            if (element.isJsonPrimitive) {
                AgentCardCapability(name = element.asString)
            } else {
                ctx.deserialize<AgentCardCapability>(element, AgentCardCapability::class.java)
            }
        }

    private val gson = GsonBuilder()
        .registerTypeAdapter(AgentCardCapability::class.java, agentCardCapabilityDeserializer)
        .registerTypeAdapter(CharacterState::class.java, CharacterStateJsonAdapter())
        .create()

    private val retrofit = Retrofit.Builder()
        .baseUrl(BASE_URL)
        .client(okHttpClient)
        .addConverterFactory(GsonConverterFactory.create(gson))
        .build()

    val api: ClawApiService = retrofit.create(ClawApiService::class.java)
}
