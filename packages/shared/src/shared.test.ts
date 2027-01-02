import { describe, expect, test } from 'bun:test';
import { campaignQuery, classifyTraffic, readCampaign, senderName } from './channels';
import { detectBot, readerApp } from './bots';
import { parseUA } from './ua';

const t = (referrer: string | null, url = 'https://mysite.com/', ua = '') => {
  const u = new URL(url);
  const c = readCampaign(u);
  return classifyTraffic({ referrer, pageHost: u.hostname, ua, ...c });
};

const UA = {
  instagram:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 350.0.0.0 (iPhone14,5; iOS 18_0)',
  threads:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Barcelona 350.0.0.0 Instagram',
  facebook:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/141.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/480.0.0.0;]',
  messenger:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/MessengerForiOS;FBAV/480.0]',
  tiktok:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 Chrome/141.0 Mobile Safari/537.36 musical_ly_2024 BytedanceWebview/d8a21c6',
  linkedin:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [LinkedInApp]',
  whatsapp:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 WAiOS/25.1',
  google:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/350.0.0 Mobile/15E148 Safari/604.1',
  chrome:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
};

describe('classifyTraffic', () => {
  test('AI assistants by referrer', () => {
    expect(t('https://chatgpt.com/')).toMatchObject({ channel: 'ai_search', aiEngine: 'ChatGPT' });
    expect(t('https://www.perplexity.ai/search?q=x')).toMatchObject({ channel: 'ai_search', aiEngine: 'Perplexity' });
    expect(t('https://claude.ai/chat/123')).toMatchObject({ channel: 'ai_search', aiEngine: 'Claude' });
    expect(t('https://gemini.google.com/app')).toMatchObject({ channel: 'ai_search', aiEngine: 'Gemini' });
  });
  test('AI assistants by utm_source (ChatGPT adds utm_source=chatgpt.com)', () => {
    expect(t(null, 'https://mysite.com/?utm_source=chatgpt.com')).toMatchObject({
      channel: 'ai_search',
      aiEngine: 'ChatGPT',
    });
    // Any AI tool that tags a link with its own address.
    expect(t(null, 'https://mysite.com/?utm_source=genspark.ai')).toMatchObject({
      channel: 'ai_search',
      aiEngine: 'Genspark',
    });
    expect(t(null, 'https://mysite.com/?utm_source=www.perplexity.ai')).toMatchObject({
      channel: 'ai_search',
      aiEngine: 'Perplexity',
    });
  });
  test('a tap inside an AI app on an Android phone is an AI visit, not a referral from a package name', () => {
    expect(t('android-app://com.anthropic.claude/')).toMatchObject({
      channel: 'ai_search',
      source: 'Claude',
      aiEngine: 'Claude',
      via: 'app',
    });
    expect(t('android-app://com.openai.chatgpt/')).toMatchObject({ channel: 'ai_search', aiEngine: 'ChatGPT' });
    expect(t('android-app://ai.perplexity.app.android/')).toMatchObject({ aiEngine: 'Perplexity' });
    expect(t('android-app://com.google.android.apps.bard/')).toMatchObject({ aiEngine: 'Gemini' });
    expect(t('android-app://com.microsoft.copilot/')).toMatchObject({ aiEngine: 'Copilot' });
    expect(t('android-app://com.deepseek.chat/')).toMatchObject({ aiEngine: 'DeepSeek' });
    expect(t('android-app://ai.x.grok/')).toMatchObject({ aiEngine: 'Grok' });
    // An app we don't know stays what it was.
    expect(t('android-app://com.example.notes/')).toMatchObject({ channel: 'referral' });
  });
  test('newer AI places', () => {
    expect(t('https://notebooklm.google.com/notebook/1')).toMatchObject({
      channel: 'ai_search',
      aiEngine: 'NotebookLM',
    });
    expect(t('https://aistudio.google.com/')).toMatchObject({ channel: 'ai_search', aiEngine: 'Google AI Studio' });
    expect(t('https://edgeservices.bing.com/edgesvc/chat')).toMatchObject({
      channel: 'ai_search',
      aiEngine: 'Copilot',
    });
    expect(t('https://www.bing.com/')).toMatchObject({ channel: 'organic_search', source: 'Bing' });
    expect(t('https://alice.yandex.ru/')).toMatchObject({ channel: 'ai_search', aiEngine: 'Alice' });
    expect(t('https://yandex.ru/')).toMatchObject({ channel: 'organic_search' });
    expect(t('https://www.doubao.com/chat/')).toMatchObject({ aiEngine: 'Doubao' });
  });
  test('Gemini is AI, but google.com is organic search', () => {
    expect(t('https://www.google.com/')).toMatchObject({ channel: 'organic_search', source: 'Google' });
    expect(t('https://www.google.co.in/')).toMatchObject({ channel: 'organic_search', source: 'Google' });
  });
  test("a Google click that points at exact words came from Google's answers (AI Mode, AI Overviews)", () => {
    const g = (referrer: string | null, url = 'https://mysite.com/', ua = '', pointed = 'ten slots') => {
      const u = new URL(url);
      return classifyTraffic({ referrer, pageHost: u.hostname, ua, pointed, ...readCampaign(u) });
    };
    expect(g('https://www.google.com/')).toMatchObject({
      channel: 'ai_search',
      source: 'Google AI',
      aiEngine: 'Google AI',
      referrerHost: 'google.com',
    });
    expect(g('https://www.google.co.in/')).toMatchObject({ channel: 'ai_search', aiEngine: 'Google AI' });
    expect(g('android-app://com.google.android.googlequicksearchbox/')).toMatchObject({
      channel: 'ai_search',
      aiEngine: 'Google AI',
      via: 'app',
    });
    expect(g(null, undefined, UA.google)).toMatchObject({ channel: 'ai_search', aiEngine: 'Google AI', via: 'in_app' });
    // Without the words it is a plain Google search, and other sites that point at words are not Google.
    expect(g('https://www.google.com/', undefined, '', '')).toMatchObject({
      channel: 'organic_search',
      source: 'Google',
    });
    expect(g('https://www.bing.com/')).toMatchObject({ channel: 'organic_search', source: 'Bing' });
    expect(g('https://someblog.dev/post')).toMatchObject({ channel: 'referral' });
    expect(g('https://images.google.com/')).toMatchObject({ channel: 'organic_search' });
    // An ad or the owner's own tag still wins.
    expect(g('https://www.google.com/', 'https://mysite.com/?gclid=abc')).toMatchObject({ channel: 'paid_search' });
    expect(g('https://www.google.com/', 'https://mysite.com/?utm_source=newsletter&utm_medium=email')).toMatchObject({
      channel: 'email',
    });
    // Other AI tools keep their own names.
    expect(g('https://chatgpt.com/')).toMatchObject({ channel: 'ai_search', aiEngine: 'ChatGPT' });
  });
  test('search engines', () => {
    expect(t('https://www.bing.com/')).toMatchObject({ channel: 'organic_search', source: 'Bing' });
    expect(t('https://duckduckgo.com/')).toMatchObject({ channel: 'organic_search', source: 'DuckDuckGo' });
  });
  test('social', () => {
    expect(t('https://t.co/abc')).toMatchObject({ channel: 'organic_social', source: 'X (Twitter)' });
    expect(t('https://www.reddit.com/r/SaaS')).toMatchObject({ channel: 'organic_social', source: 'Reddit' });
    expect(t('https://l.facebook.com/')).toMatchObject({ channel: 'organic_social', source: 'Facebook' });
    expect(t('https://news.ycombinator.com/item?id=1')).toMatchObject({
      channel: 'organic_social',
      source: 'Hacker News',
    });
  });
  test('paid search via utm_medium or gclid', () => {
    expect(t(null, 'https://mysite.com/?utm_source=google&utm_medium=cpc')).toMatchObject({ channel: 'paid_search' });
    expect(t('https://www.google.com/', 'https://mysite.com/?gclid=abc')).toMatchObject({ channel: 'paid_search' });
  });
  test('paid social', () => {
    expect(t(null, 'https://mysite.com/?utm_source=facebook&utm_medium=paid_social')).toMatchObject({
      channel: 'paid_social',
    });
    expect(t(null, 'https://mysite.com/?utm_source=instagram&utm_medium=cpc')).toMatchObject({
      channel: 'paid_social',
    });
  });
  test('email', () => {
    expect(t(null, 'https://mysite.com/?utm_source=weekly&utm_medium=email')).toMatchObject({ channel: 'email' });
    expect(t('https://mail.google.com/')).toMatchObject({ channel: 'email' });
  });
  test('referral, direct and internal', () => {
    expect(t('https://someblog.dev/post')).toMatchObject({ channel: 'referral', source: 'someblog.dev' });
    expect(t(null)).toMatchObject({ channel: 'direct', source: 'Direct' });
    expect(t('https://mysite.com/pricing')).toMatchObject({ channel: 'internal' });
    expect(t('https://www.mysite.com/pricing')).toMatchObject({ channel: 'internal' });
  });
  test('Android apps name themselves in the referrer', () => {
    expect(t('android-app://com.linkedin.android/')).toMatchObject({
      channel: 'organic_social',
      source: 'LinkedIn',
      via: 'app',
      referrerHost: 'com.linkedin.android',
    });
    expect(t('android-app://com.Slack/')).toMatchObject({ channel: 'organic_social', source: 'Slack', via: 'app' });
    expect(t('android-app://org.telegram.messenger/')).toMatchObject({ channel: 'organic_social', source: 'Telegram' });
    expect(t('android-app://com.google.android.gm/')).toMatchObject({ channel: 'email', source: 'Gmail', via: 'app' });
    expect(t('android-app://com.google.android.googlequicksearchbox/')).toMatchObject({
      channel: 'organic_search',
      source: 'Google app',
      via: 'app',
    });
    // Unknown apps are still shown, not lost.
    expect(t('android-app://com.example.reader/')).toMatchObject({
      channel: 'referral',
      source: 'com.example.reader',
      via: 'app',
    });
  });
  test('who sent a visitor, the way a person says it', () => {
    expect(senderName('com.linkedin.android')).toEqual({ name: 'LinkedIn app', brand: 'LinkedIn' });
    expect(senderName('com.google.android.googlequicksearchbox')).toEqual({ name: 'Google app', brand: 'Google app' });
    // The addresses platforms put in front of every link.
    expect(
      [
        't.co',
        'lnkd.in',
        'l.facebook.com',
        'lm.facebook.com',
        'l.instagram.com',
        'l.threads.com',
        'l.messenger.com',
        'out.reddit.com',
      ].map((h) => senderName(h).name),
    ).toEqual(['X (Twitter)', 'LinkedIn', 'Facebook', 'Facebook', 'Instagram', 'Threads', 'Messenger', 'Reddit']);
    // A website is its own name, and an app we don't know is shown as it came.
    expect(senderName('someblog.dev')).toEqual({ name: 'someblog.dev', brand: null });
    expect(senderName('reddit.com')).toEqual({ name: 'reddit.com', brand: null });
    expect(senderName('com.example.reader')).toEqual({ name: 'com.example.reader', brand: null });
  });
  test('in-app browsers name the platform when the referrer is missing', () => {
    expect(t(null, undefined, UA.instagram)).toMatchObject({
      channel: 'organic_social',
      source: 'Instagram',
      via: 'in_app',
    });
    expect(t(null, undefined, UA.threads)).toMatchObject({ source: 'Threads', via: 'in_app' });
    expect(t(null, undefined, UA.facebook)).toMatchObject({ source: 'Facebook' });
    expect(t(null, undefined, UA.messenger)).toMatchObject({ source: 'Messenger' });
    expect(t(null, undefined, UA.tiktok)).toMatchObject({ source: 'TikTok' });
    expect(t(null, undefined, UA.linkedin)).toMatchObject({ source: 'LinkedIn' });
    expect(t(null, undefined, UA.whatsapp)).toMatchObject({ source: 'WhatsApp' });
    expect(t(null, undefined, UA.google)).toMatchObject({ channel: 'organic_search', source: 'Google app' });
    expect(t(null, undefined, UA.chrome)).toMatchObject({ channel: 'direct', source: 'Direct', via: '' });
    expect(classifyTraffic({ pageHost: 'mysite.com', utm: {}, ua: UA.chrome, inApp: 'Telegram' })).toMatchObject({
      source: 'Telegram',
      via: 'in_app',
    });
  });
  test('a referrer or a tag beats the in-app browser', () => {
    expect(t('https://someblog.dev/post', undefined, UA.instagram)).toMatchObject({
      source: 'someblog.dev',
      via: 'referrer',
    });
    expect(t(null, 'https://mysite.com/?utm_source=newsletter', UA.instagram)).toMatchObject({
      channel: 'email',
      via: 'tag',
    });
  });
  test('click ids name the platform', () => {
    expect(t(null, 'https://mysite.com/?fbclid=abc')).toMatchObject({
      channel: 'organic_social',
      source: 'Facebook',
      via: 'click_id',
    });
    expect(t(null, 'https://mysite.com/?fbclid=abc', UA.instagram)).toMatchObject({
      source: 'Instagram',
      via: 'in_app',
    });
    expect(t(null, 'https://mysite.com/?gclid=abc')).toMatchObject({
      channel: 'paid_search',
      source: 'Google Ads',
      via: 'click_id',
    });
    expect(t(null, 'https://mysite.com/?msclkid=abc')).toMatchObject({
      channel: 'paid_search',
      source: 'Microsoft Ads',
    });
    expect(t(null, 'https://mysite.com/?ttclid=abc')).toMatchObject({ channel: 'paid_social', source: 'TikTok Ads' });
    expect(t(null, 'https://mysite.com/?li_fat_id=abc')).toMatchObject({
      channel: 'paid_social',
      source: 'LinkedIn Ads',
    });
    expect(t(null, 'https://mysite.com/?rdt_cid=abc')).toMatchObject({ channel: 'paid_social', source: 'Reddit Ads' });
    expect(t(null, 'https://mysite.com/?mc_cid=abc')).toMatchObject({ channel: 'email', source: 'Mailchimp' });
    expect(t(null, 'https://mysite.com/?_hsenc=abc')).toMatchObject({ channel: 'email', source: 'HubSpot' });
    expect(t('https://www.googleadservices.com/')).toMatchObject({ channel: 'display', source: 'Google Display' });
  });
  test('more apps say their own name', () => {
    const ios =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
    const android =
      'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/141.0 Mobile Safari/537.36';
    const from = (ua: string) => t(null, undefined, ua);
    expect(
      from(`${android} VKAndroidApp/8.60-19000 (Android 14; SDK 34; arm64-v8a; Pixel 8; ru; 2400x1080)`),
    ).toMatchObject({ channel: 'organic_social', source: 'VK', via: 'in_app' });
    expect(from(`${ios} com.vk.vkclient/2468 (iPhone, iOS 18.0, iPhone14,5, Scale/3.0)`)).toMatchObject({
      source: 'VK',
    });
    expect(from(`${ios} Weibo (iPhone14,5__weibo__14.9.0__iphone__os18.0)`)).toMatchObject({
      channel: 'organic_social',
      source: 'Weibo',
    });
    expect(from(`${ios} QQ/9.0.60.620 V1_IPH_SQ_9.0.60_1_APP_A Pixel/1170 NetType/WIFI`)).toMatchObject({
      channel: 'organic_social',
      source: 'QQ',
    });
    expect(from(`${ios} Zalo iOS/580 ZaloTheme/light ZaloLanguage/vn`)).toMatchObject({
      channel: 'organic_social',
      source: 'Zalo',
    });
    // The QQ messenger on Android runs on the QQ browser's engine and says both names: it is still the
    // messenger.
    expect(
      from(`${android} MQQBrowser/6.2 TBS/045130 V1_AND_SQ_8.2.8_1346_YYB_D QQ/8.2.8.4440 NetType/WIFI`),
    ).toMatchObject({ source: 'QQ', via: 'in_app' });
  });
  test('a browser is not an app: these stay with no trail', () => {
    // The QQ and Yandex browsers are browsers. Someone typing an address into one came by themselves. So are
    // the search apps people browse with all day (Yandex, Naver, Baidu, Bing): being inside one is not a
    // search.
    const android =
      'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/141.0 Mobile Safari/537.36';
    const stays = [
      `${android} YaApp_Android/24.110.1 YaSearchBrowser/24.110.1 BroPP/1.0 SA/3`,
      `${android} NAVER(inapp; search; 2000; 12.9.2)`,
      `${android} baiduboxapp/13.60.0.10 (Baidu; P1 14)`,
      `${android} BingSapphire/31.2.430515001`,
      'Mozilla/5.0 (Linux; U; Android 14; zh-cn; Pixel 8 Build/UQ1A) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/109.0 MQQBrowser/15.2 Mobile Safari/537.36',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 YaBrowser/25.8.0.0 Safari/537.36',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0',
      'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36',
    ];
    for (const ua of stays)
      expect(t(null, undefined, ua)).toMatchObject({ channel: 'direct', source: 'Direct', via: '' });
  });
  // Google's own words: "The parameter is only added to organic links in Search generative AI features; it
  // isn't added to links from Google Ads."
  test("Google's own mark for a click from its AI answers (people in the UK) names it, unless another website sent them", () => {
    const at = (url: string, referrer: string | null, ua?: string) => {
      const u = new URL(url);
      return classifyTraffic({ referrer, pageHost: u.hostname, ua, ...readCampaign(u) });
    };
    const page = 'https://mysite.com/ramen?type=tsukemen&googsrc=ai-uk';
    expect(at(page, 'https://www.google.co.uk/')).toMatchObject({
      channel: 'ai_search',
      source: 'Google AI',
      aiEngine: 'Google AI',
      via: 'referrer',
    });
    expect(at(page, 'android-app://com.google.android.googlequicksearchbox/https/www.google.com')).toMatchObject({
      channel: 'ai_search',
      aiEngine: 'Google AI',
      via: 'app',
    });
    // A private window hides where the click was; the mark still says it.
    expect(at(page, null)).toMatchObject({ channel: 'ai_search', aiEngine: 'Google AI', via: 'click_id' });
    // A shop's own mark for free listings doesn't take it back, and neither does the site's tag on its Google
    // profile.
    expect(at('https://mysite.com/?srsltid=AfmBOoq&googsrc=ai-uk', 'https://www.google.com/').aiEngine).toBe(
      'Google AI',
    );
    expect(
      at('https://mysite.com/?utm_source=gbp&utm_medium=organic&googsrc=ai-uk', 'https://www.google.com/').aiEngine,
    ).toBe('Google AI');
    // The address copied out of the bar and posted somewhere: those people came from there.
    expect(at(page, 'https://t.co/abc')).toMatchObject({ channel: 'organic_social', source: 'X (Twitter)' });
    expect(at('https://mysite.com/?googsrc=ai-uk&utm_source=newsletter&utm_medium=email', null).channel).toBe('email');
    // An ad is an ad, and a value that isn't about AI says nothing.
    expect(at('https://mysite.com/?gclid=x1&googsrc=ai-uk', 'https://www.google.com/').channel).toBe('paid_search');
    expect(at('https://mysite.com/?googsrc=web', 'https://www.google.com/')).toMatchObject({
      channel: 'organic_search',
      source: 'Google',
    });
    // The flight recorder keeps the mark, so a visit read again later says the same.
    const kept = new URL('https://mysite.com/');
    for (const [k, v] of campaignQuery(new URL(page))) kept.searchParams.append(k, v);
    expect(at(kept.href, null).aiEngine).toBe('Google AI');
  });

  test('the ids search engines and email tools put on a link', () => {
    // Google and Yandex mark some unpaid results. With no other sign, the id says where the click was.
    expect(t(null, 'https://mysite.com/shoes?srsltid=AfmBOoq')).toMatchObject({
      channel: 'organic_search',
      source: 'Google',
      via: 'click_id',
    });
    expect(t(null, 'https://mysite.com/?ysclid=m1x2')).toMatchObject({
      channel: 'organic_search',
      source: 'Yandex',
      via: 'click_id',
    });
    // When the browser does say, that wins.
    expect(t('https://www.bing.com/', 'https://mysite.com/?srsltid=AfmBOoq')).toMatchObject({
      channel: 'organic_search',
      source: 'Bing',
      via: 'referrer',
    });
    expect(t(null, 'https://mysite.com/?srsltid=AfmBOoq&utm_source=newsletter')).toMatchObject({
      channel: 'email',
      via: 'tag',
    });
    expect(t(null, 'https://mysite.com/?srsltid=AfmBOoq', UA.whatsapp)).toMatchObject({
      channel: 'organic_social',
      source: 'WhatsApp',
    });
    // It is not an ad, and it does not turn a Google answer into something else.
    expect(t('https://www.google.com/', 'https://mysite.com/?srsltid=AfmBOoq')).toMatchObject({
      channel: 'organic_search',
      source: 'Google',
    });
    expect(
      classifyTraffic({
        referrer: 'https://www.google.com/',
        pageHost: 'mysite.com',
        pointed: 'the words quoted',
        ...readCampaign(new URL('https://mysite.com/?srsltid=AfmBOoq')),
      }),
    ).toMatchObject({ channel: 'ai_search', source: 'Google AI' });

    const mail: Array<[string, string]> = [
      ['_ke=abc', 'Klaviyo'],
      ['vgo_ee=abc', 'ActiveCampaign'],
      ['ml_subscriber=1', 'MailerLite'],
      ['_bhlid=abc', 'beehiiv'],
      ['__s=abc', 'Drip'],
      ['vero_id=abc', 'Vero'],
      ['dm_i=1AB,2CD', 'Dotdigital'],
      ['iterableEmailCampaignId=1', 'Iterable'],
      ['et_cid=1', 'Salesforce'],
      ['elqTrackId=abc', 'Eloqua'],
      ['spMailingID=1', 'Acoustic'],
      ['oly_enc_id=abc', 'Omeda'],
      ['trk_msg=abc', 'Listrak'],
      ['sc_eh=abc', 'Emarsys'],
      ['_cio_id=abc', 'Customer.io'],
    ];
    for (const [param, name] of mail)
      expect(t(null, `https://mysite.com/offer?${param}`)).toMatchObject({
        channel: 'email',
        source: name,
        via: 'click_id',
      });
    expect(t(null, 'https://mysite.com/?tblci=abc')).toMatchObject({ channel: 'display', source: 'Taboola' });
    expect(t(null, 'https://mysite.com/?dicbo=abc')).toMatchObject({ channel: 'display', source: 'Outbrain' });
  });
  test("Matomo's tags mean what UTM tags mean", () => {
    expect(t(null, 'https://mysite.com/?mtm_source=newsletter&mtm_medium=email&mtm_campaign=spring')).toMatchObject({
      channel: 'email',
      source: 'Newsletter',
      via: 'tag',
    });
    expect(t(null, 'https://mysite.com/?pk_source=facebook&pk_medium=paidsocial')).toMatchObject({
      channel: 'paid_social',
      source: 'Facebook',
    });
    expect(
      readCampaign(new URL('https://mysite.com/?mtm_campaign=spring&mtm_kwd=boots&mtm_content=top')).utm,
    ).toMatchObject({ campaign: 'spring', term: 'boots', content: 'top' });
    // a UTM tag still wins when both are there
    expect(readCampaign(new URL('https://mysite.com/?utm_source=x&mtm_source=y')).utm.source).toBe('x');
  });
  test('a tab left open is told apart from someone arriving', () => {
    const base = { pageHost: 'mysite.com', utm: {}, ua: UA.chrome };
    expect(classifyTraffic({ ...base, reopened: true })).toMatchObject({
      channel: 'direct',
      source: 'Direct',
      via: 'reopen',
    });
    expect(classifyTraffic({ ...base })).toMatchObject({ channel: 'direct', via: '' });
    // Only when nothing else is known: a reloaded page that still says where it came from keeps saying it.
    expect(classifyTraffic({ ...base, referrer: 'https://www.google.com/', reopened: true })).toMatchObject({
      channel: 'organic_search',
      source: 'Google',
      via: 'referrer',
    });
    expect(classifyTraffic({ ...base, utm: { source: 'newsletter' }, reopened: true })).toMatchObject({
      channel: 'email',
      via: 'tag',
    });
  });
  test('a link that hides its name is told apart from somebody typing the address', () => {
    const base = { pageHost: 'mysite.com', utm: {}, ua: UA.chrome, sent: true };
    expect(classifyTraffic(base)).toMatchObject({ channel: 'direct', source: 'Direct', via: 'sent' });
    // A tab reloaded keeps the browser's old word, but nobody arrived.
    expect(classifyTraffic({ ...base, reopened: true })).toMatchObject({ channel: 'direct', via: 'reopen' });
    // Anything that names the place wins.
    expect(classifyTraffic({ ...base, utm: { source: 'chatgpt.com' } })).toMatchObject({
      channel: 'ai_search',
      source: 'ChatGPT',
      via: 'tag',
    });
    expect(classifyTraffic({ ...base, referrer: 'https://www.google.com/' })).toMatchObject({
      channel: 'organic_search',
      via: 'referrer',
    });
  });
  test('affiliate links', () => {
    expect(t(null, 'https://mysite.com/?via=john')).toMatchObject({ channel: 'affiliate', source: 'Affiliate · john' });
    expect(t(null, 'https://mysite.com/?fpr=sam')).toMatchObject({ channel: 'affiliate', source: 'Affiliate · sam' });
    expect(t(null, 'https://mysite.com/?irclickid=x123')).toMatchObject({
      channel: 'affiliate',
      source: 'Affiliate · Impact',
    });
    // ?via=twitter is a platform, not a partner.
    expect(t(null, 'https://mysite.com/?via=twitter')).toMatchObject({
      channel: 'organic_social',
      source: 'X (Twitter)',
      via: 'tag',
    });
  });
  test('Google products are not Google Search', () => {
    expect(t('https://docs.google.com/document/d/abc')).toMatchObject({ channel: 'referral', source: 'Google Docs' });
    expect(t('https://drive.google.com/')).toMatchObject({ channel: 'referral', source: 'Google Drive' });
    expect(t('https://maps.google.com/')).toMatchObject({ channel: 'referral', source: 'Google Maps' });
    expect(t('https://news.google.com/')).toMatchObject({ channel: 'organic_search', source: 'Google News' });
    expect(t('https://images.google.com/')).toMatchObject({ channel: 'organic_search', source: 'Google' });
    expect(t('https://mail.google.com/')).toMatchObject({ channel: 'email', source: 'Gmail' });
    expect(t('https://other.google.com/')).toMatchObject({ channel: 'referral', source: 'other.google.com' });
  });
  test('more platforms by name', () => {
    expect(t('https://app.slack.com/client/T1')).toMatchObject({ channel: 'organic_social', source: 'Slack' });
    expect(t('https://slack-redir.net/link?url=x')).toMatchObject({ source: 'Slack' });
    expect(t('https://l.messenger.com/')).toMatchObject({ source: 'Messenger' });
    expect(t('https://web.telegram.org/')).toMatchObject({ source: 'Telegram' });
    expect(t('https://web.whatsapp.com/')).toMatchObject({ source: 'WhatsApp' });
    expect(t('https://teams.microsoft.com/')).toMatchObject({ source: 'Microsoft Teams' });
    expect(t('https://github.com/acme/awesome-list')).toMatchObject({ source: 'GitHub' });
    expect(t('https://stackoverflow.com/questions/1')).toMatchObject({ source: 'Stack Overflow' });
    expect(t('https://linktr.ee/asha')).toMatchObject({ source: 'Linktree' });
    expect(t('https://en.wikipedia.org/wiki/Invoice')).toMatchObject({ channel: 'referral', source: 'Wikipedia' });
    expect(t('https://outlook.office.com/')).toMatchObject({ channel: 'email', source: 'Outlook' });
    expect(t('https://acme.us1.list-manage.com/track/click')).toMatchObject({ channel: 'email', source: 'Mailchimp' });
    expect(t('https://asha.substack.com/p/tools')).toMatchObject({ channel: 'email', source: 'Substack' });
  });
  test('coming back from a payment or sign-in page is not a new source', () => {
    expect(t('https://checkout.stripe.com/c/pay/cs_1')).toMatchObject({ channel: 'internal' });
    expect(t('https://api.razorpay.com/v1/payments')).toMatchObject({ channel: 'internal' });
    expect(t('https://acme.lemonsqueezy.com/checkout')).toMatchObject({ channel: 'internal' });
    expect(t('https://www.paypal.com/checkoutnow')).toMatchObject({ channel: 'internal' });
    expect(t('https://accounts.google.com/o/oauth2')).toMatchObject({ channel: 'internal' });
    expect(t('https://github.com/login/oauth/authorize')).toMatchObject({ channel: 'internal' });
    // The company's public site is a normal referrer, and a tag always wins.
    expect(t('https://stripe.com/customers')).toMatchObject({ channel: 'referral', source: 'stripe.com' });
    expect(t('https://checkout.stripe.com/', 'https://mysite.com/?utm_source=stripe-page')).toMatchObject({
      channel: 'referral',
      source: 'stripe-page',
    });
  });
  test('how we know', () => {
    expect(t('https://reddit.com/r/SaaS')).toMatchObject({ via: 'referrer' });
    expect(t('https://reddit.com/r/SaaS', 'https://mysite.com/?utm_source=reddit')).toMatchObject({ via: 'tag' });
    expect(t(null)).toMatchObject({ via: '' });
  });
  test('garbage referrer is treated as direct', () => {
    expect(t('not a url')).toMatchObject({ channel: 'direct' });
  });
});

describe('readerApp', () => {
  test("a reader is named after the AI app it opens pages for, like that app's visits", () => {
    const app = (ua: string) => {
      const b = detectBot(ua);
      return readerApp(b.name, b.org);
    };
    expect(
      app(
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)',
      ),
    ).toBe('Claude');
    expect(
      app('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot'),
    ).toBe('ChatGPT');
    expect(app('Mozilla/5.0 (compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)')).toBe(
      'Perplexity',
    );
    expect(app('Mozilla/5.0 (compatible; MistralAI-User/1.0; +https://docs.mistral.ai/robots)')).toBe('Mistral');
    expect(app('meta-externalfetcher/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)')).toBe(
      'Meta AI',
    );
    // Anything without an app of its own is named after its company.
    expect(readerApp('Some-New-Reader', 'Acme')).toBe('Acme');
  });
});

describe('detectBot', () => {
  test('AI crawlers with org and purpose', () => {
    expect(
      detectBot(
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
      ),
    ).toMatchObject({
      isBot: true,
      org: 'OpenAI',
      category: 'ai',
      purpose: 'training',
    });
    expect(detectBot('Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)')).toMatchObject({
      org: 'Anthropic',
      category: 'ai',
    });
    expect(detectBot('Mozilla/5.0 ... ChatGPT-User/1.0; +https://openai.com/bot')).toMatchObject({
      purpose: 'user_fetch',
    });
    expect(detectBot('Mozilla/5.0 (compatible; PerplexityBot/1.0)')).toMatchObject({ org: 'Perplexity' });
    expect(detectBot('Mozilla/5.0 (compatible; TikTokSpider; ttspider-feedback@tiktok.com)')).toMatchObject({
      org: 'ByteDance',
      category: 'ai',
    });
    expect(detectBot('Mozilla/5.0 (compatible) AI2Bot (+https://www.allenai.org/crawler)')).toMatchObject({
      org: 'Allen Institute for AI',
      category: 'ai',
    });
    expect(detectBot('Mozilla/5.0 (compatible; YandexAdditionalBot/3.0; +http://yandex.com/bots)')).toMatchObject({
      org: 'Yandex',
      category: 'ai',
      purpose: 'search',
    });
    expect(detectBot('Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)')).toMatchObject({
      org: 'Yandex',
      category: 'search',
    });
    expect(detectBot('Mozilla/5.0 (compatible; iaskspider/2.0; +https://iask.ai)')).toMatchObject({
      org: 'iAsk',
      category: 'ai',
    });
    expect(detectBot('Mozilla/5.0 AppleWebKit/537.36 NovaAct')).toMatchObject({ org: 'Amazon', purpose: 'user_fetch' });
  });
  test('search, SEO and generic bots', () => {
    expect(detectBot('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)')).toMatchObject({
      category: 'search',
    });
    expect(detectBot('Mozilla/5.0 (compatible; AhrefsBot/7.0)')).toMatchObject({ category: 'seo' });
    expect(detectBot('curl/8.4.0').isBot).toBe(true);
    expect(
      detectBot('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 HeadlessChrome/120.0 Safari/537.36').isBot,
    ).toBe(true);
    expect(detectBot('').isBot).toBe(true);
  });
  test('real browsers are not bots', () => {
    expect(
      detectBot(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      ).isBot,
    ).toBe(false);
    expect(
      detectBot(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
      ).isBot,
    ).toBe(false);
  });
  // Google's own fetchers write "Google-" and a capital ("Google-Read-Aloud", "Google-Extended").
  test('only "Google-" with a capital is a Google fetcher', () => {
    const chrome =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
    expect(detectBot(`${chrome} google-ai`).isBot).toBe(false);
    expect(
      detectBot(
        `Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko; compatible; Google-Read-Aloud; +https://support.google.com/webmasters/answer/1061943) Chrome/141.0.0.0 Mobile Safari/537.36`,
      ).isBot,
    ).toBe(true);
    expect(detectBot(`${chrome} Google-Safety`).isBot).toBe(true);
  });
  test('phones whose model name says "bot" or "spider" are people', () => {
    for (const ua of [
      'Mozilla/5.0 (Linux; Android 8.1.0; CUBOT A5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/74.0.3729.157 Mobile Safari/537.36',
      'mozilla/5.0 (linux; android 6.0; cubot echo) applewebkit/537.36 (khtml, like gecko) chrome/70.0.3538.80 mobile safari/537.36',
      'Mozilla/5.0 (Linux; Android 7.0; M bot 54) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/78.0.3904.96 Mobile Safari/537.36',
      'Mozilla/5.0 (Linux; Android 13; Spider 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      'Mozilla/5.0 (Linux; Android 5.1; S550 Pro Build/LMY47D; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/74.0.3729.157 Mobile Safari/537.36 Instagram 94.0.0.22.116 Android (22/5.1; 320dpi; 720x1280; CUBOT; S550 Pro; S550_Pro; mt6735; en_US; 154400379)',
      'Mozilla/5.0 (Linux; Android 10; BQ-5046L Build/QP1A.190711.020; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/81.0.4044.138 Mobile Safari/537.36 YandexSearch/21.71',
    ])
      expect([ua, detectBot(ua).isBot]).toEqual([ua, false]);
    // A robot that dresses as a phone still names itself after the brackets.
    expect(
      detectBot(
        'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      ),
    ).toMatchObject({ isBot: true, name: 'Googlebot' });
  });
  test('AI agents that drive a real Chrome are AI, not people', () => {
    expect(
      detectBot(
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-Agent/1.0) Chrome/154.0.0.0 Safari/537.36',
      ),
    ).toMatchObject({ name: 'Claude-Agent', org: 'Anthropic', category: 'ai', purpose: 'user_fetch' });
    expect(
      detectBot(
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Gemini-Deep-Research; +https://gemini.google/overview/deep-research/) Chrome/135.0.0.0 Safari/537.36',
      ),
    ).toMatchObject({ org: 'Google', category: 'ai', purpose: 'user_fetch' });
    expect(
      detectBot(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36; Manus-User/1.0',
      ),
    ).toMatchObject({ org: 'Manus', category: 'ai' });
    expect(
      detectBot(
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36; Devin/1.0; +devin.ai',
      ),
    ).toMatchObject({ name: 'Devin', category: 'ai' });
    expect(
      detectBot(
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; MistralAI-Index/1.0; +https://docs.mistral.ai/robots)',
      ),
    ).toMatchObject({ org: 'Mistral', purpose: 'search' });
    expect(detectBot('Agent/AmazonBuyForMe')).toMatchObject({ org: 'Amazon', category: 'ai' });
    expect(readerApp('Claude-Agent', 'Anthropic')).toBe('Claude');
  });
  test('a program that names a link or an email, or a Google fetcher, is a robot', () => {
    for (const ua of [
      'Mozilla/5.0 (compatible; Qwantify/2.2w; +https://www.qwant.com/)',
      'Mozilla/5.0 (compatible; coccoc/1.0; +http://help.coccoc.com/)',
      'Netcraft SSL Server Survey - contact info@netcraft.com',
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko; Google Web Preview) Chrome/27.0.1453 Safari/537.36',
      'Mozilla/5.0 (en-us) AppleWebKit/537.36(KHTML, like Gecko; Google-Adwords-DisplayAds-WebRender;) Chrome/41.0.2272.118Safari/537.36',
    ])
      expect([ua, detectBot(ua).isBot]).toEqual([ua, true]);
  });
});

describe('parseUA', () => {
  test('desktop + mobile + tablet', () => {
    expect(
      parseUA(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0',
      ),
    ).toEqual({
      browser: 'Edge',
      os: 'Windows',
      device: 'desktop',
    });
    expect(
      parseUA(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      ),
    ).toEqual({
      browser: 'Safari',
      os: 'iOS',
      device: 'mobile',
    });
    expect(
      parseUA(
        'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
      ).device,
    ).toBe('tablet');
    expect(
      parseUA(
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36',
      ),
    ).toEqual({
      browser: 'Chrome',
      os: 'Android',
      device: 'mobile',
    });
    expect(
      parseUA(
        'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
      ).browser,
    ).toBe('Samsung Internet');
    expect(parseUA(UA.threads).browser).toBe('Threads App');
    expect(parseUA(UA.instagram).browser).toBe('Instagram App');
    expect(parseUA(UA.messenger).browser).toBe('Messenger App');
    expect(parseUA(UA.facebook).browser).toBe('Facebook App');
    expect(parseUA(UA.tiktok).browser).toBe('TikTok App');
  });
});
