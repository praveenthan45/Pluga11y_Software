'use strict';
// Context-aware configuration for the EPUB Reader Accessibility.
// Exposes only the shortlisted 46 settings in EPUB contexts and
// scopes every visual/typography/reading setting strictly to #reader-content.
window.AccessEaseConfig = {
  ...(window.AccessEaseConfig || {}),
  context: window.Pluga11yReader?.getContext() || 'epub',
  contentRootSelector: '#reader-content',
  preserveEpubAltText: true,
  onNavigate(direction) {
    return Boolean(window.Pluga11yReader?.step?.(direction));
  },
  shouldReloadOnReset() {
    return false;
  },
  onEpubSettingsReset() {
    window.Pluga11yReader?.resetAppearance?.();
  },
  assist: {
    ...(window.AccessEaseConfig?.assist || {}),
    contentRoot: '#reader-content',
    visualTarget: 'contentRoot',
    visualAffectsToolbar: false,
  },
};
