/**
 * What a step points at, by the words a person sees: `press:New goal` (a button, a link, a tab, a switch),
 * `type:Email` (a box to fill in, by its label or the grey words in it), `see:What they click` (a heading or
 * a part of the page). `mark:pages` is for what has the customer's own words on it, or words that change
 * ("Give it to my AI" is "Ask Claude" once Claude is connected): the element that carries data-guide="pages"
 * in the dashboard.
 */
export type AtKind = 'press' | 'type' | 'see' | 'mark';
export type At = `${AtKind}:${string}`;

export interface GuideStep {
  /** what to do; the words that stand on the screen are between ** ** */
  do: string;
  /** where on the screen; none for something done outside RankTape */
  at?: At;
  /** the heading it stands under, when the same words stand in two places */
  near?: string;
  /** the walk doesn't press it: it would leave the app, or needs what only the owner has */
  hold?: true;
  /**
   * it only goes to the guide's own screen: the ring, whose link opened that screen, begins with the next
   * step
   */
  here?: true;
  /** said and shown another way on a narrow screen, where this stands somewhere else */
  phone?: Pick<GuideStep, 'do' | 'at' | 'near' | 'hold'>;
}

export type GuideArea =
  | 'Start'
  | 'Read your numbers'
  | 'Money'
  | 'Your AI'
  | 'Grow'
  | 'Alerts and reports'
  | 'Team and account'
  | 'Privacy';

export interface Guide {
  id: string;
  area: GuideArea;
  /** as a person would ask it */
  title: string;
  /** what they get, in one sentence */
  gives: string;
  /** other words people use for it, for the search */
  words: string;
  /** the presses from the dashboard to the screen */
  way: string[];
  /** the screen's address, after ?site=…& ('' is the dashboard) */
  open: string;
  steps: GuideStep[];
  /** what they see when it worked */
  then: string;
  /** who may: a viewer can look at every report, and change nothing */
  who?: 'admin' | 'owner';
}

const SETTINGS = ['You and your settings', 'Site settings'];
const CONNECTIONS = [...SETTINGS, 'Connections'];
const PRIVACY = [...SETTINGS, 'Privacy'];
const settings = (tab: string) => `view=settings&tab=${tab}`;
const grow = (tab: string) => `view=grow&tab=${tab}`;

/** Each payment company: what it calls its own page, and what it gives back. */
const PAY: Array<{ id: string; name: string; there: string; secret: string; make?: true }> = [
  { id: 'stripe', name: 'Stripe', there: 'Developers → Webhooks → Add endpoint', secret: 'signing secret' },
  { id: 'lemonsqueezy', name: 'Lemon Squeezy', there: 'Settings → Webhooks → +', secret: 'signing secret', make: true },
  { id: 'paddle', name: 'Paddle', there: 'Developer tools → Notifications → New destination', secret: 'secret key' },
  { id: 'polar', name: 'Polar', there: 'Settings → Webhooks → Add endpoint', secret: 'webhook secret' },
  { id: 'dodo', name: 'Dodo Payments', there: 'Developer → Webhooks → Add endpoint', secret: 'webhook secret' },
  { id: 'cashfree', name: 'Cashfree', there: 'Developers → Webhooks → Add webhook endpoint', secret: 'client secret' },
  {
    id: 'shopify',
    name: 'Shopify',
    there: 'Settings → Notifications → Webhooks → Create webhook (JSON)',
    secret: 'webhook signing secret',
  },
];

const payGuide = (p: (typeof PAY)[number]): Guide => ({
  id: `connect-${p.id}`,
  area: 'Money',
  title: `How do I connect ${p.name}?`,
  gives: `Every ${p.name} sale shows here by itself, with the visit and the source that brought it.`,
  words: `${p.name} payment payments webhook sales revenue checkout connect integrate`,
  way: [...CONNECTIONS, 'Payments'],
  open: settings('payments'),
  steps: [
    { do: `Press **${p.name}**.`, at: `press:${p.name}` },
    { do: `Press **Connect ${p.name}**.`, at: `press:Connect ${p.name}` },
    { do: 'Press **Copy**. This is the address payments are sent to.', at: 'press:Copy' },
    {
      do: `Press **Open ${p.name}**. There: ${p.there}. Paste the address, and pick the events listed in RankTape.`,
      at: `press:Open ${p.name}`,
      hold: true,
    },
    p.make
      ? {
          do: `Back in RankTape, copy the secret in step 2 and paste it in ${p.name}, then save there.`,
          at: 'see:there',
        }
      : {
          do: `${p.name} shows a ${p.secret}. Paste it in step 2 in RankTape, and press **Connect**.`,
          at: 'press:Connect',
          hold: true,
        },
  ],
  then: `Your next ${p.name} sale shows under Money, with where the buyer came from.`,
  who: 'admin',
});

export const GUIDES: Guide[] = [
  // Start
  {
    id: 'add-website',
    area: 'Start',
    title: 'How do I add a website?',
    gives: 'A new website in your list, with its own numbers.',
    words: 'new site second website another domain add create',
    way: ['All your websites'],
    open: 'view=sites',
    steps: [
      { do: 'Press **Add a website**.', at: 'press:Add a website' },
      { do: 'Type its address in **Website address**.', at: 'type:Website address' },
      { do: 'Press **Read it**. RankTape opens the site and shows what it found.', at: 'press:Read it', hold: true },
    ],
    then: 'RankTape gives you one line to put on the site.',
    who: 'admin',
  },
  {
    id: 'install',
    area: 'Start',
    title: 'How do I put RankTape on my website?',
    gives: 'Visits start to show within seconds.',
    words:
      'install script tag snippet tracking code head html next.js setup set up not working no visits verify check installed working',
    way: [...SETTINGS, 'Install'],
    open: settings('install'),
    steps: [
      {
        do: 'Easiest: copy the line under **Ask your AI** and give it to the AI that built your site.',
        at: 'see:Ask your AI',
      },
      { do: 'By hand: pick what your site is made with under **Add it yourself**.', at: 'see:Add it yourself' },
      {
        do: 'Press **Copy**, paste the line in your site, and publish the site.',
        at: 'press:Copy',
        near: 'Add it yourself',
      },
    ],
    then: 'Open your own site once. The visit shows on the Live globe.',
    who: 'admin',
  },
  ...(
    [
      ['lovable', 'Lovable'],
      ['wordpress', 'WordPress'],
      ['shopify', 'Shopify'],
      ['webflow', 'Webflow'],
      ['framer', 'Framer'],
      ['wix', 'Wix'],
      ['squarespace', 'Squarespace'],
      ['bolt', 'Bolt'],
      ['replit', 'Replit'],
      ['nextjs', 'Next.js'],
      ['tagmanager', 'Tag Manager'],
    ] as const
  ).map(
    ([id, name]): Guide => ({
      id: `install-${id}`,
      area: 'Start',
      title: `How do I add RankTape to ${name === 'Tag Manager' ? 'Google Tag Manager' : name}?`,
      gives: `The steps for ${name}, with the line ready to copy.`,
      words: `${name} install script tag snippet tracking code add setup`,
      way: [...SETTINGS, 'Install'],
      open: settings('install'),
      steps: [
        { do: `Under **Add it yourself**, press **${name}**.`, at: `press:${name}` },
        name === 'WordPress'
          ? {
              do: 'Press **Download the plugin**, then add it in WordPress under Plugins → Add New → Upload.',
              at: 'press:Download the plugin',
              hold: true,
            }
          : {
              do: `Press **Copy**, and put it where the lines on this screen say for ${name}. Then publish your site.`,
              at: 'press:Copy',
              near: 'Add it yourself',
            },
      ],
      then: 'Open your own site once. The visit shows on the Live globe.',
      who: 'admin',
    }),
  ),
  {
    id: 'own-address',
    area: 'Start',
    title: 'How do I stop ad blockers hiding visitors?',
    gives: 'RankTape runs through your own domain, so fewer visits are missed.',
    words: 'ad blocker adblock missing visitors custom tracking domain proxy cname dns first party',
    way: [...SETTINGS, 'Install'],
    open: settings('install'),
    steps: [
      {
        do: 'Press **Stop ad blockers hiding visitors** and follow the two steps it shows.',
        at: 'press:Stop ad blockers hiding visitors',
      },
    ],
    then: 'It turns green when your domain answers.',
    who: 'admin',
  },
  {
    id: 'site-details',
    area: 'Start',
    title: "How do I change my website's name, time zone or currency?",
    gives: 'Days start at your midnight, and money shows in your currency.',
    words: 'timezone time zone currency rename website name settings dollars rupees',
    way: SETTINGS,
    open: settings('site'),
    steps: [
      { do: 'Change **Name** and press **Save**.', at: 'type:Name' },
      { do: 'Pick your **Time zone**.', at: 'type:Time zone' },
      { do: 'Pick your **Currency**.', at: 'type:Currency' },
    ],
    then: 'Every report uses them at once.',
    who: 'admin',
  },
  {
    id: 'leave-out',
    area: 'Start',
    title: 'How do I stop counting my own visits?',
    gives: 'Your own visits and test pages stay out of the numbers.',
    words: 'exclude ignore my own ip address internal traffic filter myself localhost staging pages',
    way: SETTINGS,
    open: settings('site'),
    steps: [
      { do: 'Press **What to count**.', at: 'press:What to count' },
      {
        do: 'Put your address in **Ignore these IP addresses**, or pages in **Ignore these pages**.',
        at: 'type:Ignore these IP addresses',
      },
      { do: 'Press **Save**.', at: 'press:Save', hold: true },
    ],
    then: 'From now on they are not counted. Older visits stay.',
    who: 'admin',
  },
  {
    id: 'move-website',
    area: 'Start',
    title: 'How do I move my website to my own server, or back?',
    gives: 'Every visit, sale, customer, link and goal goes along, and nothing counts twice.',
    words:
      'self-host self host own server migrate migration take data along bring data here switch cloud backup everything leave',
    way: SETTINGS,
    open: settings('site'),
    steps: [
      { do: 'Under Website, press **Move**.', at: 'press:Move' },
      { do: 'Press **Make the link**. It works for a day.', at: 'press:Make the link', hold: true },
      {
        do: 'In the other RankTape, add the same website, open **Move** there, press **Bring it here** and paste the link.',
        at: 'press:Bring it here',
      },
    ],
    then: 'A line fills while it comes. Connect Google and payments there once more, and put its tag on your website.',
    who: 'owner',
  },
  {
    id: 'delete-website',
    area: 'Start',
    title: 'How do I delete a website?',
    gives: 'The website and all its numbers are gone for good.',
    words: 'remove site erase delete website data',
    way: SETTINGS,
    open: settings('site'),
    steps: [
      {
        do: 'At the bottom, press **Delete website**. It asks you once more before anything goes.',
        at: 'press:Delete website',
        hold: true,
      },
    ],
    then: 'Its data leaves within the hour. Only you can do this, never an AI.',
    who: 'admin',
  },
  {
    id: 'all-websites',
    area: 'Start',
    title: 'How do I see all my websites together?',
    gives: 'One row for each website, and which one needs you.',
    words: 'all my websites switch website change site list agency clients overview every site',
    way: ['Dashboard'],
    open: '',
    steps: [
      {
        do: 'Press the RankTape mark at the top left (**All your websites**). Press a website to open it.',
        at: 'press:All your websites',
        phone: { do: 'Press your website’s name at the top, then **All websites**.', at: 'mark:site' },
      },
    ],
    then: 'Each website shows its visitors and what needs you today.',
  },

  // Read your numbers
  {
    id: 'dashboard',
    area: 'Read your numbers',
    title: 'How do I read the dashboard?',
    gives: 'Your domain, visitors, Google, AI and money in one look, and what to fix first.',
    words: 'dashboard home overview what does this mean numbers visitors revenue bounce left right away explain',
    way: ['Dashboard'],
    open: '',
    steps: [
      {
        do: 'Press a number at the top, like **Domain**, to see its days. Press it again, and its own screen opens.',
        at: 'press:Domain',
      },
      {
        do: 'Under the picture stands what we noticed. Press one: it says why, and your AI can fix it.',
        at: 'mark:noticed',
      },
    ],
    then: 'Green with a plus is more than before. Red with a minus is less.',
  },
  {
    id: 'search',
    area: 'Read your numbers',
    title: 'How do I find something in RankTape?',
    gives: 'Any page, number or setting, in your own words, spelling mistakes too.',
    words: 'search find where is look for menu shortcut command k keyboard lost cannot find magnifier icon',
    way: ['Dashboard'],
    open: '',
    steps: [
      { do: 'Press **Search**, the magnifier at the top right. On a keyboard, press **/**.', at: 'press:Search' },
      { do: 'Say what you want, like **visitors from India yesterday**.', at: 'type:Search RankTape' },
    ],
    then: 'Enter opens the first one.',
  },
  {
    id: 'change-dates',
    area: 'Read your numbers',
    title: 'How do I change the dates?',
    gives: 'The same page for any days you want.',
    words: 'date range period last week month yesterday custom dates compare calendar',
    way: ['Dashboard'],
    open: '',
    steps: [
      {
        do: 'Press a letter: **W** is the last 7 days, **M** the last 30 days, **Y** the last 12 months.',
        at: 'press:Last 30 days',
      },
      {
        do: 'The calendar beside them (**Other dates**) has every other choice, and your own two dates.',
        at: 'press:Other dates',
      },
    ],
    then: 'Every number changes to those days, and its sign says more or less than the days before. On other screens the dates stand at the top right.',
  },
  {
    id: 'old-line',
    area: 'Read your numbers',
    title: 'How do I see the visits from before RankTape?',
    gives: 'What Google Analytics or your old tool counted, as a grey line on the same chart.',
    words: 'google analytics history past visits old data before previous tool compare grey line chart',
    way: ['Dashboard'],
    open: '',
    steps: [
      { do: 'Press **Y**, for the last 12 months.', at: 'press:Last 12 months' },
      {
        do: 'The grey line is theirs. Press the tool’s name, like **Google Analytics**, to take it off or put it on.',
        at: 'press:Google Analytics',
      },
    ],
    then: 'The blue line is yours, and the two are never added together. No name there? Press Visitors. Still none? Connect Google, or bring your old tool’s file.',
  },
  {
    id: 'live',
    area: 'Read your numbers',
    title: 'How do I see who is on my site right now?',
    gives: 'A globe with everybody who is on your site this moment.',
    words: 'live visitors realtime real time now online globe map currently',
    way: ['Live'],
    open: 'view=live',
    steps: [
      { do: 'Press **Live** at the top.', at: 'press:Live', here: true },
      { do: 'Everybody **online now** is a face on the globe. Press one to see that visit.', at: 'see:online now' },
    ],
    then: 'Somebody new comes down from space and lands where they are; whoever leaves goes back up. Press a name on the card, like a country, to keep only those people.',
  },
  {
    id: 'earth-screen',
    area: 'Read your numbers',
    title: 'How do I put my live Earth on the whole screen?',
    gives: 'Your live Earth and the people on it, among the real stars. Made to be left on.',
    words: 'full screen fullscreen wallpaper screensaver tv office display earth globe stars space ambient',
    way: ['Live'],
    open: 'view=live',
    steps: [
      { do: 'Press **Live** at the top.', at: 'press:Live', here: true },
      { do: 'Press **Full screen**, at the bottom right.', at: 'press:Full screen' },
    ],
    then: 'Everybody online stays on it, and every new visitor lands where they are. The screen stays on. Press Esc, or touch the screen, to come back.',
  },
  {
    id: 'earth-picture',
    area: 'Alerts and reports',
    title: 'How do I post my live visitors as a story?',
    gives: 'A picture of your Earth with everybody who is here now, sized for a story or a post.',
    words: 'share picture image instagram story post x linkedin earth globe visitors download social',
    way: ['Live'],
    open: 'view=live',
    steps: [
      { do: 'Press **Live** at the top.', at: 'press:Live', here: true },
      { do: 'Press **Make a picture to post**, at the bottom right.', at: 'press:Make a picture to post' },
      { do: 'Pick **Story**.', at: 'press:Story' },
    ],
    then: 'Press Share on a phone, or Download on a computer. The faces are drawings: nobody’s real picture, name or address is in it.',
  },
  {
    id: 'page-clicks',
    area: 'Read your numbers',
    title: 'How do I see what people click on a page?',
    gives: 'Your page with every click on it, and why people leave.',
    words: 'heatmap heat map clicks where people click page watch why they leave',
    way: ['Live', 'Pages'],
    open: 'view=watch',
    steps: [
      { do: 'Press the page you want in this list.', at: 'mark:pages' },
      { do: 'Switch between **Clicks** and Heat.', at: 'press:Clicks' },
      { do: 'Read **Why they leave** under the page.', at: 'see:Why they leave' },
    ],
    then: 'The most clicked things are numbered on your own page.',
  },
  {
    id: 'sources',
    area: 'Read your numbers',
    title: 'How do I see where my visitors come from?',
    gives: 'Each source with its visitors and the money it brought.',
    words: 'traffic sources referrers referral channels google reddit twitter x direct where from',
    way: ['Sources'],
    open: 'view=sources',
    steps: [
      { do: 'Press a source to see only that one.', at: 'mark:sources' },
      { do: 'Press **Earning** to see only the ones that brought sales.', at: 'press:Earning' },
    ],
    then: 'Press any row to see the people behind it.',
  },
  {
    id: 'tracked-link',
    area: 'Read your numbers',
    title: 'How do I make a link I can count?',
    gives: 'A short link that shows how many clicks and sales one post brought.',
    words: 'utm campaign link short link qr code tracked link newsletter post reddit instagram bio builder',
    way: ['Sources', 'Tracked links'],
    open: 'view=links',
    steps: [
      {
        do: 'Say where you will share it in the box under **Where will you share it?**',
        at: 'type:Describe where you will share the link',
      },
      { do: 'Or press the wheel, **Make one by hand**, to fill in each part yourself.', at: 'press:Make one by hand' },
      { do: 'Press **Create link**, and share the short link.', at: 'press:Create link', hold: true },
    ],
    then: 'Its clicks show under **Your links** the moment somebody opens it.',
  },
  {
    id: 'ai-visitors',
    area: 'Read your numbers',
    title: 'How do I see who ChatGPT and Claude send me?',
    gives: 'The people each AI app sent, the pages they landed on, and what they bought.',
    words: 'chatgpt claude perplexity gemini ai traffic visitors from ai llm referrals',
    way: ['AI'],
    open: 'view=ai',
    steps: [
      { do: 'Look under **AI platforms**, and press one, like ChatGPT, to see its people.', at: 'see:AI platforms' },
    ],
    then: 'Under it: the pages AI sends people to.',
  },
  {
    id: 'ai-crawls',
    area: 'Read your numbers',
    title: 'How do I see which AI bots read my site?',
    gives: 'Every read by ChatGPT, Claude, Google and others, day by day.',
    words: 'gptbot claudebot crawler bots ai crawl reads robots reading read my pages',
    way: ['AI', 'AI crawls'],
    open: 'view=crawls',
    steps: [
      { do: 'Press **AI crawls**.', at: 'press:AI crawls', here: true },
      { do: '**Who reads you** names each company and what it reads for.', at: 'see:Who reads you' },
    ],
    then: 'Pages AI asked for that you don’t have are listed too.',
  },
  {
    id: 'visits',
    area: 'Read your numbers',
    title: 'How do I see one visitor and what they did?',
    gives: 'Every visit, page by page, with where it came from.',
    words: 'visitor visited my site visit today session user people list individual follow journey who bought',
    way: ['People'],
    open: 'view=visitors',
    steps: [
      {
        do: 'Press a visit in the list to open it. **Bought** shows only buyers.',
        at: 'press:Bought',
        phone: {
          do: 'Press a visit in the list to open it. **Everyone** changes who is in it, like only buyers.',
          at: 'press:Everyone',
          hold: true,
        },
      },
      { do: 'Press **Filter** to choose a country, a source or a page.', at: 'press:Filter' },
    ],
    then: 'Visitors have no names, unless your own site sends them.',
  },
  {
    id: 'new-people',
    area: 'Read your numbers',
    title: 'How do I see what brought each new user?',
    gives: 'New sign-ups and buyers, each with the place they came from.',
    words: 'onboarded new users signups attribution which post brought',
    way: ['People', 'Onboarded'],
    open: 'view=onboarded',
    steps: [
      { do: 'Press **Onboarded**.', at: 'press:Onboarded', here: true },
      {
        do: '**New people** counts them by where they came from. Under it, each row is one person.',
        at: 'see:New people',
      },
    ],
    then: 'Press a person to see their first visit.',
  },
  {
    id: 'paths',
    area: 'Read your numbers',
    title: 'How do I see the paths people take on my site?',
    gives: 'Which page leads to which, from the first to the last.',
    words: 'paths journey flow next page user flow navigation',
    way: ['People', 'Paths'],
    open: 'view=journeys',
    steps: [
      { do: 'Press **Paths**.', at: 'press:Paths', here: true },
      { do: '**Most common paths** lists the ways people really take.', at: 'see:Most common paths' },
    ],
    then: 'Press a page to start from it.',
  },
  {
    id: 'behaviour',
    area: 'Read your numbers',
    title: 'How do I see where people get stuck?',
    gives: 'Angry clicks, clicks that do nothing, errors and slow pages.',
    words:
      'behavior behaviour rage clicks dead clicks errors stuck frustrated hesitation slow why people leave leaving quit frustrated',
    way: ['People', 'Behavior'],
    open: 'view=behaviour',
    steps: [
      { do: 'Press **Behavior**.', at: 'press:Behavior', here: true },
      { do: '**Where people struggle** lists the exact buttons.', at: 'see:Where people struggle' },
    ],
    then: 'Press one to see the visits it happened in.',
  },
  {
    id: 'retention',
    area: 'Read your numbers',
    title: 'How do I see if people come back?',
    gives: 'For each week of new people, how many returned in the weeks after.',
    words: 'retention cohort returning visitors come back loyalty weeks',
    way: ['People', 'Retention'],
    open: 'view=retention',
    steps: [
      { do: 'Press **Retention**.', at: 'press:Retention', here: true },
      {
        do: 'Choose how many weeks, like **12 weeks**.',
        at: 'press:12 weeks',
        phone: { do: 'Choose how many weeks, like **8w**.', at: 'press:8w' },
      },
    ],
    then: 'Each row is one week of new people.',
  },

  // Money
  {
    id: 'connect-payment',
    area: 'Money',
    title: 'How do I connect my payments?',
    gives: 'Every sale shows by itself, with the visit and the source that brought it.',
    words:
      'connect payment payments stripe razorpay paddle lemon squeezy polar dodo cashfree shopify woocommerce revenue sales checkout webhook',
    way: [...CONNECTIONS, 'Payments'],
    open: settings('payments'),
    steps: [
      { do: 'Press the company you take payments with, like **Razorpay**.', at: 'press:Razorpay' },
      {
        do: 'Press **Connect Razorpay**. The next lines on the screen are made for your company.',
        at: 'press:Connect Razorpay',
      },
      {
        do: 'Press **Copy** and give your payment company this address. **Open Razorpay** takes you there.',
        at: 'press:Copy',
      },
    ],
    then: 'Your next sale shows under Money, with where the buyer came from.',
    who: 'admin',
  },
  {
    id: 'connect-razorpay',
    area: 'Money',
    title: 'How do I connect Razorpay?',
    gives: 'Every Razorpay sale shows here by itself, with the visit and the source that brought it.',
    words: 'razorpay payment payments webhook sales revenue checkout connect integrate india upi',
    way: [...CONNECTIONS, 'Payments'],
    open: settings('payments'),
    steps: [
      { do: 'Press **Razorpay**.', at: 'press:Razorpay' },
      { do: 'Press **Connect Razorpay**.', at: 'press:Connect Razorpay' },
      { do: 'Start in **Test mode**. Later do the same once more in Live mode.', at: 'press:Test mode' },
      {
        do: 'Press **Open Razorpay**. There: Accounts & Settings → Webhooks → + Add New Webhook.',
        at: 'press:Open Razorpay',
        hold: true,
      },
      {
        do: 'Fill its form with the lines shown here: press **Copy** beside each one. Then press Create Webhook in Razorpay.',
        at: 'press:Copy',
      },
    ],
    then: 'Pay once on your site with the test card shown. It appears here the second it arrives, and never counts as a sale.',
    who: 'admin',
  },
  ...PAY.map(payGuide),
  {
    id: 'connect-woocommerce',
    area: 'Money',
    title: 'How do I connect WooCommerce?',
    gives: 'Every order in your store shows here by itself, with what brought it.',
    words: 'woocommerce wordpress store payment payments sales connect shop',
    way: [...CONNECTIONS, 'Payments'],
    open: settings('payments'),
    steps: [
      { do: 'Press **WooCommerce**.', at: 'press:WooCommerce' },
      {
        do: "Type **Your store's address** and press Connect. Your store asks you to approve RankTape: press Approve.",
        at: "type:Your store's address",
      },
    ],
    then: 'You come back here connected. There is nothing to copy.',
    who: 'admin',
  },
  {
    id: 'connect-own-payments',
    area: 'Money',
    title: 'How do I send sales from my own backend?',
    gives: 'Any payment your own server knows of, counted like the others.',
    words: 'api custom payment backend server own checkout curl send sale manual paypal other provider',
    way: [...CONNECTIONS, 'Payments'],
    open: settings('payments'),
    steps: [
      { do: 'Press **Your own backend**.', at: 'press:Your own backend' },
      {
        do: 'Press **Copy**, and send it from your server after each payment. The key comes from Connect AI, New key.',
        at: 'press:Copy',
      },
    ],
    then: 'The sale shows under Money the moment it is sent.',
    who: 'admin',
  },
  {
    id: 'revenue',
    area: 'Money',
    title: 'How do I see what I earned and what brought it?',
    gives: 'Sales over time, by source, and your best customers.',
    words: 'revenue money sales earned income by source payments mrr refunds',
    way: ['Money'],
    open: 'view=revenue',
    steps: [
      { do: 'Press **Money** at the top.', at: 'press:Money', here: true },
      { do: '**Where it came from** shows which places brought money.', at: 'see:Where it came from' },
    ],
    then: 'Press a source to see its buyers.',
  },
  {
    id: 'funnel',
    area: 'Money',
    title: 'How do I see where people stop before buying?',
    gives: 'Each step to a sale, and how many stopped there.',
    words: 'funnel conversion drop off steps checkout signup where people stop',
    way: ['Money', 'Funnels'],
    open: 'view=funnels',
    steps: [
      { do: 'Press **Funnels**. **To the money** is made for you.', at: 'press:To the money' },
      { do: 'For one of your own press **New**, and choose the steps.', at: 'press:New' },
      { do: 'Give it a **Name** and press Save.', at: 'type:Name' },
    ],
    then: 'Press a “stopped” number to see those visits.',
  },
  {
    id: 'goal',
    area: 'Money',
    title: 'How do I count sign-ups or another goal?',
    gives: 'Any action or page counted, with what brought the people who did it.',
    words: 'goal goals conversion signup sign-up event track download button count',
    way: ['Money', 'Goals'],
    open: 'view=goals',
    steps: [
      { do: 'Press **New goal**.', at: 'press:New goal' },
      { do: 'Choose **Someone opens a page** or “Someone does something”.', at: 'press:Someone opens a page' },
      { do: 'Say which one, and press **Create goal**.', at: 'press:Create goal', hold: true },
    ],
    then: 'It counts from your first day, not from today.',
    who: 'admin',
  },

  // Your AI
  {
    id: 'connect-ai',
    area: 'Your AI',
    title: 'How do I connect Claude, ChatGPT or Grok Build?',
    gives: 'Ask your AI about your site, and it answers from your real numbers.',
    words: 'mcp connector connect ai claude chatgpt cursor vs code codex gemini lovable windsurf server address url',
    way: [...CONNECTIONS, 'Connect AI'],
    open: settings('ai'),
    steps: [
      { do: 'Press the AI you use, like **Claude**.', at: 'press:Claude' },
      {
        do: 'Press **Add to Claude** and follow the line under the button. Another AI has its own button here.',
        at: 'press:Add to Claude',
        hold: true,
      },
    ],
    then: 'Ask it “How did my website do this week?”',
  },
  {
    id: 'api-key',
    area: 'Your AI',
    title: 'How do I make a key for the command line or a script?',
    gives: 'A key that lets one computer or script in, and nothing else.',
    words: 'api key token cli terminal secret script access create key',
    way: [...CONNECTIONS, 'Connect AI'],
    open: settings('ai'),
    steps: [
      { do: 'Under **Keys**, press **New key**.', at: 'press:New key' },
      { do: 'Give it a name, and choose **Read only** unless it must change things.', at: 'press:Read only' },
      { do: 'Press **Create key** and copy it. It is shown once.', at: 'press:Create key', hold: true },
    ],
    then: 'Never paste a key in a chat. Remove it here any time.',
    who: 'admin',
  },
  {
    id: 'your-ai',
    area: 'Your AI',
    title: 'How do I see what my AI did?',
    gives: 'Everything a connected AI looked at or changed, as it happens.',
    words: 'agent activity log what did ai do history message your ai',
    way: ['Grow', 'Track', 'Your AI'],
    open: grow('agent'),
    steps: [
      { do: '**Last job** says what it did, newest first. Press a line to see the whole of it.', at: 'see:Last job' },
      { do: 'Leave it a job under **Notes**. It reads it the next time it connects.', at: 'type:Message your agent' },
    ],
    then: 'A running AI shows live.',
  },

  // Grow
  {
    id: 'what-next',
    area: 'Grow',
    title: 'What should I do first to get more visitors?',
    gives: 'One job, why it comes first, and how to do it.',
    words: 'start grow next step what to do next should i do seo more traffic first job begin',
    way: ['Grow'],
    open: grow('setup'),
    steps: [
      { do: 'Press **Grow** at the top. The first box is your one job.', at: 'press:Grow', here: true },
      { do: '**Your loop** shows which part of the work you are in.', at: 'see:Your loop' },
    ],
    then: 'The first box is your one job. When it is done, the next one takes its place.',
  },
  {
    id: 'this-week',
    area: 'Grow',
    title: 'How do I do my weekly check?',
    gives: 'Eight questions answered from your own numbers, and one job for the week.',
    words: 'weekly review week report this week google update did google move',
    way: ['Grow', 'This week'],
    open: grow('week'),
    steps: [
      { do: 'Press **This week**.', at: 'press:This week', here: true },
      {
        do: 'Press a question, like **Do the AI apps name you?**, to see its answer.',
        at: 'press:Do the AI apps name you?',
      },
    ],
    then: 'Under the questions is one job for the week. Its dark button gives it to your AI.',
  },
  {
    id: 'connect-google',
    area: 'Grow',
    title: 'How do I connect Google Search Console?',
    gives: 'What people search to find you, your places on Google, and pages Google leaves out.',
    words: 'google search console gsc connect searches keywords clicks impressions index',
    way: ['Grow', 'Set up', 'Connect'],
    open: grow('connect'),
    steps: [
      {
        do: 'Under **Get found on Google and Bing**, press **Search Console** and choose your Google account.',
        at: 'press:Search Console',
      },
    ],
    then: 'Your searches show in a minute or two. RankTape only reads; press Disconnect any time.',
    who: 'admin',
  },
  {
    id: 'add-to-google',
    area: 'Grow',
    title: 'My site is not on Google yet. How do I add it?',
    gives: 'Your site in Google Search Console, made for you, and Google holding the list of your pages.',
    words:
      'new website submit site to google get on google not on google show up not found verify verification meta tag html file dns prove ownership yet',
    way: ['Grow', 'Set up', 'Connect'],
    open: grow('connect'),
    steps: [
      {
        do: 'Under **Get found on Google and Bing**, press Add to Google and choose your Google account.',
        at: 'see:Get found on Google and Bing',
      },
      {
        do: 'Google asks for one line on your site. RankTape shows it, with three steps for the tool you built with. Or press Let my AI add it.',
      },
    ],
    then: 'RankTape looks for the line every few minutes and does the rest with Google by itself.',
    who: 'admin',
  },
  {
    id: 'connect-vercel',
    area: 'Grow',
    title: 'How do I connect Vercel?',
    gives: 'Every release on your traffic chart, so you see what it did.',
    words: 'vercel deploy release github connect deployments',
    way: ['Grow', 'Set up', 'Connect'],
    open: grow('connect'),
    steps: [{ do: 'Press Connect beside **Vercel**, and say yes on Vercel’s page.', at: 'see:Vercel' }],
    then: 'The next release is marked by itself.',
    who: 'admin',
  },
  {
    id: 'old-numbers',
    area: 'Grow',
    title: 'How do I bring my old numbers from Plausible, Umami, Fathom or Matomo?',
    gives: 'Your past visits on the same chart as your new ones.',
    words: 'import migrate switch move history old data previous analytics tool plausible umami fathom matomo',
    way: ['Grow', 'Set up', 'Connect'],
    open: grow('connect'),
    steps: [
      { do: 'Press **Your old numbers**.', at: 'press:Your old numbers' },
      { do: 'Press the tool you had, like **Plausible**. Three lines say where its file is.', at: 'press:Plausible' },
      {
        do: 'Got the file? **Drop the file here, or choose it**.',
        at: 'press:Drop the file here, or choose it',
        hold: true,
        phone: { do: 'Got the file? **Choose the file**.', at: 'press:Choose the file' },
      },
    ],
    then: 'You see its days first. Press Put them on my chart, and they stand there as a grey line. Remove takes them away.',
    who: 'owner',
  },
  {
    id: 'other-tools',
    area: 'Grow',
    title: 'How do I connect PostHog or Semrush?',
    gives: 'What you already have there, beside your RankTape numbers.',
    words: 'posthog semrush import other tools integrations connect',
    way: [...CONNECTIONS, 'Other tools'],
    open: settings('tools'),
    steps: [{ do: 'Press Connect under **PostHog** or Semrush and follow its two steps.', at: 'see:PostHog' }],
    then: 'It shows a green dot when it works.',
    who: 'admin',
  },
  {
    id: 'google-pages',
    area: 'Grow',
    title: 'How do I see which pages Google has?',
    gives: 'Every page of yours: in Google, waiting, or left out, and why.',
    words: 'index indexed pages google not indexed coverage missing sitemap',
    way: ['Grow', 'Set up', 'Pages'],
    open: grow('google'),
    steps: [
      { do: 'Each square is a page. Press one to see what Google says.', at: 'mark:page-squares' },
      { do: '**Held back** says what keeps the others out, and what to fix.', at: 'see:Held back' },
    ],
    then: 'A page can take days to be read again.',
  },
  {
    id: 'ask-google',
    area: 'Grow',
    title: 'How do I ask Google to index a page?',
    gives: 'The pages worth asking for today, each one press away from Google’s own button.',
    words: 'request indexing index my page faster submit url google not indexed inspect new page crawl',
    way: ['Grow', 'Set up', 'Pages'],
    open: grow('google'),
    steps: [
      {
        do: 'Under **Ask Google today**, press **Ask** beside a page. Google opens on it.',
        at: 'press:Ask',
        hold: true,
      },
      { do: 'On Google’s page, press Request indexing. Only you can: Google gives apps no way to do it.' },
    ],
    then: 'RankTape writes it down, and says when Google came and whether it kept the page.',
    who: 'admin',
  },
  {
    id: 'ai-doors',
    area: 'Grow',
    title: 'How do I let ChatGPT and Claude read my site?',
    gives: 'Which AIs your site lets in, and how to open a closed door.',
    words: 'robots.txt gptbot allow block ai crawlers doors access llms.txt',
    way: ['Grow', 'Set up', 'AI doors'],
    open: grow('ai'),
    steps: [{ do: 'A closed door is named here. Press the button that gives the fix to your AI.', at: 'mark:to-ai' }],
    then: 'After you publish, look again: the door shows open.',
  },
  {
    id: 'ai-checkout',
    area: 'Grow',
    title: 'Can an AI buy from my site?',
    gives: 'The five steps an AI takes to buy, and the one that stops it.',
    words: 'ai checkout agent buy purchase shopping test',
    way: ['Grow', 'Set up', 'AI checkout'],
    open: grow('checkout'),
    steps: [{ do: 'Read the five steps, from **Door** to Checkout. A red one stops an AI.', at: 'press:Door' }],
    then: 'Fix it, then press Test again.',
  },
  {
    id: 'site-check',
    area: 'Grow',
    title: 'How do I find what is broken on my site?',
    gives: 'Broken links, missing titles and slow pages, the most valuable first.',
    words: 'seo audit site check broken links errors health score warnings titles site speed slow 404 missing pages',
    way: ['Grow', 'Set up', 'Site check'],
    open: 'view=audit',
    steps: [
      {
        do: 'The first time, press **Check my site** and let it finish. Then, under **What to fix**, press a line to see its pages and how to fix it. The most valuable stands first.',
        at: 'see:What to fix',
      },
    ],
    then: 'It looks again every week by itself.',
  },
  {
    id: 'see-live',
    area: 'Grow',
    title: 'How do I see the real Google page and the real ChatGPT answer for a search?',
    gives: 'Both, side by side, as your customer sees them, with your place marked and what gets you higher.',
    words:
      'see it live google search result page serp chatgpt answer real now browser where do i stand rank for my name any keyword look what does google show say',
    way: ['Grow', 'Research', 'See it live'],
    open: grow('look'),
    steps: [
      { do: 'Write what a customer would write in **Any search**.', at: 'type:Any search' },
      { do: 'Press **Look**. Google comes first, then ChatGPT.', at: 'press:Look', hold: true },
      { do: '**How to get there** says what to do, the surest first.', at: 'see:How to get there' },
    ],
    then: 'Press the same search again another day to see it move.',
  },
  {
    id: 'open-spots',
    area: 'Grow',
    title: 'Which page should I make next?',
    gives: 'Searches people really type that few websites have a page for.',
    words:
      'open spots keyword gap low competition keywords content ideas what page next room not targeting blog topics what should i write',
    way: ['Grow', 'Research', 'Open spots'],
    open: grow('spots'),
    steps: [
      { do: 'Each dot is a website with that page. **The ring is room for yours.**', at: 'see:with room for you' },
      { do: 'Selling something else too? Write it in **What do you sell?**', at: 'type:What do you sell?' },
      { do: 'Press a search, then **Give it to my AI**.', at: 'see:People type these' },
    ],
    then: 'Make one page at a time, for a customer you know something true about.',
  },
  {
    id: 'rivals',
    area: 'Grow',
    title: 'How do I see what my rivals are found for?',
    gives: 'Searches where they are found and you are not.',
    words: 'competitors rivals keywords gap compare race competitor analysis',
    way: ['Grow', 'Research', 'Rivals'],
    open: grow('rivals'),
    steps: [
      { do: "Press **They're found, you're not**.", at: "press:They're found, you're not" },
      { do: 'Start with the first line under **Search by search**.', at: 'see:Search by search' },
    ],
    then: 'Take one of **Your three moves** to your AI. Four weeks later this screen says what came of it.',
  },
  {
    id: 'rewind',
    area: 'Grow',
    title: 'What did my rivals have when they were as new as me?',
    gives: 'Their first pages at your age, and what your own first page still leaves out.',
    words: 'rewind history archive rivals at my age old version',
    way: ['Grow', 'Research', 'Rewind'],
    open: grow('rewind'),
    steps: [{ do: '**Answer next** lists the questions your first page leaves open.', at: 'see:Answer next' }],
    then: 'Each answer you add moves you along the stairs.',
  },
  {
    id: 'ai-answers',
    area: 'Grow',
    title: 'How do I see if ChatGPT names my product?',
    gives: 'What AI apps say when buyers ask, day by day.',
    words: 'ai answers mentions chatgpt not showing recommend recommends brand visibility geo aeo watch question',
    way: ['Grow', 'Research', 'AI answers'],
    open: grow('answers'),
    steps: [
      { do: '**Buyers ask** lists the questions and who gets named.', at: 'see:Buyers ask' },
      {
        do: 'Press the eye (**Watch**) beside a question to have it asked again and again.',
        at: 'press:Watch',
        hold: true,
        phone: { do: 'Press a question, then the eye in it, to have it asked again and again.', at: 'see:Buyers ask' },
      },
    ],
    then: '**Would AI use your words?** tests one page against others.',
  },
  {
    id: 'keywords',
    area: 'Grow',
    title: 'How do I find words people search for?',
    gives: 'Real searches around an idea, with how many people type them.',
    words: 'keyword research ideas search volume words follow look up',
    way: ['Grow', 'Research', 'Keywords'],
    open: grow('keywords'),
    steps: [
      { do: 'Type an idea in **An idea to look up**.', at: 'type:An idea to look up' },
      { do: 'Press **Look up**.', at: 'press:Look up', hold: true },
      { do: 'The searches you follow stand behind **Following**, with your place.', at: 'press:Following' },
    ],
    then: 'What you follow is read by itself from then on.',
  },
  {
    id: 'unanswered',
    area: 'Grow',
    title: 'How do I find questions nobody has answered?',
    gives: 'What people ask, and no page on Google really says.',
    words: 'unanswered questions content gap holes nobody answers what to write topics ideas',
    way: ['Grow', 'Research', 'Keywords'],
    open: grow('keywords'),
    steps: [
      {
        do: '**What nobody answers** lists them. The button beside it has your AI look for more.',
        at: 'see:What nobody answers',
      },
    ],
    then: 'Press a question to see which facts are missing.',
  },
  {
    id: 'searches',
    area: 'Grow',
    title: 'How do I see the searches Google shows me for?',
    gives: 'All of them, and buttons that keep only the useful ones.',
    words: 'google searches queries impressions almost page one sieve filter long questions',
    way: ['Grow', 'Research', 'Searches'],
    open: grow('searches'),
    steps: [{ do: 'Press **Almost on page one**. These need the least work.', at: 'press:Almost on page one' }],
    then: 'Or say what you want in the box, like “long questions nobody clicks”.',
  },
  {
    id: 'links',
    area: 'Grow',
    title: 'How do I find websites that should link to me?',
    gives: 'Places that link to your rivals and not to you, the best first.',
    words: 'backlinks link building outreach directories who links places mention',
    way: ['Grow', 'Research', 'Links'],
    open: grow('links'),
    steps: [
      {
        do: 'Start with **Write to these first**. Press one to see why it fits and what to write.',
        at: 'see:Write to these first',
      },
    ],
    then: 'A link you earn is found by itself.',
  },
  {
    id: 'your-name',
    area: 'Grow',
    title: 'How do I see what comes up for my name?',
    gives: 'Whether Google finds you by name, and the wrong spellings people use.',
    words: 'brand name search misspelling name taken domain handles',
    way: ['Grow', 'Set up', 'Your name'],
    open: grow('name'),
    steps: [
      {
        do: 'Press a spelling to see who comes up. Then press the button that gives the fix to your AI.',
        at: 'mark:to-ai',
      },
    ],
    then: 'It is looked at again every week.',
  },
  {
    id: 'idea',
    area: 'Grow',
    title: 'How do I check if my idea is any good?',
    gives: 'Six honest questions, and what your numbers already say.',
    words: 'idea check validate product market fit questions',
    way: ['Grow', 'Set up', 'Idea check'],
    open: grow('idea'),
    steps: [
      {
        do: 'Start with question 1 and write one honest line in it.',
        at: 'see:1 Would anyone be upset if it vanished?',
      },
    ],
    then: 'Only your team can read what you write.',
  },
  {
    id: 'google-clicks',
    area: 'Grow',
    title: 'How do I see my clicks from Google?',
    gives: 'Clicks, times shown and your place, and why they changed.',
    words: 'google clicks impressions position ctr search console report top searches',
    way: ['Grow', 'Research', 'Google'],
    open: 'view=seo',
    steps: [
      { do: 'The first line says why clicks changed. Further down, **Top** lists each search.', at: 'press:Top' },
    ],
    then: 'Google counts the last two days late.',
  },
  {
    id: 'traffic',
    area: 'Grow',
    title: 'How do I see what search brings me?',
    gives: 'Visits from search and AI, and the page where each one stops.',
    words: 'traffic organic search visits plan pages stop',
    way: ['Grow', 'Track', 'Traffic'],
    open: grow('traffic'),
    steps: [
      { do: '**What to do** lists the jobs, the quickest win first.', at: 'see:What to do' },
      { do: '**Where pages stop** shows how far each page got.', at: 'see:Where pages stop' },
    ],
    then: 'Press a job to see how.',
  },
  {
    id: 'domain-performance',
    area: 'Grow',
    title: 'What is my Domain Performance?',
    gives: 'How many people your domain brings by itself, as one number.',
    words: 'dp domain performance score number badge readme growing growth',
    way: ['Grow', 'Track', 'Domain'],
    open: grow('domain'),
    steps: [
      {
        do: '**Domain Performance** is the number at the top. 10 people in 28 days are 10, 100 are 20, 1,000 are 30.',
        at: 'see:Domain Performance',
      },
      { do: 'Press **Show your number** to put it on your own site or README.', at: 'press:Show your number' },
    ],
    then: 'Three points more is twice as many people.',
  },
  {
    id: 'domain',
    area: 'Grow',
    title: 'How do I see how strong my domain is?',
    gives: 'Your place among 126 million websites, and the links that would move it.',
    words: 'domain authority rating dr da strength backlinks rank',
    way: ['Grow', 'Track', 'Domain'],
    open: grow('domain'),
    steps: [
      { do: '**Get these next** lists the links that would help most.', at: 'see:Get these next' },
      { do: '**Who makes you strong** shows the ones you have.', at: 'see:Who makes you strong' },
    ],
    then: 'New links are found by themselves.',
  },
  {
    id: 'rankings',
    area: 'Grow',
    title: 'How do I follow my place on Google?',
    gives: 'Your place for each search you choose, over time.',
    words: 'rank tracker rankings position follow keyword place google',
    way: ['Grow', 'Track', 'Rankings'],
    open: grow('rankings'),
    steps: [{ do: 'Type a search in **Follow a search**, and press the plus.', at: 'type:A search to follow' }],
    then: 'Your place shows in seconds, and is read again every week.',
  },
  {
    id: 'fixes',
    area: 'Grow',
    title: 'How do I know what to change first?',
    gives: 'Every fix in order, each with why and how long it takes.',
    words: 'fixes what to change improve seo to-do list priorities',
    way: ['Grow', 'Track', 'Fixes'],
    open: grow('fixes'),
    steps: [
      { do: '**Do this first** is the one to take. Its dark button gives it to your AI.', at: 'see:Do this first' },
    ],
    then: 'A fix that worked leaves the list by itself.',
  },
  {
    id: 'before-after',
    area: 'Grow',
    title: 'How do I see if a change worked?',
    gives: 'The days before and after each release, side by side.',
    words:
      'before after previous now compare release deploy new version vercel github push graph chart results what worked did it work did it help what changed impact',
    way: ['Grow', 'Track', 'Before / after'],
    open: grow('compare'),
    steps: [
      { do: '**What each change did** lists your releases, with a verdict each.', at: 'see:What each change did' },
    ],
    then: 'The Dashboard’s chart marks each release too. It is judged after 7, 14 and 28 full days.',
  },
  {
    id: 'client-report',
    area: 'Grow',
    title: 'How do I send a client a report?',
    gives: 'One month in plain words, on a page of its own, by link.',
    words: 'client report agency monthly report share pdf white label send',
    way: ['Grow', 'Track', 'Client report'],
    open: grow('report'),
    steps: [
      { do: 'Pick the month, like **Last 28 days**.', at: 'press:Last 28 days' },
      { do: 'Leave out what the client shouldn’t see, and add your own words.', at: 'see:What we did' },
      { do: 'Press **Copy the link** and send it.', at: 'press:Copy the link', hold: true },
    ],
    then: 'You are told when they open or answer it.',
    who: 'admin',
  },
  {
    id: 'campaign',
    area: 'Grow',
    title: 'How do I follow a campaign?',
    gives: 'One goal, the links and places that serve it, and one result.',
    words: 'campaign launch marketing goal target track',
    way: ['Grow', 'Track', 'Campaigns'],
    open: grow('campaigns'),
    steps: [
      { do: 'Press **Start a campaign**.', at: 'press:Start a campaign' },
      { do: 'Say the goal in a few words, and pick what belongs to it.', at: 'type:The goal, in a few words' },
    ],
    then: 'It counts every person once, whichever door they came through.',
  },
  {
    id: 'first-links',
    area: 'Grow',
    title: 'How do I get my first links?',
    gives: '95 places that link to new websites, and which link to you already.',
    words:
      'first links backlinks backlink directories directory submit my website list my product startup new website who links listing',
    way: ['Grow', 'Track', 'Launch'],
    open: grow('launch'),
    steps: [
      {
        do: 'Each small door is a place, and a green one links to you already. Press a place in the list to see how to get in.',
        at: 'see:First links',
      },
      {
        do: 'This picture lets your AI write the words for five of them. You press submit yourself.',
        at: 'mark:to-ai',
        hold: true,
      },
    ],
    then: 'A door turns green when the place links to you. Show us the page, and we look at once.',
  },
  {
    id: 'launch',
    area: 'Grow',
    title: 'Where should I launch or post?',
    gives: 'Communities, launch sites and directories, with the rules of each.',
    words: 'launch product hunt hacker news reddit directories share promote where to post',
    way: ['Grow', 'Track', 'Launch'],
    open: grow('launch'),
    steps: [
      { do: 'Under **Where to post it**, press a place to see how to post there.', at: 'see:Where to post it' },
      { do: 'Not sure a step is allowed? Type it in **The step** and press Check.', at: 'type:The step' },
    ],
    then: 'Use the tracked link it gives you, so the post is counted.',
  },

  // Alerts and reports
  {
    id: 'alert',
    area: 'Alerts and reports',
    title: 'How do I get told when something happens?',
    gives: 'An email, Slack or Discord message for a sale, a spike or a problem.',
    words: 'alerts alert notification email slack discord telegram webhook new sale spike stopped tell me when',
    way: ['You and your settings', 'Alerts'],
    open: 'view=alerts',
    steps: [
      { do: 'Press **New alert**.', at: 'press:New alert' },
      { do: 'Pick what to tell you, like **Traffic spike**.', at: 'press:Traffic spike' },
      { do: 'Choose where it goes, and press **Create alert**.', at: 'press:Create alert', hold: true },
    ],
    then: 'Press Test beside it to get one now.',
    who: 'admin',
  },
  {
    id: 'daily-pdf',
    area: 'Alerts and reports',
    title: 'How do I get a daily or weekly report by email?',
    gives: 'Yesterday on one page every morning, or a short weekly summary.',
    words: 'daily pdf weekly email report summary morning schedule',
    way: ['You and your settings', 'Alerts'],
    open: 'view=alerts',
    steps: [
      { do: 'Press **New alert**.', at: 'press:New alert' },
      { do: 'Pick **Daily PDF**, or Report for a summary in the mail itself.', at: 'press:Daily PDF' },
      { do: 'Press **Create alert**.', at: 'press:Create alert', hold: true },
    ],
    then: 'It comes in the morning of your website’s time zone.',
    who: 'admin',
  },
  {
    id: 'notifications',
    area: 'Alerts and reports',
    title: 'How do I get notifications on this computer or phone?',
    gives: 'A small message on your screen, even when RankTape is closed.',
    words: 'push notifications browser phone desktop turn on',
    way: ['You and your settings', 'Alerts'],
    open: 'view=alerts',
    steps: [
      {
        do: 'Turn on **Notifications on this computer**, and press Allow when your browser asks.',
        at: 'see:Notifications on this computer',
      },
    ],
    then: 'Do it once on each device you use.',
  },
  {
    id: 'share-dashboard',
    area: 'Alerts and reports',
    title: 'How do I share my dashboard?',
    gives: 'A link others can look at, and change nothing.',
    words: 'share dashboard make public link view only show others open startup',
    way: ['Dashboard'],
    open: '',
    steps: [
      {
        do: 'Press **Share this dashboard**.',
        at: 'press:Share this dashboard',
        phone: {
          do: 'Press the three dots beside the dates (**Filter, share and more**).',
          at: 'press:Filter, share and more',
        },
      },
      {
        do: 'Choose **Anyone with the link**, or Everyone.',
        at: 'press:Anyone with the link',
        hold: true,
        phone: {
          do: 'Press **Share this dashboard**. Then choose **Anyone with the link**, or Everyone.',
          at: 'press:Share this dashboard',
        },
      },
    ],
    then: 'Money stays hidden unless you choose to show it. Only a person can do this, never an AI.',
    who: 'admin',
  },
  {
    id: 'live-widget',
    area: 'Alerts and reports',
    title: 'How do I show live visitors on my own website?',
    gives: 'A small globe or card on your site with who is there now.',
    words: 'widget embed globe badge live visitors on my website embed visitor counter count',
    way: [...CONNECTIONS, 'Live widget'],
    open: settings('widget'),
    steps: [
      { do: 'Choose **Globe** or Card.', at: 'press:Globe' },
      { do: 'Press **Copy** and paste it in your website.', at: 'press:Copy' },
    ],
    then: 'It shows rough places only, never who.',
    who: 'admin',
  },

  // Team and account
  {
    id: 'invite',
    area: 'Team and account',
    title: 'How do I invite somebody to my team?',
    gives: 'They see the same websites, with the rights you choose.',
    words: 'team teammate invite member role colleague friend partner add person access admin viewer remove',
    way: ['You and your settings', 'Team'],
    open: settings('team'),
    steps: [
      { do: 'Type their **Email**.', at: 'type:Email' },
      { do: 'Choose what they may do, and press **Invite**.', at: 'press:Invite', hold: true },
    ],
    then: 'They get a mail with a link. Remove somebody on the same screen.',
    who: 'admin',
  },
  {
    id: 'account',
    area: 'Team and account',
    title: 'How do I change my name or password?',
    gives: 'Your own details, on every website you see.',
    words: 'password change name profile account email login',
    way: ['You and your settings', 'Account'],
    open: settings('account'),
    steps: [
      { do: 'Change your **Name** and press Save.', at: 'type:Name' },
      { do: 'Under **Ways in**, set or change your password.', at: 'see:Ways in' },
    ],
    then: 'A new password signs out your other devices.',
  },
  {
    id: 'passkey',
    area: 'Team and account',
    title: 'How do I sign in with my fingerprint or face?',
    gives: 'One touch instead of a password.',
    words: 'passkey fingerprint face id touch id passwordless security 2fa two factor',
    way: ['You and your settings', 'Account'],
    open: settings('account'),
    steps: [
      {
        do: 'Under Ways in, press **Use this device**, and touch the sensor.',
        at: 'press:Use this device',
        hold: true,
      },
    ],
    then: 'Your fingerprint never leaves your device.',
  },
  {
    id: 'devices',
    area: 'Team and account',
    title: 'How do I see where I am signed in?',
    gives: 'Each browser and place that is in your account now.',
    words: 'sessions devices signed in log out everywhere security stolen',
    way: ['You and your settings', 'Account'],
    open: settings('account'),
    steps: [{ do: 'Look under **Open right now**. End any you don’t know.', at: 'see:Open right now' }],
    then: 'It is signed out at once.',
  },
  {
    id: 'simple-pro',
    area: 'Team and account',
    title: 'How do I see everything, or less?',
    gives: 'Simple is the few numbers that matter. Pro is every chart and screen.',
    words:
      'simple pro mode view switch everything more charts all screens hidden missing where is menu icons too much clean less text',
    way: [],
    open: '',
    steps: [
      {
        do: 'Press your picture at the top right, then **Pro**. **Simple** beside it brings the quiet view back.',
        at: 'mark:you',
      },
    ],
    then: 'A computer starts with Pro and a phone with Simple, and each keeps what you choose. It costs nothing, and every number is the same in both.',
  },
  {
    id: 'short-tour',
    area: 'Team and account',
    title: 'Is there a short tour?',
    gives: 'Only what is hidden, on your own screen, in 15 seconds. Skip it at any step.',
    words: 'tour tutorial walkthrough onboarding new start learn features show me around help',
    way: [],
    open: '',
    steps: [{ do: 'Press your picture at the top right, then **Short tour**.', at: 'mark:you' }],
    then: 'Enter goes on, Esc ends it. Nothing is changed.',
  },
  {
    id: 'dark-mode',
    area: 'Team and account',
    title: 'How do I switch to dark mode?',
    gives: 'Light, dark, or the same as your device.',
    words: 'dark mode light theme look colours night',
    way: ['You and your settings', 'Account'],
    open: settings('account'),
    steps: [{ do: 'Press **Dark**.', at: 'press:Dark' }],
    then: 'It is kept on this device.',
  },
  {
    id: 'delete-account',
    area: 'Team and account',
    title: 'How do I delete my account?',
    gives: 'You and everything only you had are gone.',
    words: 'delete account close erase my data gdpr',
    way: ['You and your settings', 'Account'],
    open: settings('account'),
    steps: [
      {
        do: 'At the bottom, press **Delete account**. It asks for your password first.',
        at: 'press:Delete account',
        hold: true,
      },
    ],
    then: 'Your data leaves within the hour.',
  },

  // Privacy
  {
    id: 'privacy-notice',
    area: 'Privacy',
    title: 'How do I tell my visitors they are counted?',
    gives: 'A ready notice for your website, with a button to stop being counted.',
    words: 'privacy notice policy gdpr dpdp consent cookie banner tell visitors opt out',
    way: [...PRIVACY, 'Privacy notice'],
    open: settings('notice'),
    steps: [
      {
        do: 'Fill in your business name and an email under **A notice for your visitors**.',
        at: 'see:A notice for your visitors',
      },
      { do: 'Press **Copy for your website** and put it on your privacy page.', at: 'press:Copy for your website' },
    ],
    then: 'It lists what is really kept on your site. Read it once before you publish it.',
  },
  {
    id: 'recordings',
    area: 'Privacy',
    title: 'How do I watch recordings of visits?',
    gives: 'Each visit like a video. Locked in the visitor’s browser, so only you can open it.',
    words: 'recording recordings session replay video watch visit',
    way: [...PRIVACY, 'Recordings'],
    open: settings('recordings'),
    steps: [
      { do: 'Press **Make my key and turn on**.', at: 'press:Make my key and turn on' },
      {
        do: 'Press **Download it** and keep the key safe. Without it nobody can open the recordings, not even us.',
        at: 'press:Download it',
        hold: true,
      },
      { do: 'Tick that you saved it, and press **Turn on recordings**.', at: 'press:Turn on recordings', hold: true },
    ],
    then: 'What people type is always hidden. Tell your visitors in your privacy notice.',
    who: 'admin',
  },
  {
    id: 'what-we-watch',
    area: 'Privacy',
    title: 'How do I choose which parts of my site are watched?',
    gives: 'Parts of your site that are never recorded, like an account page.',
    words: 'areas exclude pages recording login private part watch roles',
    way: [...PRIVACY, 'What we watch'],
    open: settings('areas'),
    steps: [{ do: 'Turn a part off, or press **Add a part** for one that is missing.', at: 'press:Add a part' }],
    then: 'It holds from the next page a visitor opens.',
    who: 'admin',
  },
  {
    id: 'private-pages',
    area: 'Privacy',
    title: 'How do I know who opened a page only I should open?',
    gives: 'A message when somebody new opens a hidden or admin page.',
    words: 'private page admin secret page security who opened watch',
    way: [...PRIVACY, 'Private pages'],
    open: settings('private'),
    steps: [
      { do: 'Type its address in **Address of the private area**.', at: 'type:Address of the private area' },
      { do: 'Press **Watch**.', at: 'press:Watch', hold: true },
    ],
    then: 'You see each device that opened it, with a rough place.',
    who: 'admin',
  },
];

const STOP = new Set(
  'a an and are as at be by can do does for from get has have how i if in into is it its me my of on one or our please put ranktape see show so that the their them there this to up want was we what when where which who will with you your tell guide help'.split(
    ' ',
  ),
);
/** The bare words of a question: small letters, no endings that only change the number of a thing. */
const wordsOf = (s: string): string[] =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}.]+/gu, ' ')
    .split(' ')
    .map((w) => w.replace(/^\.+|\.+$/g, ''))
    .filter((w) => w && !STOP.has(w))
    .map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w.length > 3 ? w.replace(/s$/, '') : w));

/**
 * One letter missing, added or wrong: "paymet" is payment. Only for longer words, where it can't be another
 * one.
 */
function near(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [x, y] = [a.slice(i), b.slice(i)];
  return (
    x.slice(1) === y ||
    y.slice(1) === x ||
    x.slice(1) === y.slice(1) ||
    (x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2))
  );
}

const INDEX = GUIDES.map((g) => ({
  g,
  id: wordsOf(g.id.replaceAll('-', ' ')),
  title: wordsOf(g.title),
  words: wordsOf(g.words),
}));
/** How many guides say a word: one that few say decides more ("razorpay") than one that many do ("connect"). */
const SAID = new Map<string, number>();
for (const x of INDEX) for (const w of new Set([...x.id, ...x.title, ...x.words])) SAID.set(w, (SAID.get(w) ?? 0) + 1);

/** The guides that answer a question, best first; none when nothing fits. */
export function findGuides(question: string, most = 4): Guide[] {
  const exact = GUIDES.find((g) => g.id === question.trim().toLowerCase());
  if (exact) return [exact];
  const said = wordsOf(question);
  // "Razor pay", "time zone": two words that are one of ours when put together.
  const joined = said.flatMap((w, i) => (said[i + 1] && SAID.has(w + said[i + 1]!) ? [w + said[i + 1]!] : []));
  const asked = [...new Set([...said, ...joined])];
  if (!asked.length) return [];
  const scored = INDEX.map((x, at) => {
    let score = 0;
    let hit = 0;
    for (const w of asked) {
      const weight = (list: string[], worth: number) =>
        list.includes(w) ? worth : list.some((v) => near(w, v)) ? worth * 0.8 : 0;
      const [title, words] = [weight(x.title, 3), weight(x.words, 2)];
      // In its title and among its other words: what the guide is about, not only a word in it.
      const best = Math.max(weight(x.id, 3), title, words) + (title && words ? 0.3 : 0);
      if (!best) continue;
      const known = SAID.get(w) ?? Math.min(...[...SAID].filter(([v]) => near(w, v)).map(([, n]) => n), GUIDES.length);
      score += best * Math.log(1 + GUIDES.length / known);
      hit++;
    }
    // Of two that say the same words, the one whose title is about little else.
    const about = x.title.filter((v) => asked.some((w) => near(w, v))).length / Math.max(1, x.title.length);
    return { g: x.g, at, score: score * (0.5 + (0.5 * hit) / asked.length) * (1 + 0.15 * about) };
  })
    .filter((x) => x.score > 2.2)
    .sort((a, b) => b.score - a.score || a.at - b.at);
  const top = scored[0]?.score ?? 0;
  return scored
    .filter((x) => x.score >= top * 0.45)
    .slice(0, most)
    .map((x) => x.g);
}

/**
 * The steps as the ring in the dashboard goes them, on the guide's own screen. `narrow`: a phone or a small
 * window.
 */
export const ringSteps = (g: Guide, narrow: boolean): GuideStep[] =>
  g.steps.filter((s) => !s.here).map((s) => (narrow && s.phone ? { ...s, ...s.phone } : s));
/** Below this the dashboard has its phone layout (Tailwind's `lg`). */
export const NARROW = 1024;

/** A step without its ** **, for places that show plain words. */
export const plainStep = (s: string): string => s.replaceAll('**', '');
/** What a step points at: the kind and the words. */
export const atOf = (at: At): { kind: AtKind; name: string } => {
  const i = at.indexOf(':');
  return { kind: at.slice(0, i) as AtKind, name: at.slice(i + 1) };
};
