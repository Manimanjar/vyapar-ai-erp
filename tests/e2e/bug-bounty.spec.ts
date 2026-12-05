import { expect, test, type Page } from "@playwright/test";

const ALL_ROUTES = [
  "/",
  "/login/",
  "/onboarding/",
  "/dashboard/",
  "/billing/",
  "/invoices/",
  "/invoice/?id=inv-1",
  "/inventory/",
  "/purchases/scan/",
  "/khata/",
  "/insights/",
  "/field/orders/",
  "/field/deliveries/",
  "/catalog/?shop=demo-shop",
  "/reports/",
  "/sync-conflicts/",
  "/settings/",
];

const VIEWPORTS = [
  { name: "mobile", width: 375, height: 812 },
  { name: "desktop", width: 1440, height: 900 },
];

async function mockSupabaseRoutes(page: Page) {
  await page.route("**/auth/v1/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        user: { id: "user-owner-1", email: "owner@vyapar.in" },
        access_token: "mock-jwt-token",
      }),
    });
  });

  await page.route("**/rest/v1/users_roles*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        {
          id: "role-1",
          shop_id: "shop-1",
          user_id: "user-owner-1",
          role: "owner",
          full_name: "Mani PP",
          phone: "9876543210",
          is_active: true,
          created_at: "2026-12-01T00:00:00Z",
        },
      ]),
    });
  });

  await page.route("**/rest/v1/shops*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        {
          id: "shop-1",
          name: "Mani Medicals",
          slug: "demo-shop",
          gstin: "27AABCU9603R1ZM",
          state_code: "27",
          address: "Mumbai",
          phone: "9876543210",
          upi_id: "mani@okicici",
          show_brand_footer: true,
          daily_ai_scan_limit: 50,
          printer_paper_width: 80,
          auto_print_pos: false,
          invite_code: "MANI2026",
          created_at: "2026-12-01T00:00:00Z",
          updated_at: "2026-12-01T00:00:00Z",
        },
      ]),
    });
  });

  await page.route("**/rest/v1/rpc/get_public_catalog*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        shop: { name: "Mani Medicals", phone: "9876543210" },
        products: [
          {
            id: "prod-1",
            name: "Dolo 650mg",
            pack_unit: "STRIP",
            gst_rate: 12,
            sale_rate: 32,
            mrp: 34,
            in_stock: true,
          },
        ],
      }),
    });
  });

  await page.route("**/rest/v1/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([]),
    });
  });
}

for (const vp of VIEWPORTS) {
  test.describe(`Adversarial crawl (${vp.name} ${vp.width}x${vp.height})`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    test("crawls all 17 routes without 404, uncaught errors, or horizontal overflow", async ({
      page,
    }) => {
      await mockSupabaseRoutes(page);
      const pageErrors: string[] = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));

      for (const route of ALL_ROUTES) {
        const res = await page.goto(route, { waitUntil: "domcontentloaded" });
        expect(res?.status(), `HTTP status for ${route}`).toBeLessThan(400);

        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth + 2
        );
        expect(overflow, `Horizontal overflow on ${route} (${vp.name})`).toBe(
          false
        );
      }

      expect(pageErrors).toEqual([]);
    });

    test("tests XSS payload input and offline PWA navigation to /sync-conflicts", async ({
      page,
      context,
    }) => {
      await mockSupabaseRoutes(page);
      const alerts: string[] = [];
      page.on("dialog", async (dialog) => {
        alerts.push(dialog.message());
        await dialog.dismiss();
      });

      await page.goto("/login/", { waitUntil: "networkidle" });
      await expect(page.getByText("Mani PP")).toBeVisible();

      const emailInput = page.locator('input[type="email"]');
      if (await emailInput.isVisible()) {
        await emailInput.fill('<img src=x onerror=alert(1)>');
      }

      // Wait for Service Worker registration & active controller before going offline
      await page.evaluate(async () => {
        if ("serviceWorker" in navigator) {
          await navigator.serviceWorker.ready;
          if (!navigator.serviceWorker.controller) {
            await new Promise<void>((resolve) => {
              navigator.serviceWorker.addEventListener(
                "controllerchange",
                () => resolve(),
                { once: true }
              );
            });
          }
        }
      });

      await context.setOffline(true);
      await page.evaluate(() => window.dispatchEvent(new Event("offline")));

      const offlineRes = await page.goto("/sync-conflicts/", {
        waitUntil: "domcontentloaded",
      });
      expect(offlineRes?.status()).toBeLessThan(400);

      await context.setOffline(false);
      expect(alerts).toEqual([]);
    });
  });
}
