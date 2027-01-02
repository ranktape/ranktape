# What the script does on your website

```html
<script defer src="https://stats.example.com/tape.js" data-site="example.com"></script>
```

That is all it needs. Pages, sources, how far people read, links that lead away and sign-up forms are found without more code, also in apps that change pages without loading them.

## Your own events

```js
ranktape('Signup', { props: { plan: 'pro' } });
```

Or without code, on anything that can be clicked:

```html
<button data-ranktape-event="Signup" data-ranktape-prop-plan="pro">Start</button>
```

An event becomes a goal under Goals, and a step in a funnel.

## Sales

<picture><source media="(prefers-color-scheme: dark)" srcset="images/a-sale-dark.svg"><img src="images/a-sale.svg" alt="How a payment finds its visit: a reference, a known customer, the page they came back to, an email, the shop, the only visit there was" width="760"></picture>

Connect Stripe, Paddle, Lemon Squeezy, Polar or another one under **Payments**: refunds and renewals come along by themselves. Payment links on your page carry the visit with them. When your server starts the checkout, hand it `ranktape.ref()` and pass it on as metadata.

No payment company in the list? Send the sale yourself:

```js
ranktape('Purchase', { revenue: { amount: 29, currency: 'USD' } });
```

## People with an account

```js
ranktape.identify('user_123', { plan: 'pro' });
ranktape.reset(); // when they sign out
```

Use an ID of yours, not an email address.

## Options on the script

| | |
| --- | --- |
| `data-site` | the website in RankTape. Left out: the address the page is on |
| `data-attribution="true"` | keeps a random ID in the browser, so a sale next week still knows its first visit. Off by default; browsers that send Global Privacy Control never get one |
| `data-behavior="false"` | no clicks, scrolling or form signals |
| `data-payment-links="false"` | leaves payment links alone |
| `data-api` | another address to send to |

## What it never sends

What people type, text they copy, or a name for an element marked `data-ranktape-mask`. Clicks on anything marked `data-ranktape-ignore` are left out. Recordings are off until you switch them on, and are locked in the browser with a key that only you have.

## When an ad blocker is in the way

Use a neutral address (`stats.` or `hello.` instead of `analytics.`), or serve the script from the website's own domain: Settings → Install → More → **Stop ad blockers hiding visitors**.
