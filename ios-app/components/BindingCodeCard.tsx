import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Card, Text, Button, useTheme } from 'react-native-paper';
import { useTranslation } from 'react-i18next';
import * as Clipboard from 'expo-clipboard';
import { accentText } from '../constants/colors';

interface BindingCodeCardProps {
  code: string;
  entityIndex: number;
  onDismiss: () => void;
}

export default function BindingCodeCard({
  code,
  entityIndex,
  onDismiss,
}: BindingCodeCardProps) {
  const { t } = useTranslation();
  const theme = useTheme();
  const [copied, setCopied] = React.useState(false);

  const handleCopy = async () => {
    await Clipboard.setStringAsync(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // Format: "ABC123" → "ABC 123"
  const formattedCode = code.length === 6
    ? `${code.slice(0, 3)} ${code.slice(3)}`
    : code;

  return (
    <Card style={[styles.card, { backgroundColor: theme.colors.primaryContainer }]}>
      <Card.Content>
        <Text variant="titleSmall" style={{ color: theme.colors.onPrimaryContainer }}>
          {t('entity.binding_code_for', { index: entityIndex + 1 })}
        </Text>

        <Text
          variant="displaySmall"
          style={[styles.code, { color: theme.colors.primary, letterSpacing: 8 }]}
        >
          {formattedCode}
        </Text>

        <Text
          variant="bodySmall"
          style={{ color: theme.colors.onPrimaryContainer, marginTop: 4 }}
        >
          {t('home.binding_code_desc', { index: entityIndex + 1 })}
        </Text>

        <View style={styles.warningBanner}>
          <Text style={styles.warningIcon}>⚠️</Text>
          <Text variant="bodySmall" style={[styles.warningText, { color: accentText(theme.dark).amber }]}>
            {t('home.channel_bind_warning')}
          </Text>
        </View>

        <View style={styles.buttons}>
          <Button
            mode="contained"
            onPress={handleCopy}
            icon={copied ? 'check' : 'content-copy'}
            compact
          >
            {copied ? t('home.code_copied') : t('common.copy')}
          </Button>
          <Button mode="outlined" onPress={onDismiss} compact>
            {t('common.close')}
          </Button>
        </View>
      </Card.Content>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: 16,
    marginVertical: 8,
    borderRadius: 16,
  },
  code: {
    textAlign: 'center',
    marginVertical: 16,
    fontWeight: 'bold',
  },
  warningBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: 'rgba(255, 193, 7, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(255, 193, 7, 0.4)',
    borderRadius: 8,
    padding: 10,
    marginTop: 12,
    gap: 8,
  },
  warningIcon: {
    fontSize: 16,
  },
  warningText: {
    flex: 1,
    lineHeight: 18,
  },
  buttons: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 12,
  },
});
