import type { DeviceBrowser, DeviceSystem } from '@mt/shared';

/**
 * Task 10.3 (plan D11): a session list shows only a browser and a system family, as codes, never the user agent itself.
 * Order matters: Edge, Samsung Internet and Opera also say "Chrome"; Chrome also says "Safari".
 */
export function deviceOf(userAgent: string | null | undefined): { browser: DeviceBrowser; os: DeviceSystem } {
  const ua = userAgent ?? '';
  const browser: DeviceBrowser = /Edg(e|A|iOS)?\//.test(ua) ? 'edge'
    : /SamsungBrowser\//.test(ua) ? 'samsung'
      : /OPR\/|Opera/.test(ua) ? 'opera'
        : /Firefox\/|FxiOS\//.test(ua) ? 'firefox'
          : /Chrome\/|CriOS\//.test(ua) ? 'chrome'
            : /Safari\//.test(ua) && /Version\//.test(ua) ? 'safari'
              : 'other';
  const os: DeviceSystem = /iPhone|iPad|iPod/.test(ua) ? 'ios'
    : /Android/.test(ua) ? 'android'
      : /CrOS/.test(ua) ? 'chromeos'
        : /Windows/.test(ua) ? 'windows'
          : /Mac OS X|Macintosh/.test(ua) ? 'macos'
            : /Linux/.test(ua) ? 'linux'
              : 'other';
  return { browser, os };
}
