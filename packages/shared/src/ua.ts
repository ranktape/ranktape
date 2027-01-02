/**
 * Tiny user-agent parser (MIT-safe; we avoid ua-parser-js v2 because it is AGPL). Good enough for analytics
 * breakdowns; not meant for feature detection.
 */
export interface ParsedUA {
  browser: string;
  os: string;
  device: 'desktop' | 'mobile' | 'tablet';
}

const BROWSERS: Array<[RegExp, string]> = [
  [/\bBarcelona/i, 'Threads App'],
  [/Instagram/, 'Instagram App'],
  [/\bFB[\w_]*\/Messenger|Orca-Android|MessengerLite/i, 'Messenger App'],
  [/FBAN|FBAV|FB_IAB/, 'Facebook App'],
  [/musical_ly|Bytedance|\bTikTok/i, 'TikTok App'],
  [/LinkedInApp/, 'LinkedIn App'],
  [/\bSnapchat/i, 'Snapchat App'],
  [/\bPinterest/i, 'Pinterest App'],
  [/\bTwitter/i, 'X App'],
  [/\bReddit\//i, 'Reddit App'],
  [/\b(WAiOS|WA4A)\//i, 'WhatsApp App'],
  [/\bMicroMessenger\//i, 'WeChat App'],
  [/\bLine\//i, 'LINE App'],
  [/\bGSA\//, 'Google App'],
  [/Edg(e|A|iOS)?\//, 'Edge'],
  [/OPR\/|Opera/, 'Opera'],
  [/SamsungBrowser/, 'Samsung Internet'],
  [/UCBrowser/, 'UC Browser'],
  [/YaBrowser/, 'Yandex'],
  [/Vivaldi/, 'Vivaldi'],
  [/DuckDuckGo\//, 'DuckDuckGo'],
  [/Firefox\/|FxiOS/, 'Firefox'],
  [/Chrome\/|CriOS|Chromium/, 'Chrome'],
  [/Version\/[\d.]+.*Safari|Safari\//, 'Safari'],
];

const OSES: Array<[RegExp, string]> = [
  [/iPhone|iPad|iPod/, 'iOS'],
  [/Android/, 'Android'],
  [/Windows/, 'Windows'],
  [/CrOS/, 'ChromeOS'],
  [/Mac OS X|Macintosh/, 'macOS'],
  [/Linux/, 'Linux'],
];

export function parseUA(ua: string, screenWidth?: number): ParsedUA {
  const browser = BROWSERS.find(([re]) => re.test(ua))?.[1] ?? 'Other';
  const os = OSES.find(([re]) => re.test(ua))?.[1] ?? 'Other';
  let device: ParsedUA['device'] = 'desktop';
  if (/iPad|Tablet|PlayBook|Silk/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))) device = 'tablet';
  else if (/Mobi|iPhone|iPod|Android.*Mobile|Windows Phone|Opera Mini/.test(ua)) device = 'mobile';
  else if (screenWidth && screenWidth > 0 && screenWidth < 600) device = 'mobile';
  return { browser, os, device };
}
