const staticConfig = require('./app.json').expo;

module.exports = () => {
  const plugins = [...staticConfig.plugins];
  const iosUrlScheme = process.env.EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME;

  if (iosUrlScheme) {
    plugins.push([
      '@react-native-google-signin/google-signin',
      { iosUrlScheme },
    ]);
  }

  // eas.json sets API_BASE_URL per build profile; all profiles currently use production.
  const apiBaseUrl = process.env.API_BASE_URL;
  const extra = apiBaseUrl ? { ...staticConfig.extra, apiBaseUrl } : staticConfig.extra;

  return { ...staticConfig, owner: 'nanobot112s-team', extra, plugins };
};
