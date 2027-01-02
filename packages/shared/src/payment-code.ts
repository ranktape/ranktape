/**
 * The one line that ties a sale to its exact visit, for each payment company: shown when a company is
 * connected (dashboard, components/setup.tsx) and in the docs (site/src/docs), so both always say the same.
 */
export const REF_CODE: Record<string, string> = {
  stripe: `// Stripe Checkout and Payment Links: nothing to add.
// A card form of your own? Its sales only count with this. Send the visit from the browser when it starts:
fetch('/api/pay', { method: 'POST', body: JSON.stringify({ ref: ranktape.ref() }) })

// And hand it to Stripe on your server:
stripe.paymentIntents.create({ /* … */ metadata: { ranktape_ref: ref } })`,
  razorpay: `// Your server: when you create the order or subscription
razorpay.orders.create({ /* … */ notes: { ranktape_ref: ref } }) // ref = ranktape.ref() from the browser`,
  lemonsqueezy: `// Links to Lemon Squeezy on your pages are tagged automatically.
// Building the URL yourself? Add:
checkoutUrl + '?checkout[custom][ranktape_ref]=' + ranktape.ref()`,
  paddle: `Paddle.Checkout.open({ items, customData: { ranktape_ref: ranktape.ref() } })`,
  polar: `// Your server: when you create the checkout
polar.checkouts.create({ /* … */ metadata: { ranktape_ref: ref } }) // ref = ranktape.ref() from the browser`,
  dodo: `// Payment links and checkout sessions: nothing to add.
// A checkout that opens inside your page? On your server, when you create the session:
dodo.checkoutSessions.create({ /* … */ metadata: { ranktape_ref: ref } }) // ref = ranktape.ref() from the browser`,
  cashfree: `// Your server: when you create the order
cashfree.PGCreateOrder({ /* … */ order_tags: { ranktape_ref: ref } }) // ref = ranktape.ref() from the browser`,
};
