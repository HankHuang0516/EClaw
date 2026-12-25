package com.hank.clawlive.ui

import android.app.Application
import android.content.Context
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.hank.clawlive.data.local.DeviceManager
import com.hank.clawlive.R
import com.hank.clawlive.data.remote.AiChatPollResponse
import com.hank.clawlive.data.remote.NetworkModule
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import retrofit2.HttpException
import timber.log.Timber
import java.util.UUID

// ── Data Classes ─────────────────────────

data class AiChatUiState(
    val messages: List<AiMessage> = emptyList(),
    val isLoading: Boolean = false,
    val typingText: String? = null
)

data class AiMessage(
    val role: String,       // "user", "assistant", "action"
    val content: String,
    val images: List<AiImageData>? = null
)

data class AiImageData(val data: String, val mimeType: String)

// ── ViewModel ────────────────────────────

class AiChatViewModel(application: Application) : AndroidViewModel(application) {

    private val context: Context get() = getApplication()
    private val api = NetworkModule.api
    private val deviceManager = DeviceManager.getInstance(application)
    private val prefs = application.getSharedPreferences("ai_chat", Context.MODE_PRIVATE)

    private val _uiState = MutableStateFlow(AiChatUiState())
    val uiState: StateFlow<AiChatUiState> = _uiState.asStateFlow()

    private var statusJob: Job? = null
    private var pollingJob: Job? = null
    private var waitingJob: Job? = null

    var pageName: String = ""

    companion object {
        private const val MAX_BUSY_RETRY = 3
        private const val MAX_POLL_ATTEMPTS = 50  // 50 * 3s = 150s
        private const val POLL_INTERVAL_MS = 3000L
        private const val MAX_HISTORY = 20
        private const val WAITING_INTERVAL_MS = 20000L
    }

    init {
        loadHistory()
        resumePendingIfNeeded()
    }

    // ── Public API ───────────────────────

    fun sendMessage(text: String, images: List<AiImageData>?) {
        if (text.isBlank() && images.isNullOrEmpty()) return
        if (_uiState.value.isLoading) return

        val userMsg = AiMessage("user", text.ifBlank { "(image)" }, images)
        _uiState.update {
            it.copy(
                messages = it.messages + userMsg,
                isLoading = true,
                typingText = if (images != null) context.getString(R.string.ai_chat_uploading) else "..."
            )
        }
        saveHistory()

        val body = buildRequestBody(text, images)

        viewModelScope.launch {
            submitAndPoll(body, 0)
        }
    }

    fun clearHistory() {
        _uiState.update { AiChatUiState() }
        saveHistory()
        savePendingRequestId(null)
    }

    /** Called when the chat is opened. */
    fun ensureActiveState() {
        showWaitingAnswers()
        if (!_uiState.value.isLoading) return
        val pollingActive = pollingJob?.isActive == true
        val statusActive = statusJob?.isActive == true
        if (!pollingActive && !statusActive) {
            val pendingId = loadPendingRequestId()
            if (pendingId != null) {
                resumePendingIfNeeded()
            } else {
                _uiState.update { it.copy(isLoading = false, typingText = null) }
            }
        }
    }

    /** Puts answers that came after the chat had stopped waiting into the chat, and looks again while more are on the way. */
    private fun showWaitingAnswers() {
        waitingJob?.cancel()
        waitingJob = viewModelScope.launch {
            try {
                while (true) {
                    if (!_uiState.value.isLoading) {
                        val waiting = api.aiChatWaiting(deviceManager.deviceId, deviceManager.deviceSecret)
                        if (waiting.answers.isNotEmpty()) {
                            _uiState.update { state ->
                                state.copy(messages = state.messages + waiting.answers.map { AiMessage("assistant", it.text) })
                            }
                            saveHistory()
                            api.aiChatWaitingSeen(
                                mapOf(
                                    "deviceId" to deviceManager.deviceId,
                                    "deviceSecret" to deviceManager.deviceSecret,
                                    "seen" to waiting.answers.map { it.id }
                                )
                            )
                        }
                        if (!waiting.pending) break
                    }
                    delay(WAITING_INTERVAL_MS)
                }
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                Timber.w(e, "Waiting AI answers")
            }
        }
    }

    // ── Submit + Poll ────────────────────

    private suspend fun submitAndPoll(body: MutableMap<String, Any>, busyAttempt: Int) {
        try {
            // SUBMIT
            val submitResponse = try {
                api.aiChatSubmit(body)
            } catch (e: Exception) {
                finishWithError(resolveHttpError(e))
                return
            }

            if (!submitResponse.success) {
                finishWithError(submitResponse.message ?: submitResponse.error ?: context.getString(R.string.chat_failed_to_send))
                return
            }

            val requestId = submitResponse.requestId ?: run {
                finishWithError(context.getString(R.string.chat_failed_to_send_v2))
                return
            }
            savePendingRequestId(requestId)

            // PROGRESSIVE TYPING
            statusJob?.cancel()
            statusJob = viewModelScope.launch {
                delay(5000)
                _uiState.update { it.copy(typingText = context.getString(R.string.chat_ai_analyzing)) }
                delay(10000)
                _uiState.update { it.copy(typingText = context.getString(R.string.ai_chat_thinking)) }
            }

            // POLL
            var pollResult: AiChatPollResponse? = null
            pollingJob?.cancel()
            pollingJob = viewModelScope.launch {
                for (attempt in 1..MAX_POLL_ATTEMPTS) {
                    delay(POLL_INTERVAL_MS)
                    try {
                        val poll = api.aiChatPoll(
                            requestId,
                            deviceManager.deviceId,
                            deviceManager.deviceSecret
                        )
                        // Update typing text from server progress
                        val progressText = progressToText(poll.progress)
                        if (progressText != null) {
                            statusJob?.cancel()
                            _uiState.update { it.copy(typingText = progressText) }
                        }
                        when (poll.status) {
                            "completed", "failed", "expired" -> {
                                pollResult = poll
                                break
                            }
                        }
                    } catch (e: Exception) {
                        if (e is kotlinx.coroutines.CancellationException) throw e
                        // Transient network error — keep polling
                    }
                }
            }
            pollingJob?.join()
            statusJob?.cancel()

            // HANDLE RESULT
            val poll = pollResult
            when {
                poll == null -> {
                    savePendingRequestId(null)
                    finishWithAssistant(context.getString(R.string.ai_chat_busy_exhausted))
                }
                poll.status == "completed" && poll.busy -> {
                    if (busyAttempt < MAX_BUSY_RETRY) {
                        val waitSec = poll.retry_after ?: 15
                        for (sec in waitSec downTo 1) {
                            _uiState.update {
                                it.copy(typingText = context.getString(R.string.ai_chat_busy_retry, sec, busyAttempt + 1, MAX_BUSY_RETRY))
                            }
                            delay(1000)
                        }
                        _uiState.update { it.copy(typingText = "...") }
                        body["requestId"] = UUID.randomUUID().toString()
                        return submitAndPoll(body, busyAttempt + 1)
                    } else {
                        savePendingRequestId(null)
                        finishWithAssistant(context.getString(R.string.ai_chat_busy_exhausted))
                    }
                }
                poll.status == "completed" && poll.response != null -> {
                    savePendingRequestId(null)
                    val text = poll.response!!.trim()
                    val displayText = if (text.startsWith("{") && text.contains("\"type\"")) {
                        context.getString(R.string.ai_chat_fallback_error)
                    } else text
                    finishWithAssistant(displayText)
                    if (displayText.contains("Feedback #") && displayText.contains("recorded")) {
                        _uiState.update {
                            it.copy(messages = it.messages + AiMessage("action", context.getString(R.string.ai_chat_view_feedback)))
                        }
                    }
                }
                poll.status == "failed" -> {
                    savePendingRequestId(null)
                    finishWithAssistant(poll.error ?: context.getString(R.string.ai_chat_busy_exhausted))
                }
                poll.status == "expired" -> {
                    savePendingRequestId(null)
                    finishWithAssistant(poll.error ?: context.getString(R.string.ai_chat_busy_exhausted))
                }
                else -> {
                    savePendingRequestId(null)
                    finishWithAssistant(context.getString(R.string.ai_chat_busy_exhausted))
                }
            }
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            savePendingRequestId(null)
            statusJob?.cancel()
            finishWithError(resolveHttpError(e))
        }
    }

    // ── Result Helpers ───────────────────

    private fun finishWithAssistant(text: String) {
        _uiState.update {
            it.copy(
                messages = it.messages + AiMessage("assistant", text),
                isLoading = false,
                typingText = null
            )
        }
        saveHistory()
    }

    private fun finishWithError(text: String) {
        _uiState.update {
            it.copy(
                messages = it.messages + AiMessage("assistant", text),
                isLoading = false,
                typingText = null
            )
        }
        saveHistory()
    }

    // ── Request Body Builder ─────────────

    private fun buildRequestBody(text: String, images: List<AiImageData>?): MutableMap<String, Any> {
        val msgs = _uiState.value.messages
        val historyForApi = msgs
            .filter { it.role == "user" || it.role == "assistant" }
            .dropLast(1)  // exclude the just-added user message
            .takeLast(MAX_HISTORY)
            .map { mapOf("role" to it.role, "content" to it.content) }

        // Auto-inject device context on first message so AI customer service knows who the user is
        var messageForApi = text.ifBlank { "(user attached image(s) — please analyze them)" }
        if (historyForApi.isEmpty()) {
            val ctxLines = mutableListOf<String>()
            ctxLines.add("Device ID: ${deviceManager.deviceId}")
            ctxLines.add("Device Secret: ${deviceManager.deviceSecret}")
            messageForApi = "[Auto-injected device context]\n${ctxLines.joinToString("\n")}\n\n$messageForApi"
        }

        val body = mutableMapOf<String, Any>(
            "requestId" to UUID.randomUUID().toString(),
            "deviceId" to deviceManager.deviceId,
            "deviceSecret" to deviceManager.deviceSecret,
            "message" to messageForApi,
            "history" to historyForApi,
            "page" to "android_app",
            "language" to context.resources.configuration.locales[0].toLanguageTag()
        )
        if (!images.isNullOrEmpty()) {
            body["images"] = images.map { mapOf("data" to it.data, "mimeType" to it.mimeType) }
        }
        return body
    }

    // ── Pending Request Persistence ──────

    private fun savePendingRequestId(requestId: String?) {
        try {
            prefs.edit().putString("pending_request_id", requestId).apply()
        } catch (_: Exception) {}
    }

    private fun loadPendingRequestId(): String? =
        try { prefs.getString("pending_request_id", null) } catch (_: Exception) { null }

    private fun resumePendingIfNeeded() {
        val requestId = loadPendingRequestId() ?: return
        if (_uiState.value.isLoading) return

        _uiState.update { it.copy(isLoading = true, typingText = context.getString(R.string.ai_chat_thinking)) }

        viewModelScope.launch {
            var pollResult: AiChatPollResponse? = null
            try {
                for (attempt in 1..MAX_POLL_ATTEMPTS) {
                    delay(POLL_INTERVAL_MS)
                    try {
                        val poll = api.aiChatPoll(requestId, deviceManager.deviceId, deviceManager.deviceSecret)
                        when (poll.status) {
                            "completed", "failed", "expired" -> { pollResult = poll; break }
                        }
                    } catch (e: Exception) {
                        if (e is kotlinx.coroutines.CancellationException) throw e
                    }
                }

                when {
                    pollResult == null ->
                        finishWithAssistant(context.getString(R.string.ai_chat_busy_exhausted))
                    pollResult!!.status == "completed" && pollResult!!.response != null -> {
                        val text = pollResult!!.response!!.trim()
                        val displayText = if (text.startsWith("{") && text.contains("\"type\"")) {
                            context.getString(R.string.ai_chat_fallback_error)
                        } else text
                        finishWithAssistant(displayText)
                        if (displayText.contains("Feedback #") && displayText.contains("recorded")) {
                            _uiState.update {
                                it.copy(messages = it.messages + AiMessage("action", context.getString(R.string.ai_chat_view_feedback)))
                            }
                        }
                    }
                    pollResult!!.status == "failed" ->
                        finishWithAssistant(pollResult!!.error ?: context.getString(R.string.ai_chat_busy_exhausted))
                    pollResult!!.status == "expired" ->
                        finishWithAssistant(pollResult!!.error ?: context.getString(R.string.ai_chat_busy_exhausted))
                    else ->
                        finishWithAssistant(context.getString(R.string.ai_chat_busy_exhausted))
                }
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                finishWithError(resolveHttpError(e))
            } finally {
                savePendingRequestId(null)
            }
        }
    }

    // ── Progress Text ─────────────────────

    private fun progressToText(progress: Map<String, Any?>?): String? {
        if (progress == null) return null
        val turn = (progress["turn"] as? Number)?.toInt() ?: 0
        val suffix = if (turn > 0) " (Step $turn/15)" else ""
        return when (progress["event"]) {
            "tool_use" -> {
                val tool = progress["tool"] as? String ?: context.getString(R.string.ai_chat_tool_status_default)
                val label = when (tool) {
                    "Read" -> context.getString(R.string.ai_chat_tool_status_read)
                    "Grep" -> context.getString(R.string.ai_chat_tool_status_grep)
                    "Glob" -> context.getString(R.string.ai_chat_tool_status_glob)
                    "Bash" -> context.getString(R.string.ai_chat_tool_status_bash)
                    "Edit" -> context.getString(R.string.ai_chat_tool_status_edit)
                    "Write" -> context.getString(R.string.ai_chat_tool_status_write)
                    else -> tool
                }
                "$label…$suffix"
            }
            "thinking" -> context.getString(R.string.ai_chat_status_analyzing) + "…$suffix"
            "tool_result" -> context.getString(R.string.ai_chat_status_processing_result) + "…$suffix"
            else -> null
        }
    }

    // ── Error Handling ───────────────────

    private fun resolveHttpError(e: Exception): String {
        if (e !is HttpException) {
            return when (e) {
                is java.net.SocketTimeoutException -> context.getString(R.string.ai_chat_connection_error)
                is java.net.UnknownHostException -> context.getString(R.string.ai_chat_no_internet)
                is java.io.IOException -> context.getString(R.string.ai_chat_connection_error)
                else -> context.getString(R.string.chat_network_error)
            }
        }
        val errorBody = try { e.response()?.errorBody()?.string() } catch (_: Exception) { null }
        val json = try { JSONObject(errorBody ?: "{}") } catch (_: Exception) { JSONObject() }

        // The server says it in the person's language, and how long to wait when that is the reason.
        val said = json.optString("message", "")
        return when (e.code()) {
            413 -> context.getString(R.string.chat_images_too_large)
            401 -> said.ifEmpty { context.getString(R.string.ai_chat_device_not_registered) }
            429, 503 -> said.ifEmpty { context.getString(R.string.ai_chat_busy_exhausted) }
            else -> said.ifEmpty { context.getString(R.string.ai_chat_connection_error) }
        }
    }

    // ── History Persistence ──────────────

    private fun loadHistory() {
        try {
            val json = prefs.getString("history", null) ?: return
            val arr = JSONArray(json)
            val loaded = mutableListOf<AiMessage>()
            for (i in 0 until arr.length()) {
                val obj = arr.getJSONObject(i)
                val images = if (obj.has("images")) {
                    val imgArr = obj.getJSONArray("images")
                    (0 until imgArr.length()).map { j ->
                        val imgObj = imgArr.getJSONObject(j)
                        AiImageData(imgObj.getString("data"), imgObj.getString("mimeType"))
                    }
                } else null
                loaded.add(AiMessage(
                    role = obj.getString("role"),
                    content = obj.getString("content"),
                    images = images
                ))
            }
            _uiState.update { it.copy(messages = loaded) }
        } catch (e: Exception) {
            Timber.w(e, "Failed to load AI chat history")
        }
    }

    private fun saveHistory() {
        try {
            val arr = JSONArray()
            for (msg in _uiState.value.messages
                .filter { it.role != "typing" }
                .takeLast(MAX_HISTORY)) {
                arr.put(JSONObject().apply {
                    put("role", msg.role)
                    put("content", msg.content)
                    if (msg.images != null) {
                        val imgArr = JSONArray()
                        for (img in msg.images) {
                            imgArr.put(JSONObject().apply {
                                put("data", img.data)
                                put("mimeType", img.mimeType)
                            })
                        }
                        put("images", imgArr)
                    }
                })
            }
            prefs.edit().putString("history", arr.toString()).apply()
        } catch (e: Exception) {
            Timber.w(e, "Failed to save AI chat history")
        }
    }

    override fun onCleared() {
        super.onCleared()
        pollingJob?.cancel()
        statusJob?.cancel()
        waitingJob?.cancel()
    }
}
