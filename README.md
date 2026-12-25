# CherryStore SDK

A Rust client and React purchase panel for a self-hosted licensing gateway. No merchant keys, vendor URLs, customer records or default trust roots are bundled.

Implement `Product` with the application's canonical HTTPS origin (no trailing slash), ID, protocol name, Ed25519 verification key and version. Parse a v2 document with `Purchase::<App>::parse`. Check the signed host against the local configuration before activation. Only `verify` on a valid device lease grants access. Persist the updated document atomically, protect the local device key, and check for concurrent replacements before writing. A successful `watch` returning true requires persisting the change, including revocation. Never discard the last verified lease on a transport error. The host is responsible for trusted time, retry scheduling and local authorization.

The React component is distributed from tagged GitHub sources. Pass a fixed gateway, product ID, localized usage terms, support contact and installation callback. Never use an untrusted gateway from a URL parameter. Order receipts, license tokens, email addresses, host names and device credentials must not be logged. Redaction in the interface does not conceal the destination of a network request.

Apache-2.0

Web v0.1.2 submits the payment form to `POST /api/checkout`. Configure the gateway as the HTTPS origin, without a path prefix.

Web v0.1.3 uses the host-provided support email for manual license requests during outages. Only the localized product name and request subject are included in the mail link.

Web v0.2.0 reads the catalog's optional payment channels. In addition to automatic checkout, it supports email requests and manually reconciled WeChat Pay or Alipay QR transfers. The buyer must contact the seller after payment. The mail draft contains the product and public request ID. It never includes the private claim token. Manual requests can optionally persist their claim token in this browser until the user returns to offers. Shared devices should leave that option unchecked. Hosts supply the support address and gateway.

Web v0.2.1 displays the quoted prices and license durations of available editions, coupon savings and the exact amount to transfer. Submitted requests use the server price snapshot.

Web v0.2.2 reads optional channelModes from the catalog. It prefers production choices, labels sandbox choices and submits the chosen mode. Older gateways use the catalog mode. Hosts may supply a Confirmation component for cancellation and license transfer. The default is an inline React confirmation.

Web v0.2.3 lets verified buyers install or switch an existing online license when the store advertises canInstall. This action keeps the original grant and expiry. Changing the binding remains a separate, confirmed transfer.

Rust v0.1.1 and Web v0.2.4 support paid renewals. Expose Purchase::renewal only through an authenticated administrator POST on the device. Verify the configured host first. Pass the resulting object to PurchasePanel through its optional renew callback. Do not log or cache the response. The SDK signs a purpose-specific message with the installed device key. The signed lease identifies the device even after expiry. Only a valid current lease grants access. The gateway verifies eligibility, pins the edition and binding, and recomputes the price. Install the newly issued license after payment. This flow is independent of periodic device lease refresh.

Web v0.2.5 supports optional coupon email verification with CherryStore v0.2.16. Rebuild the host purchase page with `web-v0.2.5`; no Rust SDK change is needed. Older stores omit the verification flag and continue to work. Web v0.2.4 can redeem 100% discounts when email verification is off.
