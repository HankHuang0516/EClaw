/**
 * Centralized color constants for the EClaw iOS app.
 * Matches Android colors.xml and Web CSS variables.
 */

// Entity character avatar colors (synced across Web/Android/iOS)
export const CHARACTER_COLORS: Record<string, string> = {
  LOBSTER: '#FF6B6B',
  PIG: '#FFB6C1',
};

// Status indicator colors
export const STATUS_COLORS = {
  online: '#4CAF50',
  offline: '#9E9E9E',
  success: '#4CAF50',
  warning: '#FFD23F',
  danger: '#F44336',
  info: '#6C63FF',
};

// Subscription tier colors
export const TIER_COLORS = {
  free: '#4CAF50',
  paid: '#FFD700',
};

/**
 * Coloured text (status, badges, level, warnings) per colour scheme.
 *
 * The app follows the system light/dark setting, so one fixed hex cannot be
 * readable on both. Each value is at least 4.5:1 on the surfaces it is used on;
 * backend/tests/jest/ios-xp-and-text-contrast.test.js checks that and rejects
 * new hardcoded text colours.
 */
export const ACCENT_TEXT = {
  light: { green: '#1B5E20', amber: '#6B4500', red: '#8C1D18', grey: '#49454F', blue: '#1E40AF', cyan: '#155E75' },
  dark: { green: '#B7E1B9', amber: '#FFE082', red: '#F9DEDC', grey: '#E6E0E9', blue: '#BFDBFE', cyan: '#A5F3FC' },
};

export const accentText = (dark: boolean) => (dark ? ACCENT_TEXT.dark : ACCENT_TEXT.light);
