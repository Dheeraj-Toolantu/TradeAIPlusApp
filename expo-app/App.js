/* global __DEV__ */
import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, BackHandler, Linking, Pressable, StyleSheet, Text, View } from 'react-native'
import { StatusBar } from 'expo-status-bar'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { WebView } from 'react-native-webview'

// The TradeAI+ PDL-BF app for Expo (Expo Go, or an EAS build). It shows the mobile web app (client/, built by
// `npm run build` and hosted on EAS Hosting with `eas deploy`) in a WebView. Changes to client/ reach it when the
// web build is redeployed; this project only needs republishing when expo-app/ itself changes.
// The app asks for the trading server's address the first time it opens (or it is baked in with VITE_API_URL).
const APP_URL = 'https://tradeai-pdlbf.expo.app/'
const APP_ORIGIN = new URL(APP_URL).origin
const BG = '#060a13'

export default function App() {
  const web = useRef(null)
  const [failed, setFailed] = useState(false)
  const [canGoBack, setCanGoBack] = useState(false)

  // Android back button: go back inside the app first.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (canGoBack) { web.current?.goBack(); return true }
      return false
    })
    return () => sub.remove()
  }, [canGoBack])

  // Links to other sites open outside the app.
  const onShouldStart = useCallback((request) => {
    if (request.url.startsWith(APP_ORIGIN) || request.url.startsWith('about:') || request.url.startsWith('blob:') || request.url.startsWith('data:')) return true
    if (request.isTopFrame === false) return true // Firebase sign-in helpers load in hidden frames
    Linking.openURL(request.url).catch(() => {})
    return false
  }, [])

  return (
    <SafeAreaProvider>
      <StatusBar style="light" backgroundColor={BG} />
      <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
        {failed ? (
          <View style={styles.center}>
            <Text style={styles.title}>No connection</Text>
            <Text style={styles.text}>Connect to the internet and try again.</Text>
            <Pressable style={styles.button} onPress={() => { setFailed(false); web.current?.reload() }}>
              <Text style={styles.buttonText}>Try again</Text>
            </Pressable>
          </View>
        ) : null}
        <WebView
          ref={web}
          source={{ uri: APP_URL }}
          style={[styles.web, failed && styles.hidden]}
          onShouldStartLoadWithRequest={onShouldStart}
          setSupportMultipleWindows={false}
          onNavigationStateChange={(state) => setCanGoBack(state.canGoBack)}
          onError={() => setFailed(true)}
          onHttpError={(event) => { if (event.nativeEvent.statusCode >= 500) setFailed(true) }}
          startInLoadingState
          renderLoading={() => <View style={styles.loading}><ActivityIndicator color="#fff" size="large" /></View>}
          originWhitelist={['https://*', 'wss://*', 'about:*', 'blob:*', 'data:*']}
          javaScriptEnabled
          domStorageEnabled
          allowsBackForwardNavigationGestures={false}
          allowsInlineMediaPlayback
          bounces={false}
          overScrollMode="never"
          pullToRefreshEnabled={false}
          textZoom={100}
          contentInsetAdjustmentBehavior="never"
          automaticallyAdjustContentInsets={false}
          webviewDebuggingEnabled={__DEV__}
        />
      </SafeAreaView>
    </SafeAreaProvider>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: BG },
  web: { flex: 1, backgroundColor: BG },
  hidden: { display: 'none' },
  loading: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', backgroundColor: BG },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, backgroundColor: BG },
  title: { fontSize: 20, fontWeight: '700', color: '#e6ecff', marginBottom: 8 },
  text: { fontSize: 15, color: '#94a3b8', textAlign: 'center', marginBottom: 20 },
  button: { backgroundColor: '#4f8bff', paddingHorizontal: 24, paddingVertical: 12, borderRadius: 10 },
  buttonText: { color: '#fff', fontWeight: '600', fontSize: 16 },
})
