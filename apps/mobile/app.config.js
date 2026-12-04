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

  return { ...staticConfig, plugins };
};
