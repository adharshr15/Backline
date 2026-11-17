// Learn more: https://docs.expo.dev/guides/customizing-metro
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// Native-only packages with no web implementation get a stand-in in web
// bundles (see shims/). Native bundles resolve the real packages as before.
const WEB_SHIMS = {
  'react-native-maps': 'shims/react-native-maps.web.tsx',
  'expo-secure-store': 'shims/expo-secure-store.web.ts',
};

const defaultResolve = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (platform === 'web' && WEB_SHIMS[moduleName]) {
    return { type: 'sourceFile', filePath: path.resolve(__dirname, WEB_SHIMS[moduleName]) };
  }
  return (defaultResolve ?? context.resolveRequest)(context, moduleName, platform);
};

module.exports = config;
