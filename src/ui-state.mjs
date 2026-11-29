export const clampVolume = (value, fallback = 100) => Number.isFinite(value) ? Math.round(Math.min(200, Math.max(0, value))) : fallback;
export const friendVolume = (settings, id) => clampVolume(settings.friendVolumes?.[id]);
export const microphoneGain = settings => clampVolume(settings.micVolume) / 100;
export function playbackGain(settings, id) { return Math.min(100, Math.max(0, settings.volume)) / 100 * friendVolume(settings, id) / 100; }
export function voiceActivity(level, previous = {}, now = performance.now()) {
  const value = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
  const lastVoice = value > 0.015 ? now : (previous.lastVoice ?? -Infinity);
  const lastLoud = value > 0.28 ? now : (previous.lastLoud ?? -Infinity);
  return { level: value, speaking: now - lastVoice < 350, loud: now - lastLoud < 450, lastVoice, lastLoud };
}
export function resolvedTheme(theme, darkPreferred) { return theme === 'dark' || (theme === 'system' && darkPreferred) ? 'dark' : 'light'; }
