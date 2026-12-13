import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'com.theatreview.cinema3d',
  appName: 'Cine Ultimate 3D',
  webDir: 'dist',
  backgroundColor: '#07090F',
  android: {
    allowMixedContent: true,
    webContentsDebuggingEnabled: false,
  },
  server: {
    androidScheme: 'https',
  },
}

export default config
