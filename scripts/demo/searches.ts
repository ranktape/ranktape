/**
 * The long tail of the demo shop's searches: what people really type once a site has a few guides. Written by
 * hand, one line a question, with the other ways it was asked after it. They are made up like the rest of the
 * demo, and take their numbers out of the part Google keeps to itself, so the shop's totals stay what they
 * were.
 */

const GST = '/blog/gst-invoice-format-india';
const WRITE = '/blog/how-to-write-an-invoice';
const LATE = '/blog/late-payment-email-templates';
const RATES = '/blog/freelance-rates-calculator';
const BEST = '/blog/best-invoice-apps-2026';
const TEMPLATE = '/templates/invoice-template';
const SHEETS = '/compare/acme-vs-spreadsheets';
const PRICING = '/pricing';
const START = '/docs/getting-started';
const HOME = '/';

/** new: first shown in the last few weeks. up, down: a few places better or worse than three months ago. */
export type Story = 'new' | 'up' | 'down' | '';
type Tail = [page: string, place: number, shown: number, story: Story, ways: string[]];

/** `shown`: in 90 days, all its ways together. */
export const TAIL: Tail[] = [
  // the way people talk to ChatGPT
  [
    LATE,
    7.8,
    310,
    'up',
    [
      'how do i politely ask a client to pay an invoice that is two months late',
      'how to politely ask client to pay invoice that is late',
      'how can i politely ask a client to pay a late invoice',
      'polite way to ask a client to pay a late invoice',
      'how do you ask a client to pay a late invoice politely',
      'politely asking client to pay invoice two months late',
    ],
  ],
  [
    GST,
    8.6,
    290,
    'new',
    [
      'do i need to charge gst if i earn less than 20 lakh as a freelancer',
      'should a freelancer charge gst if they earn less than 20 lakh',
      'do freelancers need to charge gst below 20 lakh',
      'is gst needed for a freelancer who earns less than 20 lakh',
      'freelancer earning less than 20 lakh charge gst or not',
    ],
  ],
  [
    GST,
    9.2,
    260,
    '',
    [
      'how do i make a gst invoice for a client outside india',
      'how to make gst invoice for client outside india without tax',
      'gst invoice for a client outside india how to make',
      'make gst invoice for foreign client outside india',
    ],
  ],
  [
    RATES,
    11.4,
    240,
    'up',
    [
      'how much should i charge per hour as a freelance designer in india',
      'how much should a freelance designer in india charge per hour',
      'freelance designer how much to charge per hour in india',
      'what should a freelance designer charge per hour in india',
    ],
  ],
  [
    BEST,
    10.9,
    230,
    'new',
    [
      'which invoice app is best for a freelancer with only a few clients',
      'best invoice app for a freelancer with only a few clients',
      'which invoice app for freelancer with few clients is best',
      'i am a freelancer with a few clients which invoice app is best',
    ],
  ],
  [
    GST,
    5.6,
    210,
    '',
    [
      'what details must be on a gst invoice for a freelancer in india',
      'what details are needed on a gst invoice for freelancers in india',
      'which details must a freelancer put on a gst invoice in india',
    ],
  ],
  [
    WRITE,
    4.7,
    205,
    '',
    [
      'how to write an invoice for freelance work for the first time',
      'how do i write my first invoice for freelance work',
      'writing an invoice for freelance work the first time',
    ],
  ],
  [
    LATE,
    12.6,
    190,
    'new',
    [
      'what should i say to a client who ignores my payment reminder emails',
      'client ignores my payment reminder emails what should i say',
      'what to say when a client ignores payment reminder emails',
    ],
  ],
  [
    SHEETS,
    7.1,
    170,
    'up',
    [
      'is it worth paying for invoicing software or is a spreadsheet enough',
      'is invoicing software worth paying for or is a spreadsheet enough',
      'invoicing software or spreadsheet which is enough for a freelancer',
    ],
  ],
  [
    BEST,
    13.8,
    165,
    'new',
    [
      'is there an invoice app that sends payment reminders on whatsapp',
      'invoice app that sends payment reminders on whatsapp',
      'which invoice app sends reminders for payment on whatsapp',
    ],
  ],
  [
    TEMPLATE,
    6.4,
    160,
    '',
    [
      'how to make an invoice template in excel that adds gst by itself',
      'how do i make an excel invoice template that adds gst by itself',
      'excel invoice template that adds gst by itself',
    ],
  ],
  [
    LATE,
    9.9,
    150,
    '',
    [
      'can i charge interest on a late invoice in india as a freelancer',
      'can a freelancer in india charge interest on a late invoice',
      'charge interest on late invoice india freelancer rules',
    ],
  ],
  [
    WRITE,
    6.9,
    140,
    '',
    [
      'how do i number my invoices if i have more than one client',
      'how to number invoices when you have more than one client',
      'invoice number when i have more than one client',
    ],
  ],
  [
    BEST,
    15.7,
    130,
    'new',
    [
      'what is the easiest invoicing app for someone who hates accounting',
      'easiest invoicing app if you hate accounting',
    ],
  ],
  [
    RATES,
    8.3,
    125,
    '',
    [
      'how do i work out my hourly rate from a monthly salary as a freelancer',
      'how to work out a freelance hourly rate from monthly salary',
    ],
  ],
  [
    GST,
    11.8,
    120,
    'down',
    [
      'what is the difference between cgst sgst and igst on an invoice',
      'difference between cgst sgst and igst on invoice explained',
    ],
  ],
  [
    HOME,
    16.4,
    115,
    'new',
    [
      'can i make and send a gst invoice from my phone without a laptop',
      'make and send gst invoice from phone without a laptop',
    ],
  ],
  [
    GST,
    7.4,
    110,
    '',
    [
      'what happens if i put the wrong gst number on an invoice',
      'wrong gst number on an invoice what happens',
      'what to do if wrong gst number is on the invoice',
    ],
  ],
  [
    WRITE,
    9.4,
    100,
    '',
    [
      'how long after finishing a project should i send the invoice',
      'when should i send the invoice after finishing a project',
    ],
  ],
  [
    LATE,
    6.2,
    96,
    '',
    [
      'write a friendly reminder email for an unpaid invoice of 30 days',
      'friendly reminder email for unpaid invoice of 30 days',
    ],
  ],
  [
    SHEETS,
    10.2,
    90,
    '',
    ['how do i move my old invoices from excel to an invoicing app', 'move invoices from excel to an invoicing app'],
  ],
  [
    START,
    12.1,
    84,
    '',
    ['why is the payment link not working on the invoice i sent', 'payment link on invoice i sent is not working'],
  ],
  [
    LATE,
    14.9,
    80,
    'new',
    ['my client says they never got the invoice what should i do', 'client says they never got the invoice what to do'],
  ],
  [
    RATES,
    13.2,
    78,
    '',
    ['should i charge per hour or per project for building a website', 'charge per hour or per project for a website'],
  ],
  [
    GST,
    8.8,
    74,
    '',
    [
      'do i need a digital signature on a gst invoice sent by email',
      'is a digital signature needed on gst invoice sent by email',
    ],
  ],
  [WRITE, 12.4, 70, '', ['what should i write in the description of an invoice for design work']],
  [BEST, 17.3, 66, '', ['what do freelancers in india use to send invoices to foreign clients']],
  [WRITE, 15.8, 60, '', ['explain how to split one project into three invoices with an advance']],
  [GST, 18.6, 56, '', ['how many digits can an invoice number have under the gst rules']],
  [HOME, 21.4, 52, 'new', ['help me choose between an invoice app and excel for five clients']],
  [PRICING, 11.2, 48, '', ['how much does it cost to send unlimited gst invoices every month']],
  [PRICING, 3.1, 44, '', ['is acme invoices free for one client or do i have to pay']],
  [START, 5.8, 40, '', ['how do i add my upi qr code to an invoice in acme invoices']],

  // ready to buy
  [PRICING, 9.3, 180, 'up', ['gst invoice app price', 'gst invoice app price per month', 'price of gst invoice app']],
  [
    PRICING,
    13.6,
    150,
    '',
    ['invoicing software cost', 'cost of invoicing software', 'invoicing software cost per month'],
  ],
  [PRICING, 1.4, 120, '', ['acme invoices price', 'acme invoices plans', 'acme invoices coupon']],
  [HOME, 19.8, 110, '', ['cheap invoice app for freelancers', 'cheapest invoice app']],
  [PRICING, 16.9, 60, '', ['invoice app subscription or one time payment']],
  [HOME, 23.5, 70, '', ['buy billing software for freelancers']],

  // comparing, and rivals
  [
    SHEETS,
    14.4,
    140,
    'new',
    ['contoso alternative for freelancers', 'contoso alternatives', 'alternative to contoso invoices'],
  ],
  [HOME, 17.8, 90, '', ['acme invoices vs contoso', 'contoso vs acme invoices']],
  [BEST, 20.6, 80, '', ['northwind invoices review', 'northwind invoices reviews 2026']],
  [BEST, 24.2, 60, 'down', ['fabrikam or contoso for a small agency']],
  [SHEETS, 6.7, 130, '', ['excel vs invoicing software', 'invoicing software vs excel']],
  [SHEETS, 12.9, 76, '', ['difference between invoicing app and accounting software']],

  // the best
  [BEST, 12.2, 260, 'up', ['best gst invoice app', 'best app for gst invoice', 'best gst invoice app for android']],
  [
    BEST,
    9.7,
    220,
    '',
    [
      'best invoicing software for freelancers',
      'best invoicing software for consultants',
      'top invoicing software for freelancers',
    ],
  ],
  [BEST, 18.1, 140, '', ['best free invoice app india', 'top free invoice apps in india']],
  [BEST, 6.3, 120, '', ['best invoice apps 2026', 'best invoice app 2026']],
  [BEST, 26.4, 70, 'down', ['best billing app for small shop']],

  // stuck
  [GST, 10.6, 95, '', ['gst invoice round off problem', 'gst round off error in invoice']],
  [START, 14.2, 60, '', ['invoice pdf not opening on phone']],
  [
    SHEETS,
    16.2,
    72,
    '',
    ['why do my invoice totals in excel not match the gst amount', 'invoice total in excel not matching gst amount'],
  ],
  [START, 8.9, 50, '', ['payment link not working']],

  // free
  [HOME, 22.7, 320, '', ['free gst invoice maker', 'free gst invoice maker online', 'gst invoice maker free']],
  [TEMPLATE, 13.1, 210, '', ['free gst invoice template word', 'gst invoice template word free download']],
  [HOME, 27.9, 150, 'down', ['invoice generator free no watermark', 'free invoice generator without watermark']],
  [HOME, 18.9, 80, '', ['invoicing software free trial']],

  // a year
  [GST, 4.2, 240, 'down', ['gst invoice format 2026', 'new gst invoice format 2026', 'gst invoice format 2026 excel']],
  [GST, 9.8, 130, 'down', ['gst invoice format 2025', 'gst invoice format 2025 pdf']],
  [GST, 13.7, 110, 'new', ['gst rules for freelancers 2026', 'new gst rules for freelancers 2026']],
  [TEMPLATE, 12.8, 90, 'down', ['invoice template 2025 excel']],

  // another language
  [GST, 11.1, 190, 'new', ['gst bill kaise banaye', 'gst bill kaise banaye mobile se', 'gst ka bill kaise banaye']],
  [WRITE, 14.6, 110, '', ['invoice ka matlab kya hota hai', 'invoice kya hota hai']],
  [GST, 16.7, 90, 'new', ['जीएसटी बिल कैसे बनाएं', 'जीएसटी बिल फॉर्मेट']],
  [WRITE, 19.4, 60, '', ['freelancer invoice kaise banaye']],

  // near them
  [HOME, 38.2, 60, '', ['invoice printing near me']],
  [HOME, 41.6, 50, '', ['ca for freelancers near me', 'gst consultant near me']],

  // how to
  [WRITE, 7.6, 230, '', ['how to make an invoice in word', 'how to make a bill in word', 'make an invoice in word']],
  [
    LATE,
    5.4,
    220,
    'up',
    ['payment reminder email examples', 'payment reminder email example', 'examples of a payment reminder email'],
  ],
  [GST, 8.1, 170, '', ['invoice format for services example', 'service invoice format example']],
  [WRITE, 13.4, 90, '', ['invoice checklist for freelancers']],
  [START, 24.8, 60, '', ['how to connect upi to invoice']],

  // the name
  [HOME, 1.1, 210, '', ['acme invoices login', 'acme invoice login']],
  [HOME, 1.3, 120, '', ['acme invoices app', 'acme invoice app download']],
  [START, 2.2, 60, '', ['acme invoices help', 'acme invoices support']],

  // the rest of it
  [WRITE, 10.4, 190, '', ['invoice number format', 'invoice numbering format']],
  [WRITE, 8.4, 150, '', ['payment terms on invoice', 'invoice payment terms wording']],
  [LATE, 11.7, 140, '', ['overdue invoice email', 'overdue invoice email to client']],
  [GST, 15.2, 170, '', ['hsn code on invoice', 'sac code on invoice for freelancer']],
  [WRITE, 12.7, 90, '', ['net 30 meaning on invoice']],
  [TEMPLATE, 10.8, 160, 'up', ['photography invoice template', 'invoice template for photographer']],
  [TEMPLATE, 15.4, 100, '', ['content writer invoice format', 'invoice format for content writer']],
  [TEMPLATE, 17.7, 80, '', ['tutor invoice template']],
  [TEMPLATE, 21.8, 90, '', ['proforma invoice template word']],
  [RATES, 9.1, 130, '', ['freelance day rate calculator', 'day rate calculator freelance']],
  [RATES, 14.8, 90, '', ['freelance developer hourly rate india']],
  [WRITE, 18.3, 70, '', ['advance payment invoice format']],
  [LATE, 16.6, 60, '', ['late fee clause for invoice']],
  [HOME, 29.5, 120, '', ['billing app', 'billing app for freelancers']],
  [HOME, 34.1, 100, '', ['invoice software']],
];
