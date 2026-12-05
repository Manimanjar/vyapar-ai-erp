import { expect, test } from "@playwright/test";

test.describe("VyaparAI ERP smoke suite", () => {
  test("login renders Mani PP footer and handles offline toggle without uncaught errors", async ({
    page,
    context,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        errors.push(msg.text());
      }
    });

    await page.goto("/login/");
    await expect(page.getByText(/Engineered by Mani PP/i)).toBeVisible();

    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await context.setOffline(false);

    expect(errors).toEqual([]);
  });

  test("public /catalog renders gracefully without crash", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto("/catalog/?shop=demo-shop");
    await expect(page.getByText(/Mani PP/i)).toBeVisible();
    expect(errors).toEqual([]);
  });
});
