// Run from the SDK root. All requests, including the host page, are local fixtures.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";

const gateway = "https://store.invalid";
const id = "ab".repeat(16);
const grant = "cd".repeat(16);
const online = `online:${grant}`;
const email = "buyer@example.invalid";
const sku = { id: "pro", label: "应用专业版", tier: 2, days: 30 };
const bundle = {
  id: "three",
  revision: "r1",
  quantity: 3,
  total: 3000,
  giftLabel: "Gift Pro",
  giftDays: 15,
  giftQuantity: 2,
};
const catalog = {
  mode: "production",
  items: [
    { sku, total: 1200, renewTotal: 900, bundles: [bundle] },
    { sku: { ...sku, id: "seat", machine_bound: true }, total: 2200 },
  ],
  channels: ["alipay", "wechat", "alipay_qr", "email"],
  canManageLicenses: true,
  alipayQrAuto: true,
};
const license = {
  id,
  grant,
  domain: "old.invalid",
  label: sku.label,
  end: 2000000000,
};
const vk = { format: 2, license: "test" };
let browser, js, css;
before(async () => {
  const { outputFiles } = await build({
    bundle: true,
    write: false,
    outdir: "out",
    stdin: {
      resolveDir: process.cwd(),
      loader: "jsx",
      contents: `
        import React from "react";
        import { createRoot } from "react-dom/client";
        import { PurchasePanel } from "./Purchase";
        window.installs = [];
        window.releases = [];
        createRoot(document.querySelector("main")).render(
          <PurchasePanel {...window.props}
            install={async file => window.installs.push(JSON.parse(file))}
            releaseDevice={async expected => {
              window.releases.push(expected);
              if (window.failOnce && window.releases.length === 1) throw Error();
            }}
            renew={async () => ({ mode: "production", sku: "pro", permit: "renew", token: "permit-token", domain: "app.invalid", email: window.props.email, end: 2000000000 })}
          />
        );`,
    },
  });
  js = outputFiles.find((f) => f.path.endsWith(".js")).text;
  css = outputFiles.find((f) => f.path.endsWith(".css")).text;
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
});
after(() => browser?.close());

async function panel(
  t,
  { props = {}, products = catalog, items = [], status, resume, failOnce } = {},
) {
  const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
  page.setDefaultTimeout(3000);
  const errors = [];
  const posts = {};
  const calls = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.route("**/*", async (route) => {
    const req = route.request();
    if (req.url() === "https://app.invalid/")
      return route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><main></main>",
      });
    const path = req.url().slice((gateway + "/api").length);
    if (req.method() === "POST") {
      calls.push(path);
      posts[path] = req.postDataJSON();
    }
    const responses = {
      "/products/app": products,
      "/transfer/send": {},
      "/transfer/verify": {
        mode: "production",
        canInstall: true,
        token: "verified",
        items,
      },
      "/transfer/current": { mode: "production", vk },
      "/transfer/confirm": { mode: "production", vk },
      "/quote": { total: 800, verify_email: true },
      "/orders": { id },
      [`/orders/${id}/status`]: status ?? {
        state: "active",
        sku: sku.id,
        mode: "production",
        days: sku.days,
        label: sku.label,
        total: posts["/orders"]?.total,
        domain: "app.invalid",
        vk,
      },
    };
    if (!responses[path]) {
      errors.push(`Unexpected request: ${path}`);
      return route.abort();
    }
    return route.fulfill({
      json: responses[path],
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  });
  await page.goto("https://app.invalid/");
  await page.evaluate(
    ({ props, resume, failOnce, id }) => {
      window.props = props;
      window.failOnce = failOnce;
      if (resume)
        sessionStorage.setItem(
          `cherry:${props.gateway}:app:`,
          JSON.stringify({ id, token: "saved" }),
        );
    },
    {
      props: {
        gateway,
        product: "app",
        en: true,
        usage: "terms",
        support: "help@example.invalid",
        brand: ["应用", "App"],
        email,
        ...props,
      },
      resume,
      failOnce,
      id,
    },
  );
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: js });
  await page.locator(".cherry-buy > summary").press("Enter");
  await page
    .locator(resume ? "section" : ".cherry-banner")
    .first()
    .waitFor();
  const button = (name) =>
    page.getByRole("button", { name, exact: typeof name === "string" });
  return { page, posts, calls, button };
}

async function confirmWithKeyboard(page, button) {
  await button.press("Enter");
  assert.equal(
    await page
      .locator(".cherry-confirm button:first-of-type")
      .evaluate((el) => el === document.activeElement),
    true,
  );
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement.tagName === "BUTTON");
  assert.ok(await button.evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
}

test("普通授权无设备码：键盘取消与确认、失败重试、续期凭据失效", async (t) => {
  const { page, button } = await panel(t, {
    props: { en: false, releaseId: online, deviceId: null },
    failOnce: true,
  });
  assert.doesNotMatch(await page.locator("body").innerText(), /设备码/);
  await button("续期当前授权").click();
  await button(/提交续期订单.*¥9.00/).waitFor();
  assert.equal(await page.getByRole("radio").count(), 0);
  await confirmWithKeyboard(page, button("释放本机授权"));
  await page.getByText(/未能确认释放结果/).waitFor();
  await button(/创建订单.*¥12.00/).waitFor();
  await button("释放本机授权").click();
  await button("确认释放本机授权").click();
  await page.getByText(/已释放本机授权.*购买邮箱/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.releases), [
    online,
    online,
  ]);
  assert.equal(await button("释放本机授权").count(), 0);
});

test("machine-bound release retains its bare target and seat instructions", async (t) => {
  const { page, button } = await panel(t, {
    props: { releaseId: grant, deviceId: id },
  });
  await button("Release this server").click();
  await page.getByText(/Other devices are unaffected/).waitFor();
  await button("Release this server").click();
  await page.getByText(/seat was released/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.releases), [grant]);
});

async function verifyEmail(page, button) {
  await button("Import by email / Transfer license").press("Enter");
  await page.getByRole("checkbox").press("Space");
  await button("Send code").press("Enter");
  const otp = page.locator('[name="otp"]');
  assert.equal(await otp.inputValue(), "");
  await otp.fill("01234567");
  await otp.press("Enter");
  await page.getByLabel("Choose license").waitFor();
}

test("released license: visible import, no current call, install and download", async (t) => {
  const released = {
    ...license,
    domain: "",
    released: true,
    machineBound: false,
  };
  const other = "ef".repeat(16);
  const { page, posts, calls, button } = await panel(t, {
    props: { releaseId: online },
    items: [released, { ...released, grant: other }],
  });
  await button("Release this license").waitFor();
  await verifyEmail(page, button);
  assert.equal(await button(/Install or switch/).count(), 0);
  await page.locator('[name="host"]').fill("new.invalid");
  await confirmWithKeyboard(page, button("Import released license"));
  const download = page.getByRole("link", { name: "Download license" });
  assert.ok(
    (await download.getAttribute("href")).endsWith(
      encodeURIComponent(JSON.stringify(vk)),
    ),
  );
  await button("Install license").click();
  assert.deepEqual(await page.evaluate(() => window.installs), [vk]);
  assert.deepEqual(posts["/transfer/confirm"], {
    id,
    grant,
    token: "verified",
    domain: "new.invalid",
  });
  assert.equal(posts["/transfer/current"], undefined);
  await button(/import another license/).click();
  assert.equal(await page.locator("select option").count(), 1);
  await button("Import released license").click();
  await button("Confirm import").click();
  await button("Install license").waitFor();
  assert.deepEqual(posts["/transfer/confirm"], {
    id,
    grant: other,
    token: "verified",
    domain: "app.invalid",
  });
  assert.deepEqual(calls, [
    "/transfer/send",
    "/transfer/verify",
    "/transfer/confirm",
    "/transfer/confirm",
  ]);
  assert.equal(await button(/import another license/).count(), 0);
});

test("legacy grants support same-server install and direct transfer; seats cannot change hosts", async (t) => {
  const { page, posts, button } = await panel(t, {
    items: [{ ...license, grant: "seat", machineBound: true }, license],
  });
  await verifyEmail(page, button);
  assert.equal(await page.locator('[name="host"]').count(), 0);
  await page.getByLabel("Choose license").selectOption("1");
  await button(/Install or switch/).click();
  await page.waitForFunction(() => window.installs.length === 1);
  assert.deepEqual(posts["/transfer/current"], {
    id,
    grant,
    token: "verified",
  });
  await button("Transfer and reissue").click();
  await button("Confirm transfer").click();
  await button("Install license").waitFor();
  assert.deepEqual(posts["/transfer/confirm"], {
    id,
    grant,
    token: "verified",
    domain: "app.invalid",
  });
});

function checkLink(page) {
  return page
    .locator(
      `a[href="${gateway}/api/licenses"][rel="noopener noreferrer"][target="_blank"][referrerpolicy="no-referrer"]`,
    )
    .waitFor();
}

for (const channel of catalog.channels) {
  test(`bundle via ${channel}: coupon exclusion, totals and receipt snapshot`, async (t) => {
    const qr = channel === "alipay_qr";
    const status = {
      channel,
      state: "pending",
      mode: "production",
      sku: sku.id,
      days: 30,
      label: sku.label,
      total: qr ? 2997 : 3000,
      domain: "app.invalid",
      editions: [{ ...sku, total: 5000 }],
      qrVersion: "v1",
      bundle: { ...bundle, giftLabel: "Receipt Pro" },
      reconciliation: qr
        ? {
            memo: id,
            discount: 3,
            payUntil: 2000000000,
            reviewAfter: 2000000010,
          }
        : null,
    };
    const { page, posts, button } = await panel(t, { status });
    await checkLink(page);
    const plain = page.getByRole("radio").first();
    assert.ok(await plain.isChecked());
    await page.getByLabel(/Discount code/).fill("SAVE");
    await button("Apply code").click();
    await page.locator('[name="email_code"]').waitFor();
    await plain.press("ArrowDown");
    await page
      .getByText(/Buy 3 × 30 days, get 2 × 15 days of Gift Pro/)
      .waitFor();
    assert.equal(await page.locator('[name="email_code"]').count(), 0);
    assert.equal(await page.getByLabel(/Discount code/).count(), 0);
    assert.match(
      await page.locator(".cherry-banner").innerText(),
      /3 × 30 days · ¥30.00/,
    );
    await page.locator('[name="channel"]').selectOption(channel);
    if (channel !== "alipay") {
      assert.match(await page.locator(".cherry-due").innerText(), /¥30.00/);
      await page.locator('[name="manualConsent"]').check();
    }
    assert.ok(
      await page.evaluate(() => document.body.scrollWidth <= innerWidth),
    );
    await page.locator('[name="consent"]').check();
    await button(/(Create order|Submit license request).*¥30.00/).click();
    await page.getByText(/Receipt Pro/).waitFor();
    await checkLink(page);
    const order = posts["/orders"];
    assert.deepEqual(order.bundle, { id: "three", revision: "r1" });
    assert.equal(order.total, 3000);
    assert.equal(order.days, 30);
    assert.equal(order.channel, channel);
    for (const field of ["code", "email_code", "deviceId", "permit"])
      assert.ok(!(field in order));
    if (channel !== "alipay") {
      assert.match(
        await page.locator(".cherry-due").innerText(),
        qr ? /¥29.97/ : /¥30.00/,
      );
      assert.doesNotMatch(
        await page.locator(".cherry-prices").innerText(),
        /Coupon|¥50/,
      );
    }
  });
}

test("restored bundle receipt only links if catalog explicitly opts in", async (t) => {
  const status = {
    ...sku,
    sku: sku.id,
    domain: "app.invalid",
    state: "active",
    mode: "production",
    bundle,
    total: bundle.total,
    vk,
  };
  const { page } = await panel(t, {
    resume: true,
    status,
    props: { en: false },
  });
  await checkLink(page);
  await page.getByText(/买 3 份 × 30 天，送 Gift Pro 2 份 × 15 天/).waitFor();
  const other = await panel(t, {
    resume: true,
    status,
    products: { items: [], canManageLicenses: "true" },
  });
  await other.button("Install license").waitFor();
  assert.equal(await other.page.locator('a[href*="/api/licenses"]').count(), 0);
});

test("no ID only blocks bound purchases; renewal and new orders never inherit a bundle", async (t) => {
  const { page, posts, button } = await panel(t, { props: { deviceId: null } });
  await page.getByRole("radio").last().check();
  await page.getByLabel("Edition").selectOption("1");
  assert.ok(await button(/Create order/).isDisabled());
  await page.getByText(/Cannot verify the device code/).waitFor();
  await page.getByLabel("Edition").selectOption("0");
  assert.ok(await page.getByRole("radio").first().isChecked());
  await page.getByRole("radio").last().check();
  await button("Renew current license").click();
  await button(/Create renewal order.*¥9.00/).waitFor();
  assert.equal(await page.getByRole("radio").count(), 0);
  await page.locator('[name="consent"]').check();
  await button(/Create renewal order/).click();
  await button("Install license").waitFor();
  assert.equal(posts["/orders"].total, 900);
  assert.equal(posts["/orders"].permit, "renew");
  assert.ok(!("bundle" in posts["/orders"]));
});

test("legacy catalog and ordinary coupon order", async (t) => {
  const { page, posts, button } = await panel(t, {
    products: { mode: "production", items: [{ sku, total: 1200 }] },
  });
  assert.equal(await page.getByRole("radio").count(), 0);
  assert.equal(await page.locator('a[href*="/api/licenses"]').count(), 0);
  await page.getByLabel(/Discount code/).fill("SAVE");
  await button("Apply code").click();
  await page.locator('[name="email_code"]').fill("12345678");
  await page.locator('[name="consent"]').check();
  await button(/Create order.*¥8.00/).click();
  await button("Install license").waitFor();
  assert.equal(posts["/orders"].code, "SAVE");
  assert.equal(posts["/orders"].email_code, "12345678");
  assert.equal(posts["/orders"].total, 800);
  assert.ok(!("bundle" in posts["/orders"]));
});
