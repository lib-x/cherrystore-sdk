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

### Rust 0.2 / Web 0.3 — additive feature updates (CherryStore 0.3+)

Mount `LicenseUpdateNotice` from `@lib-x/cherrystore-sdk` with `en`, locally verified `tier`, localized `title` and `online`. Import `@lib-x/cherrystore-sdk/purchase.css`. Key the component by installation identity. Supply `checkUpdate()` and `applyUpdate(ticket)` **only for an active administrator**. Online checks run on mount; offline checks require a click. Both callbacks POST `{offline: !online, ticket}` to the host, omitting ticket for a check. Return the notice on check; refresh the host's license state after apply. `LicenseBanner` and `packageTheme` also work without a store connection. A matching SKU can override the label and palette, never the verified tier or feature gates.

The host authenticates each POST, checks binding, time and current local status, then calls `Purchase::<P>::slots(&installed_bytes, &device_path, trusted_time, request).await`. Do not accept a document or URL in this route. An offline check sends the installed token and host to the gateway and requires explicit consent. A ticket approves one set of additions; it does not authorize a purchase, transfer or extension. If `replacement` is present, revalidate it under local policy, atomically replace **only the exact original** and reload. Return only `notice` to the UI. On conflicts or connection loss, keep the installed document and check again. Earlier gateways do not support checks; existing entitlements remain usable.

### Feature-specific consent (source revision after Web 0.3.0 / Rust 0.2.0)

For a locked feature pass `feature={{id: 6001, name: localizedName}}` to `LicenseUpdateNotice`. A **manual** click authorizes checking and installing just that one free addition. Automatic checks never install anything. Other or multiple additions need a second confirmation; old gateways returning only a banner are not evidence that a license is current. Checks can now report `disabled`, `pickup`, `restricted`, `current`, `available` or `unmatched`. `missing` describes missing catalog slots, not local permission. Only the installed verified grant permits use.

`applyUpdate(ticket, expected)` receives the exact set of additions. A host supporting this contract should pass the expected IDs to `Purchase::slots_with_expected` on apply and use `slots` for checks. Never select rights from the supplied IDs; the SDK compares them to the signed change **before** activation or replacement. Refresh both the local grant and the feature state after installing. A failed response may mean the store committed but delivery was interrupted: check again with the installed document.

### Web 0.4.0 — optional Alipay QR reconciliation (CherryStore 0.4.0+)

`PurchasePanel` reads `alipayQrAuto` from the catalog for live Alipay QR only and echoes it at checkout. A change to the advertised review method requires fresh consent. On resume, the order's `reconciliation` snapshot controls the note, separate QR discount, payment countdown and follow-up time. The code is hidden at the payment cutoff or when the gateway stops offering it. The seven-day `deadline` is for manual review, not permission to transfer money. Only the gateway can confirm receipt. Without these fields the panel keeps the manual process. Neither Web v0.3.0 nor CherryStore v0.3.3 contains this plugin flow.
