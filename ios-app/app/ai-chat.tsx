import React, { useState, useRef, useEffect } from 'react';
import {
  View,
  FlatList,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  Image,
  TouchableOpacity,
  Alert,
  Linking,
  AppState,
} from 'react-native';
import {
  Text,
  TextInput,
  IconButton,
  ActivityIndicator,
  useTheme,
  Snackbar,
  Button,
} from 'react-native-paper';
import { useTranslation } from 'react-i18next';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import * as SecureStore from 'expo-secure-store';
import { aiSupportApi } from '../services/api';
import {
  buildSubmitPayload, newRequestId, parseAnswerSegments, pollUntilDone,
} from '../services/aiChatFlow';

const PENDING_KEY = 'ai_chat_pending_request';
import { useAuthStore } from '../store/authStore';

interface AiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  images?: string[];
  timestamp: number;
}

export default function AiChatScreen() {
  const { t } = useTranslation();
  const theme = useTheme();
  const navigation = useNavigation();
  const flatListRef = useRef<FlatList>(null);
  const { deviceId, deviceSecret } = useAuthStore();

  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [attachedImages, setAttachedImages] = useState<string[]>([]);
  const [isThinking, setIsThinking] = useState(false);
  const [progressText, setProgressText] = useState('');
  const [snack, setSnack] = useState('');
  const cancelledRef = useRef(false);
  const pendingRef = useRef<string | null>(null);

  React.useLayoutEffect(() => {
    navigation.setOptions({
      title: t('ai_chat.title'),
      headerShown: true,
      headerRight: () => (
        <Button
          onPress={handleClearHistory}
          compact
          textColor={theme.colors.error}
        >
          {t('ai_chat.clear_history')}
        </Button>
      ),
    });
  }, [navigation, t]);

  useEffect(() => {
    cancelledRef.current = false;
    const resume = async () => {
      const saved = await SecureStore.getItemAsync(PENDING_KEY).catch(() => null);
      if (saved && pendingRef.current !== saved) {
        pendingRef.current = saved;
        setIsThinking(true);
        await poll(saved, async () => undefined);
      }
    };
    void resume();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void resume();
    });
    return () => { cancelledRef.current = true; sub.remove(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleAttachImage = async () => {
    if (attachedImages.length >= 3) {
      setSnack(t('ai_chat.max_images'));
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      quality: 0.5,
      base64: true,
    });
    if (!result.canceled && result.assets[0].base64) {
      setAttachedImages((prev) => [...prev, `data:image/jpeg;base64,${result.assets[0].base64}`]);
    }
  };

  const handleClearHistory = () => {
    Alert.alert(t('ai_chat.clear_history'), t('ai_chat.clear_confirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.confirm'),
        style: 'destructive',
        onPress: () => setMessages([]),
      },
    ]);
  };

  const handleSend = async () => {
    const text = inputText.trim();
    if (!text || isThinking) return;

    const userMsg: AiMessage = {
      id: Date.now().toString(),
      role: 'user',
      content: text,
      images: attachedImages.length > 0 ? [...attachedImages] : undefined,
      timestamp: Date.now(),
    };

    setMessages((prev) => [...prev, userMsg]);
    setInputText('');
    setAttachedImages([]);
    setIsThinking(true);

    // Build history for API
    const history = messages.map((m) => ({ role: m.role, content: m.content }));

    // Auto-inject device context on first message so AI customer service knows who the user is.
    // NEVER include deviceSecret here — the message body is forwarded to Anthropic and stored in
    // logs/telemetry, so leaking the secret would let anyone replaying the transcript impersonate
    // the device. The backend already authenticates the caller via Bearer header / cookie and can
    // look up deviceSecret server-side from the deviceId if it needs to call bot APIs on the
    // user's behalf.
    let messageForApi = text;
    if (history.length === 0 && deviceId) {
      messageForApi = `[Auto-injected device context]\nDevice ID: ${deviceId}\n\n${text}`;
    }

    await ask(messageForApi, history, userMsg.images ?? []);
  };

  const finishWith = (content: string) => {
    setMessages((prev) => [...prev, {
      id: (Date.now() + 1).toString(), role: 'assistant', content, timestamp: Date.now(),
    }]);
  };

  const poll = async (requestId: string, retry: () => Promise<void>) => {
    const result = await pollUntilDone(requestId, {
      poll: async (id) => (await aiSupportApi.pollResult(id)).data,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      now: () => Date.now(),
      isCancelled: () => cancelledRef.current,
      onProgress: setProgressText,
    });
    if (result.kind === 'cancelled') return;
    pendingRef.current = null;
    await SecureStore.deleteItemAsync(PENDING_KEY).catch(() => undefined);
    setIsThinking(false);
    setProgressText('');
    if (result.kind === 'completed') finishWith(result.response || t('ai_chat.failed'));
    else if (result.kind === 'busy') { await new Promise((r) => setTimeout(r, 3000)); await retry(); }
    else if (result.kind === 'timeout') finishWith(t('ai_chat.timeout'));
    else finishWith(t('ai_chat.failed'));
    setTimeout(() => flatListRef.current?.scrollToEnd({ animated: true }), 100);
  };

  const ask = async (
    messageForApi: string,
    history: { role: string; content: string }[],
    imageUris: string[],
  ) => {
    setIsThinking(true);
    const requestId = newRequestId();
    try {
      await aiSupportApi.submitAsync(buildSubmitPayload(requestId, messageForApi, history, imageUris));
    } catch (e: any) {
      setIsThinking(false);
      if (e?.status === 429) {
        const secs = Math.max(1, Math.ceil((e.retryAfterMs ?? 30000) / 1000));
        setSnack(t('ai_chat.rate_limited', { seconds: secs }));
      } else {
        setSnack(t('errors.server'));
      }
      return;
    }
    pendingRef.current = requestId;
    await SecureStore.setItemAsync(PENDING_KEY, requestId).catch(() => undefined);
    await poll(requestId, () => ask(messageForApi, history, imageUris));
  };

  const renderItem = ({ item }: { item: AiMessage }) => {
    const isUser = item.role === 'user';
    return (
      <View style={[styles.bubbleRow, isUser ? styles.rowRight : styles.rowLeft]}>
        <View
          style={[
            styles.bubble,
            isUser
              ? { backgroundColor: theme.colors.primary }
              : { backgroundColor: theme.colors.surfaceVariant },
          ]}
        >
          {item.images?.map((img, idx) => (
            <Image key={idx} source={{ uri: img }} style={styles.attachedImage} />
          ))}
          <Text style={{ color: isUser ? 'white' : theme.colors.onSurface }}>
            {isUser ? item.content : parseAnswerSegments(item.content).map((seg, i) => (
              seg.kind === 'link' ? (
                <Text key={i} style={{ textDecorationLine: 'underline' }}
                  onPress={() => Linking.openURL(seg.url)}>{seg.text}</Text>
              ) : seg.kind === 'bold' ? (
                <Text key={i} style={{ fontWeight: 'bold' }}>{seg.text}</Text>
              ) : (
                <Text key={i}>{seg.text}</Text>
              )
            ))}
          </Text>
        </View>
      </View>
    );
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.colors.background }} edges={['bottom']}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={100}
      >
        <FlatList
          ref={flatListRef}
          data={messages}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          contentContainerStyle={styles.messageList}
          ListEmptyComponent={
            <View style={styles.empty}>
              <Text variant="headlineSmall">🤖</Text>
              <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                {t('ai_chat.placeholder')}
              </Text>
            </View>
          }
          ListFooterComponent={
            isThinking ? (
              <View style={styles.thinking}>
                <ActivityIndicator size="small" />
                <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, marginLeft: 8 }}>
                  {progressText || t('ai_chat.thinking')}
                </Text>
              </View>
            ) : null
          }
        />

        {/* Attached images preview */}
        {attachedImages.length > 0 && (
          <View style={styles.imagePreviewRow}>
            {attachedImages.map((img, idx) => (
              <TouchableOpacity
                key={idx}
                onPress={() => setAttachedImages((prev) => prev.filter((_, i) => i !== idx))}
              >
                <Image source={{ uri: img }} style={styles.imageThumb} />
              </TouchableOpacity>
            ))}
          </View>
        )}

        {/* Input bar */}
        <View style={[styles.inputBar, { backgroundColor: theme.colors.surface }]}>
          <IconButton
            icon="image"
            onPress={handleAttachImage}
            size={22}
            disabled={attachedImages.length >= 3}
          />
          <TextInput
            mode="outlined"
            placeholder={t('ai_chat.placeholder')}
            value={inputText}
            onChangeText={setInputText}
            style={styles.input}
            dense
            multiline
            maxLength={4000}
          />
          <IconButton
            icon="send"
            onPress={handleSend}
            disabled={!inputText.trim() || isThinking}
            iconColor={theme.colors.primary}
            size={24}
          />
        </View>
      </KeyboardAvoidingView>

      <Snackbar visible={!!snack} onDismiss={() => setSnack('')} duration={2000}>
        {snack}
      </Snackbar>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  messageList: { padding: 12, paddingBottom: 8, flexGrow: 1 },
  bubbleRow: { marginVertical: 4, maxWidth: '80%' },
  rowLeft: { alignSelf: 'flex-start' },
  rowRight: { alignSelf: 'flex-end' },
  bubble: { borderRadius: 18, paddingHorizontal: 14, paddingVertical: 10, gap: 6 },
  attachedImage: { width: 120, height: 90, borderRadius: 8 },
  thinking: { flexDirection: 'row', alignItems: 'center', padding: 12, alignSelf: 'flex-start' },
  empty: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 8, padding: 32 },
  imagePreviewRow: { flexDirection: 'row', gap: 8, padding: 8, paddingHorizontal: 16 },
  imageThumb: { width: 56, height: 56, borderRadius: 8 },
  inputBar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: 4,
    paddingVertical: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(0,0,0,0.1)',
  },
  input: { flex: 1, maxHeight: 120 },
});
